// Installing a pack: one immutable pack version per (name, version), its licences, attribute
// definitions, sources and layers, and for towns and areas the town rows that point at them.
// Re-installing identical content is a no-op. Changed content under a version already installed is
// stored as that version plus a build suffix from its contents, so two changes that landed with the same
// number both deploy.
import type { PackManifest } from "@opentown/contracts";
import type { Sql } from "./db";
import { type LoadedPack, sourceFieldsOf } from "./packs";
import { licenseChange, termsFindings } from "./terms";

export interface Installed {
  packId: string;
  versionId: string;
  name: string;
  created: boolean;
  /** The version as stored: the pack's own, or with a `+` and eight hex digits of its contents. */
  version: string;
  /** `revoked` when the folder on disk holds a version that was withdrawn. */
  status: string;
}

export async function installPack(sql: Sql, pack: LoadedPack): Promise<Installed> {
  return sql.begin((tx) => installPackInTx(tx as unknown as Sql, pack)) as Promise<Installed>;
}

/** The install itself, for a caller that already holds a transaction (`check-pack` rolls its whole load back). */
export async function installPackInTx(tx: Sql, pack: LoadedPack): Promise<Installed> {
  const m = pack.manifest;
  const [p] = await tx<{ id: string; kind: string }[]>`
      INSERT INTO packs (name, kind, title) VALUES (${m.name}, ${m.kind}, ${m.title})
      ON CONFLICT (name) DO UPDATE SET title = EXCLUDED.title RETURNING id, kind`;
  if (p!.kind !== m.kind) throw new Error(`pack ${m.name} was a ${p!.kind}, now claims to be a ${m.kind}`);
  const find = (version: string) =>
    tx<{ id: string; content_sha256: string; status: string }[]>`
        SELECT id, content_sha256, status FROM pack_versions WHERE pack_id = ${p!.id} AND version = ${version}`;
  let version = m.version;
  let [existing] = await find(version);
  if (existing && existing.content_sha256 !== pack.contentSha256) {
    version = `${m.version}+${pack.contentSha256.slice(0, 8)}`;
    [existing] = await find(version);
  }
  if (existing) {
    if (existing.content_sha256 !== pack.contentSha256)
      throw new Error(
        `pack ${m.name}@${version} changed without a new version; bump "version" in ${pack.dir}/pack.json`,
      );
    return {
      packId: p!.id,
      versionId: existing.id,
      name: m.name,
      created: false,
      version,
      status: existing.status,
    };
  }
  const { refused } = termsFindings(m);
  if (refused.length)
    throw new Error(
      `pack ${m.name}: ${refused.map((r) => `source ${r.source} is refused: ${r.reason}`).join("; ")}`,
    );
  // A license id's terms are shared by every pack that names it: a pack may not change them under the others.
  for (const l of m.licenses) {
    const [prior] = await tx<
      { id: string; redistribution: string; attribution_required: boolean; share_alike: boolean }[]
    >`SELECT id, redistribution, attribution_required, share_alike FROM licenses WHERE id = ${l.id}`;
    const why = prior && licenseChange(prior as never, l);
    if (why) throw new Error(`pack ${m.name}@${version}: ${why}`);
  }
  for (const l of m.licenses)
    await tx`INSERT INTO licenses (id, name, url, attribution_required, share_alike, redistribution)
        VALUES (${l.id}, ${l.name}, ${l.url ?? null}, ${l.attribution_required}, ${l.share_alike}, ${l.redistribution})
        ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, url = COALESCE(EXCLUDED.url, licenses.url),
          attribution_required = EXCLUDED.attribution_required, share_alike = EXCLUDED.share_alike,
          redistribution = EXCLUDED.redistribution`;
  for (const a of m.attributes) {
    const [prior] = await tx<{ value_type: string; defined_by_pack_id: string }[]>`
        SELECT value_type, defined_by_pack_id FROM attribute_defs WHERE key = ${a.key}`;
    if (prior && prior.defined_by_pack_id !== p!.id)
      throw new Error(`attribute ${a.key} is already defined by another pack`);
    if (prior && prior.value_type !== a.type) throw new Error(`attribute ${a.key} cannot change type`);
    await tx`INSERT INTO attribute_defs (key, value_type, unit, label, description, contributable, public, merge, defined_by_pack_id)
        VALUES (${a.key}, ${a.type}, ${a.unit ?? null}, ${a.label}, ${a.description ?? null}, ${a.contributable},
          ${a.public}, ${a.merge}, ${p!.id})
        ON CONFLICT (key) DO UPDATE SET unit = EXCLUDED.unit, label = EXCLUDED.label, description = EXCLUDED.description,
          contributable = EXCLUDED.contributable, public = EXCLUDED.public, merge = EXCLUDED.merge`;
  }
  // Every mapped key must be registered: an unmapped field has nowhere to land.
  const keys = new Set<string>();
  for (const l of m.layers) for (const k of Object.keys(l.fields)) keys.add(k);
  for (const l of m.layers) for (const link of l.links) if (link.match) keys.add(link.match);
  for (const c of m.claims) keys.add(c.key);
  if (keys.size) {
    const known = new Set(
      (await tx<{ key: string }[]>`SELECT key FROM attribute_defs WHERE key IN ${tx([...keys])}`).map(
        (r) => r.key,
      ),
    );
    const missing = [...keys].filter((k) => !known.has(k));
    if (missing.length) throw new Error(`pack ${m.name} maps unregistered attributes: ${missing.join(", ")}`);
  }
  const [v] = await tx<{ id: string }[]>`
      INSERT INTO pack_versions (pack_id, version, manifest, manifest_sha256, content_sha256, status)
      VALUES (${p!.id}, ${version}, ${tx.json(m as never)}, ${pack.manifestSha256}, ${pack.contentSha256}, 'active')
      RETURNING id`;
  // A newer version supersedes the older active one; nothing is deleted.
  await tx`UPDATE pack_versions SET status = 'installed' WHERE pack_id = ${p!.id} AND id <> ${v!.id} AND status = 'active'`;
  await installSources(tx, m, v!.id);
  if (m.town) await installTown(tx, m, p!.id, v!.id);
  if (m.kind === "area") await installAreas(tx, m.town_id!, m, v!.id);
  await tx`UPDATE town_packs SET active_version_id = ${v!.id}, enabled = true WHERE pack_id = ${p!.id}`;
  return { packId: p!.id, versionId: v!.id, name: m.name, created: true, version, status: "active" };
}

