// Ingest: a pack version's sources become entities, geometry claims and attribute claims for one
// town, clipped to the town's boundary. Append-only: a new pack version adds claims beside the old
// ones and resolve decides which count.
import {
  type Condition,
  type FieldMapping,
  type LayerSpec,
  type LengthUnit,
  type PackManifest,
  type Source,
  toMetres,
  type Where,
} from "@opentown/contracts";
import { connectors, type FetchResult, type SourceRecord } from "./connectors";
import type { Sql } from "./db";
import { sourceFieldsOf } from "./packs";

export interface IngestContext {
  sql: Sql;
  townId: string;
  versionId: string;
  manifest: PackManifest;
  packDir: string;
  log?: (msg: string) => void;
}

export function matches(value: unknown, cond: Condition): boolean {
  if (cond !== null && typeof cond === "object") {
    if ("in" in cond) return cond.in.some((c) => c === value || String(c) === String(value));
    if ("between" in cond) {
      const n = Number(value);
      return Number.isFinite(n) && n >= cond.between[0] && n <= cond.between[1];
    }
  }
  return value === cond || String(value) === String(cond);
}

export const matchesWhere = (props: Record<string, unknown>, where: Where | null | undefined) =>
  !where || Object.entries(where).every(([k, c]) => matches(props[k], c));

/** One source value to one typed claim value, or undefined when it means "no data". */
export function convertValue(raw: unknown, f: FieldMapping, type: string): unknown {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === "string" && raw.trim() === "") return undefined;
  if (f.null_values?.some((n) => n === raw || String(n) === String(raw).trim())) return undefined;
  // Postgres text cannot hold NUL; a stray one in a source would fail the whole ingest.
  let v: unknown = typeof raw === "string" ? raw.replaceAll("\u0000", "").trim() : raw;
  if (f.pattern) {
    const m = new RegExp(f.pattern, "i").exec(String(v));
    if (!m?.[1]) return undefined;
    v = m[1];
  }
  if (f.leading_number) {
    const m = /^\s*(\d+)/.exec(String(v));
    if (!m) return undefined;
    v = Number(m[1]);
  }
  if (f.map) {
    // A town's words vary in case ("Gray", "GRAY"): an exact key wins, else the same word in any case.
    const key = String(v);
    const hit = Object.hasOwn(f.map, key)
      ? key
      : Object.keys(f.map).find((k) => k.toLowerCase() === key.toLowerCase());
    if (hit === undefined) return undefined;
    v = f.map[hit];
  }
  const t = f.type ?? type;
  switch (t) {
    case "number":
    case "integer": {
      let n = Number(v);
      if (!Number.isFinite(n)) return undefined;
      if (f.unit) n = toMetres(n, f.unit as LengthUnit);
      return t === "integer" ? Math.round(n) : Math.round(n * 1000) / 1000;
    }
    case "string":
      return String(v);
    case "boolean":
      return v === true || v === 1 || /^(y|yes|true|1)$/i.test(String(v));
    case "date": {
      const d = typeof v === "number" ? new Date(v) : new Date(String(v));
      return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
    }
    default:
      return v;
  }
}

const roleOf = (l: LayerSpec) =>
  l.role ?? (l.geometry === "polygon" ? "footprint" : l.geometry === "line" ? "centerline" : "point");

async function townBbox(sql: Sql, townId: string): Promise<[number, number, number, number] | undefined> {
  const [b] = await sql`SELECT ST_XMin(e) AS w, ST_YMin(e) AS s, ST_XMax(e) AS e, ST_YMax(e) AS n
    FROM (SELECT ST_Envelope(boundary) AS e FROM towns WHERE id = ${townId} AND boundary IS NOT NULL) t`;
  return b ? [b.w, b.s, b.e, b.n] : undefined;
}

/**
 * One (town, pack version) ingests in one transaction, under a lock: a failure part way leaves
 * nothing behind to duplicate on retry (claims cannot be deleted), and two syncs at once cannot both
 * ingest it.
 */
export async function ingestPackForTown(ctx: IngestContext): Promise<Record<string, number>> {
  return ctx.sql.begin((tx) => ingestInTransaction({ ...ctx, sql: tx as unknown as Sql })) as Promise<
    Record<string, number>
  >;
}

async function ingestInTransaction(ctx: IngestContext): Promise<Record<string, number>> {
  const { sql, townId, versionId, manifest } = ctx;
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`ingest:${townId}:${versionId}`}))`;
  const [done] =
    await sql`SELECT finished_at FROM ingest_runs WHERE town_id = ${townId} AND pack_version_id = ${versionId}`;
  if (done?.finished_at) return {};
  await sql`INSERT INTO ingest_runs (town_id, pack_version_id) VALUES (${townId}, ${versionId}) ON CONFLICT DO NOTHING`;
  const fetched = new Map<string, FetchResult>();
  const missing: Record<string, number> = {};
  const sourceIds = new Map(
    (
      await sql<
        { key: string; id: string }[]
      >`SELECT key, id FROM sources WHERE pack_version_id = ${versionId}`
    ).map((r) => [r.key, r.id] as const),
  );
  const fetchSource = async (s: Source) => {
    let r = fetched.get(s.key);
    if (!r) {
      const fields = sourceFieldsOf(manifest, s.key);
      ctx.log?.(`fetch ${s.key} (${fields.length} fields)`);
      r = await connectors[s.connector].fetch(s, {
        fields,
        packDir: ctx.packDir,
        bbox: await townBbox(sql, townId),
      });
      fetched.set(s.key, r);
      // Fields a source did not give are listed, never guessed (account numbers only).
      for (const [field, accounts] of Object.entries(r.missing ?? {})) {
        missing[`missing_${field}`] = (missing[`missing_${field}`] ?? 0) + accounts.length;
        ctx.log?.(`${s.key}: no ${field} for ${accounts.length}: ${accounts.join(", ")}`);
      }
      await sql`UPDATE sources SET retrieved_at = ${r.retrievedAt}, source_updated_at = ${r.editedAt},
        raw_sha256 = ${r.rawSha256}, raw_uri = ${s.url ?? s.path ?? null} WHERE id = ${sourceIds.get(s.key)!}`;
    }
    return r;
  };
  const source = (key: string) => manifest.sources.find((s) => s.key === key)!;

  if (manifest.town && manifest.town.id === townId) {
    const b = manifest.town.boundary;
    const r = await fetchSource(source(b.from));
    const geoms = r.records
      .filter((rec) => rec.geometry && matchesWhere(rec.props, b.where))
      .map((rec) => JSON.stringify(rec.geometry));
    if (!geoms.length) throw new Error(`town ${townId}: boundary source returned no features`);
    await sql`UPDATE towns SET boundary = (SELECT ST_Multi(ST_Union(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(g), 4326))))
        FROM unnest(${geoms}::text[]) AS g)
      WHERE id = ${townId}`;
    await sql`UPDATE towns SET origin_lon = ST_X(ST_Centroid(boundary)), origin_lat = ST_Y(ST_Centroid(boundary)),
      origin_h_m = 0 WHERE id = ${townId}`;
  }

  const attrTypes = new Map(
    (await sql<{ key: string; value_type: string }[]>`SELECT key, value_type FROM attribute_defs`).map(
      (r) => [r.key, r.value_type] as const,
    ),
  );
  const counts: Record<string, number> = missing;
  for (const layer of manifest.layers) {
    const s = source(layer.from);
    const r = await fetchSource(s);
    const kept = r.records.filter((rec) => rec.geometry && matchesWhere(rec.props, layer.where));
    const asOf =
      layer.geometry_as_of === "source_edit_date"
        ? (r.editedAt?.toISOString().slice(0, 10) ?? null)
        : (layer.geometry_as_of ?? null);
    counts[layer.key] = await ingestLayer(sql, {
      townId,
      versionId,
      sourceId: sourceIds.get(s.key)!,
      layer,
      records: kept,
      asOf,
      claimsAsOf: asOf ?? r.editedAt?.toISOString().slice(0, 10) ?? null,
      attrTypes,
    });
    ctx.log?.(`layer ${layer.key}: ${counts[layer.key]} entities in town of ${kept.length} records`);
  }
  // Entities the manifest declares (a thing with no outline, such as a house plan) exist before any claim names them.
  for (const e of manifest.entities)
    await sql`INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id)
      VALUES (${townId}, ${e.kind}, ${e.stable_key}, ${versionId})
      ON CONFLICT (town_id, kind, stable_key) DO NOTHING`;
  if (manifest.entities.length) counts.declared_entities = manifest.entities.length;
  // Corrections and contributions carry claims about entities that already exist.
  if (manifest.claims.length) {
    let n = 0;
    const unmatched: string[] = [];
    for (const c of manifest.claims) {
      const r =
        await sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence, as_of, note, source_id)
        SELECT e.id, ${c.key}, ${sql.json(c.value as never)}, ${versionId}, ${c.method}, ${c.confidence}, ${c.as_of ?? null},
          ${c.note ?? null}, ${c.source ? (sourceIds.get(c.source) ?? null) : null}
        FROM entities e WHERE e.town_id = ${townId} AND e.kind = ${c.entity.kind} AND e.stable_key = ${c.entity.stable_key}`;
      n += r.count;
      if (!r.count) unmatched.push(`${c.entity.kind}/${c.entity.stable_key}`);
    }
    // A claim that names nothing is a mistake in the pack, not data to skip: the sync fails with its name.
    if (unmatched.length)
      throw new Error(
        `pack ${manifest.name} has ${unmatched.length} claim(s) naming no entity in town ${townId}: ${[...new Set(unmatched)].join(", ")}`,
      );
    counts.claims = n;
  }
  await sql`UPDATE ingest_runs SET finished_at = clock_timestamp(), counts = ${sql.json(counts)}
    WHERE town_id = ${townId} AND pack_version_id = ${versionId}`;
  return counts;
}