async function installSources(sql: Sql, m: PackManifest, versionId: string) {
  const sourceIds = new Map<string, string>();
  for (const s of m.sources) {
    const allow = sourceFieldsOf(m, s.key);
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO sources (pack_version_id, key, title, publisher, url, connector, license_id, attribution, field_allowlist,
        source_updated_at, raw_sha256)
      VALUES (${versionId}, ${s.key}, ${s.title ?? s.key}, ${s.publisher}, ${s.url ?? null}, ${s.connector}, ${s.license},
        ${s.attribution}, ${allow}, ${s.source_date && s.source_date !== "unknown" ? `${s.source_date}T00:00:00Z` : null},
        ${s.original_sha256 ?? null})
      RETURNING id`;
    sourceIds.set(s.key, row!.id);
  }
  for (const l of m.layers)
    await sql`INSERT INTO layers (pack_version_id, key, title, entity_kind, geometry_type, source_id, mapping, render, inspect)
      VALUES (${versionId}, ${l.key}, ${l.title ?? l.key}, ${l.entity_kind}, ${l.geometry}, ${sourceIds.get(l.from)!},
        ${sql.json({ id: l.id, fields: l.fields, where: l.where ?? null, links: l.links } as never)},
        ${l.render ? sql.json(l.render as never) : null}, ${l.inspect ? sql.json(l.inspect as never) : null})`;
}

async function installTown(sql: Sql, m: PackManifest, packId: string, versionId: string) {
  const t = m.town!;
  await sql`INSERT INTO towns (id, slug, name, region, country, working_srid, vertical_datum, town_pack_version_id)
    VALUES (${t.id}, ${t.slug}, ${t.name}, ${t.region}, ${t.country}, ${t.frame.working_srid}, ${t.frame.vertical_datum},
      ${versionId})
    ON CONFLICT (id) DO UPDATE SET slug = EXCLUDED.slug, name = EXCLUDED.name, region = EXCLUDED.region,
      working_srid = EXCLUDED.working_srid, vertical_datum = EXCLUDED.vertical_datum,
      town_pack_version_id = EXCLUDED.town_pack_version_id`;
  // The town's own pack outranks what it includes unless an include says otherwise.
  await attach(sql, t.id, packId, versionId, 100);
  for (const inc of t.includes) {
    const [ip] = await sql<{ id: string; vid: string | null }[]>`
      SELECT p.id, (SELECT id FROM pack_versions WHERE pack_id = p.id AND status = 'active') AS vid
      FROM packs p WHERE p.name = ${inc.pack}`;
    if (!ip?.vid) throw new Error(`town ${t.id} includes ${inc.pack}, which is not installed`);
    await attach(sql, t.id, ip.id, ip.vid, inc.precedence);
  }
  // Packs that apply to every town, or name this one, join at their own default precedence.
  const wide = await sql<{ id: string; vid: string; precedence: number; towns: unknown }[]>`
    SELECT p.id, v.id AS vid, COALESCE((v.manifest->>'precedence')::int, 10) AS precedence,
      v.manifest->'applies_to'->'towns' AS towns
    FROM packs p JOIN pack_versions v ON v.pack_id = p.id AND v.status = 'active'
    WHERE v.manifest ? 'applies_to'`;
  for (const w of wide) {
    const applies = w.towns === "*" || (Array.isArray(w.towns) && w.towns.includes(t.id));
    if (applies) await attach(sql, t.id, w.id, w.vid, w.precedence, false);
  }
  await sql`DELETE FROM town_features WHERE town_id = ${t.id}`;
  for (const f of t.features)
    await sql`INSERT INTO town_features (town_id, feature_id, enabled, settings) VALUES (${t.id}, ${f}, true, '{}')`;
  for (const [key, value] of Object.entries(m.settings))
    await sql`INSERT INTO town_settings (town_id, key, value, pack_version_id) VALUES (${t.id}, ${key},
      ${sql.json(value as never)}, ${versionId})`;
  await installAreas(sql, t.id, m, versionId);
}

async function installAreas(sql: Sql, townId: string, m: PackManifest, versionId: string) {
  const [town] = await sql`SELECT id FROM towns WHERE id = ${townId}`;
  if (!town) throw new Error(`area pack ${m.name} names town ${townId}, which is not installed`);
  if (m.kind === "area") {
    const [p] = await sql<{ id: string }[]>`SELECT pack_id AS id FROM pack_versions WHERE id = ${versionId}`;
    await attach(sql, townId, p!.id, versionId, m.precedence);
  }
  for (const a of m.areas)
    await sql`INSERT INTO coverage_areas (town_id, slug, title, selector, start_camera, published, listed, is_default,
        pack_version_id)
      VALUES (${townId}, ${a.slug}, ${a.title}, ${sql.json(a.select as never)},
        ${a.start_camera ? sql.json(a.start_camera as never) : null}, ${a.published}, ${a.listed}, ${a.default}, ${versionId})`;
}

/** Packs installed after a town (a new layer with `applies_to`) attach to every existing town. */
export async function attachWidePack(sql: Sql, inst: Installed, m: PackManifest) {
  // A withdrawn version on disk never comes back by being synced again.
  if (!m.applies_to || inst.status !== "active") return;
  const towns = await sql<{ id: string }[]>`SELECT id FROM towns`;
  for (const t of towns) {
    const applies = m.applies_to.towns === "*" || m.applies_to.towns.includes(t.id);
    if (applies) await attach(sql, t.id, inst.packId, inst.versionId, m.precedence, false);
  }
}

async function attach(
  sql: Sql,
  townId: string,
  packId: string,
  versionId: string,
  precedence: number,
  override = true,
) {
  if (override)
    await sql`INSERT INTO town_packs (town_id, pack_id, active_version_id, precedence) VALUES (${townId}, ${packId},
      ${versionId}, ${precedence})
      ON CONFLICT (town_id, pack_id) DO UPDATE SET active_version_id = EXCLUDED.active_version_id, enabled = true,
        precedence = EXCLUDED.precedence`;
  else
    await sql`INSERT INTO town_packs (town_id, pack_id, active_version_id, precedence) VALUES (${townId}, ${packId},
      ${versionId}, ${precedence})
      ON CONFLICT (town_id, pack_id) DO UPDATE SET active_version_id = EXCLUDED.active_version_id, enabled = true`;
}