interface LayerJob {
  townId: string;
  versionId: string;
  sourceId: string;
  layer: LayerSpec;
  records: SourceRecord[];
  asOf: string | null;
  /** When the values were last edited at the source: what a `seen` correction is dated against. */
  claimsAsOf: string | null;
  attrTypes: Map<string, string>;
}

async function ingestLayer(sql: Sql, job: LayerJob): Promise<number> {
  const { layer } = job;
  const rows: { k: string; g: string }[] = [];
  const claimRows: { k: string; key: string; v: string; m: string }[] = [];
  for (const rec of job.records) {
    const id = rec.props[layer.id];
    if (id === null || id === undefined || String(id).trim() === "") continue;
    const k = String(id).replaceAll("\u0000", "").trim();
    rows.push({ k, g: JSON.stringify(rec.geometry) });
    for (const [key, f] of Object.entries(layer.fields)) {
      const v = convertValue(rec.props[f.from], f, job.attrTypes.get(key) ?? "string");
      if (v !== undefined) claimRows.push({ k, key, v: JSON.stringify(v), m: f.method ?? layer.method });
    }
  }
  if (!rows.length) return 0;
  {
    const tx = sql;
    await tx`DROP TABLE IF EXISTS pg_temp.stage`;
    await tx`DROP TABLE IF EXISTS pg_temp.stage_claims`;
    await tx`CREATE TEMP TABLE stage (k text, g geometry) ON COMMIT DROP`;
    await tx`CREATE TEMP TABLE stage_claims (k text, key text, v jsonb, m text) ON COMMIT DROP`;
    for (let i = 0; i < rows.length; i += 2000) {
      const batch = rows.slice(i, i + 2000);
      await tx`INSERT INTO stage (k, g)
        SELECT k, ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(g), 4326))
        FROM unnest(${batch.map((r) => r.k)}::text[], ${batch.map((r) => r.g)}::text[]) AS t(k, g)`;
    }
    for (let i = 0; i < claimRows.length; i += 5000) {
      const batch = claimRows.slice(i, i + 5000);
      await tx`INSERT INTO stage_claims (k, key, v, m)
        SELECT k, key, v::jsonb, m FROM unnest(${batch.map((r) => r.k)}::text[], ${batch.map((r) => r.key)}::text[],
          ${batch.map((r) => r.v)}::text[], ${batch.map((r) => r.m)}::text[]) AS t(k, key, v, m)`;
    }
    // Without these, the claim insert below compares every claim with every staged row
    // (minutes for a whole town); with them it is a few seconds.
    await tx`CREATE INDEX ON stage (k)`;
    await tx`CREATE INDEX ON stage_claims (k)`;
    await tx`ANALYZE stage`;
    await tx`ANALYZE stage_claims`;
    if (layer.clip_to_town)
      await tx`DELETE FROM stage s USING towns t WHERE t.id = ${job.townId}
        AND (t.boundary IS NULL OR NOT ST_Intersects(s.g, t.boundary))`;
    await tx`INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id)
      SELECT DISTINCT ${job.townId}, ${layer.entity_kind}, k, ${job.versionId}::uuid FROM stage
      ON CONFLICT (town_id, kind, stable_key) DO NOTHING`;
    await tx`INSERT INTO geometry_claims (entity_id, role, geom, pack_version_id, source_id, method, confidence, as_of)
      SELECT e.id, ${roleOf(layer)}, s.g, ${job.versionId}::uuid, ${job.sourceId}::uuid, ${layer.method}, ${layer.confidence},
        ${job.asOf}::date
      FROM stage s JOIN entities e ON e.town_id = ${job.townId} AND e.kind = ${layer.entity_kind} AND e.stable_key = s.k`;
    await tx`INSERT INTO claims (entity_id, key, value, pack_version_id, source_id, method, confidence, as_of)
      SELECT e.id, c.key, c.v, ${job.versionId}::uuid, ${job.sourceId}::uuid, c.m, ${layer.confidence}, ${job.claimsAsOf}::date
      FROM stage_claims c JOIN entities e ON e.town_id = ${job.townId} AND e.kind = ${layer.entity_kind} AND e.stable_key = c.k
      WHERE EXISTS (SELECT 1 FROM stage s WHERE s.k = c.k)`;
    const [n] = await tx`SELECT count(DISTINCT k)::int AS n FROM stage`;
    return n!.n as number;
  }
}

/**
 * Links between entities that share a match attribute, or where one's outline contains the other.
 * Idempotent; runs after every ingest.
 */
export async function linkTown(sql: Sql, townId: string): Promise<number> {
  const layers = await sql<
    { version_id: string; entity_kind: string; mapping: { links: LayerSpec["links"] } }[]
  >`
    SELECT l.pack_version_id AS version_id, l.entity_kind, l.mapping
    FROM layers l JOIN town_packs tp ON tp.active_version_id = l.pack_version_id AND tp.town_id = ${townId} AND tp.enabled`;
  let total = 0;
  for (const l of layers)
    for (const link of l.mapping.links ?? []) {
      if (link.contains) {
        // This layer's own outlines against the targets' geometry from any active pack version.
        const r = await sql`
          INSERT INTO entity_links (from_entity_id, to_entity_id, rel, pack_version_id, method, confidence)
          SELECT DISTINCT a.entity_id, b.entity_id, ${link.rel}, ${l.version_id}::uuid, 'measured', 'high'
          FROM geometry_claims a
          JOIN entities ea ON ea.id = a.entity_id AND ea.kind = ${l.entity_kind} AND ea.town_id = ${townId}
          JOIN geometry_claims b ON ST_Contains(a.geom, b.geom) AND b.entity_id <> a.entity_id
          JOIN entities eb ON eb.id = b.entity_id AND eb.kind = ${link.to_kind} AND eb.town_id = ${townId}
          JOIN town_packs tb ON tb.town_id = ${townId} AND tb.active_version_id = b.pack_version_id AND tb.enabled
          WHERE a.pack_version_id = ${l.version_id}
            AND NOT EXISTS (SELECT 1 FROM entity_links x WHERE x.from_entity_id = a.entity_id
              AND x.to_entity_id = b.entity_id AND x.rel = ${link.rel} AND x.pack_version_id = ${l.version_id})`;
        total += r.count;
        continue;
      }
      const r = await sql`
        INSERT INTO entity_links (from_entity_id, to_entity_id, rel, pack_version_id, method, confidence)
        SELECT DISTINCT a.entity_id, b.entity_id, ${link.rel}, ${l.version_id}::uuid, 'recorded', 'medium'
        FROM claims a
        JOIN entities ea ON ea.id = a.entity_id AND ea.kind = ${l.entity_kind} AND ea.town_id = ${townId}
        JOIN claims b ON b.key = a.key AND b.value = a.value AND b.entity_id <> a.entity_id
        JOIN entities eb ON eb.id = b.entity_id AND eb.kind = ${link.to_kind} AND eb.town_id = ${townId}
        JOIN town_packs tb ON tb.town_id = ${townId} AND tb.active_version_id = b.pack_version_id AND tb.enabled
        WHERE a.key = ${link.match!} AND a.pack_version_id = ${l.version_id}
          AND NOT EXISTS (SELECT 1 FROM entity_links x WHERE x.from_entity_id = a.entity_id
            AND x.to_entity_id = b.entity_id AND x.rel = ${link.rel} AND x.pack_version_id = ${l.version_id})`;
      total += r.count;
    }
  return total;
}
