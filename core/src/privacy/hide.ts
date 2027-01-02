// Hiding a home. `hide` keeps the record and only adds restrictions, so the firewall and the canary scan
// keep the home out of every file the town publishes, its past included; `show` switches them off again.
// Nothing is deleted, so a home that was there stays in the town's history. A home is published inside its
// building, so the building is what is hidden, and a building of several homes is hidden only when asked.
import type { Sql } from "../db";
import { linkCounts } from "../db/intervals";
import { blobHashesFor } from "./canary";
import { entitiesNamedByAlias } from "./erase";
import { HIDE_SOURCE, loadPrivacyPolicy } from "./firewall";
import { ADDRESS_KEY, addressVariants, claimsReadAs, normalizeAddress, normalizeText } from "./normalize";

export type HideTarget =
  | { kind: "alias"; namespace: string; externalId: string }
  | { kind: "address"; address: string };

export interface OtherHome {
  id: string;
  kind: string;
  stableKey: string;
}

export type HideResult =
  | { status: "hidden"; entityIds: string[]; hashes: string[] }
  | { status: "already_hidden"; entityIds: string[]; hashes: string[] }
  /** Nothing was changed: the building holds homes the target does not name. */
  | { status: "others_in_building"; entityIds: string[]; hashes: string[]; others: OtherHome[] };

export type ShowResult =
  | { status: "shown"; entityIds: string[]; hashes: string[] }
  | { status: "not_hidden"; entityIds: string[]; hashes: string[] };

interface Subjects {
  /** What gets a restriction: the buildings holding the named homes, or the named thing when no building holds it. */
  subjects: string[];
  others: OtherHome[];
}

const LINK_RELS = ["contains", "address_of", "has_record"];

/** An address with a flat named at its end ("8 Main Street Unit 2", "8 Main Street #2") is the address and the flat. */
export function splitUnit(address: string): { address: string; unit: string | null } {
  const m = /^(.*\S)[\s,]+(?:unit|apt|apartment|flat|suite|#)\s*#?\s*([A-Za-z0-9-]+)\s*$/i.exec(address);
  return m ? { address: m[1]!, unit: m[2]! } : { address, unit: null };
}

/** The entities whose resolved address reads as the normalized `want`: what the firewall reads, not a retracted or beaten claim. */
async function entitiesResolvedAtAddress(t: Sql, townId: string, want: string): Promise<Set<string>> {
  const rows = await t<
    { entity_id: string; key: string; value: unknown }[]
  >`SELECT r.entity_id, r.key, r.value FROM resolved r JOIN entities e ON e.id = r.entity_id AND e.town_id = ${townId}
    WHERE r.key ~* ${ADDRESS_KEY.source} AND jsonb_typeof(r.value) IN ('string', 'number')`;
  const byEntity = new Map<string, { key: string; value: unknown }[]>();
  for (const c of rows) byEntity.set(c.entity_id, [...(byEntity.get(c.entity_id) ?? []), c]);
  return new Set([...byEntity].filter(([, cs]) => claimsReadAs(want, cs)).map(([id]) => id));
}

/**
 * Works out, inside one transaction, what a target names and which other homes share its building. `show`
 * reads every link, open or closed, and does not insist that something matches: the restriction may be the
 * only thing left that knows the home.
 */
async function subjectsOf(t: Sql, townId: string, target: HideTarget, forShow = false): Promise<Subjects> {
  let named: Set<string>;
  // The house numbers and the flat a home record must carry to be the address (an address target only).
  let numbers: Set<string> | null = null;
  let unit: string | null = null;
  if (target.kind === "alias") {
    named = (await entitiesNamedByAlias(t, townId, target.namespace, target.externalId)).entities;
  } else {
    const split = splitUnit(target.address);
    unit = split.unit;
    named = await entitiesResolvedAtAddress(t, townId, normalizeAddress(split.address));
    numbers = new Set(addressVariants(split.address).map((v) => normalizeAddress(v).split(" ")[0] ?? ""));
  }
  if (!named.size) {
    if (forShow) return { subjects: [], others: [] };
    throw new Error(`nothing in town ${townId} matches that ${target.kind}`);
  }
  const ids = [...named];
  const kinds = await t<{ id: string; kind: string }[]>`SELECT id, kind FROM entities
    WHERE town_id = ${townId} AND id = ANY(${ids}::uuid[])`;
  const kindOf = new Map(kinds.map((k) => [k.id, k.kind]));
  // Every link from a named thing to another thing that holds it or is its record.
  const linked = await t<
    { a: string; b: string; kind: string }[]
  >`SELECT DISTINCT CASE WHEN l.from_entity_id = ANY(${ids}::uuid[]) THEN l.from_entity_id ELSE l.to_entity_id END AS a,
      CASE WHEN l.from_entity_id = ANY(${ids}::uuid[]) THEN l.to_entity_id ELSE l.from_entity_id END AS b, o.kind
    FROM entity_links l
    JOIN pack_versions lv ON lv.id = l.pack_version_id AND lv.status <> 'revoked'
    JOIN town_packs tp ON tp.town_id = ${townId} AND tp.pack_id = lv.pack_id AND tp.enabled AND (${forShow} OR ${linkCounts(t, "l", "tp")})
    JOIN entities o ON o.town_id = ${townId}
      AND o.id = CASE WHEN l.from_entity_id = ANY(${ids}::uuid[]) THEN l.to_entity_id ELSE l.from_entity_id END
    WHERE l.rel = ANY(${LINK_RELS}::text[]) AND (l.from_entity_id = ANY(${ids}::uuid[]) OR l.to_entity_id = ANY(${ids}::uuid[]))`;
  const buildings = new Set<string>();
  const homeless = new Set<string>();
  for (const id of ids) {
    if (kindOf.get(id) === "building") buildings.add(id);
    else {
      const holders = linked.filter((l) => l.a === id && l.kind === "building").map((l) => l.b);
      for (const b of holders) buildings.add(b);
      if (!holders.length) homeless.add(id);
    }
  }
  const subjects = [...new Set([...buildings, ...homeless])].sort();
  if (!buildings.size) return { subjects, others: [] };
  // The homes of a building: its home records, or when it has none its address points.
  const bIds = [...buildings];
  const units = await t<
    { building: string; id: string; kind: string; stable_key: string; number: unknown; unit: unknown }[]
  >`SELECT DISTINCT b.id AS building, u.id, u.kind, u.stable_key,
      (SELECT r.value FROM resolved r WHERE r.entity_id = u.id AND r.key = 'home.number' LIMIT 1) AS number,
      (SELECT r.value FROM resolved r WHERE r.entity_id = u.id AND r.key = 'home.unit' LIMIT 1) AS unit
    FROM entities b
    JOIN entity_links l ON l.from_entity_id = b.id OR l.to_entity_id = b.id
    JOIN pack_versions lv ON lv.id = l.pack_version_id AND lv.status <> 'revoked'
    JOIN town_packs tp ON tp.town_id = ${townId} AND tp.pack_id = lv.pack_id AND tp.enabled AND (${forShow} OR ${linkCounts(t, "l", "tp")})
    JOIN entities u ON u.town_id = ${townId} AND u.id <> b.id
      AND u.id = CASE WHEN l.from_entity_id = b.id THEN l.to_entity_id ELSE l.from_entity_id END
    WHERE b.id = ANY(${bIds}::uuid[]) AND l.rel = ANY(${LINK_RELS}::text[]) AND u.kind IN ('home', 'address')`;
  const others: OtherHome[] = [];
  for (const b of bIds) {
    const mine = units.filter((u) => u.building === b);
    const homes = mine.filter((u) => u.kind === "home");
    const group = homes.length ? homes : mine;
    // One home, or one address point, is all there is to hide: nothing else shares the building.
    if (group.length <= 1) continue;
    const singled = (u: (typeof units)[number]) =>
      u.kind === "home" &&
      numbers !== null &&
      numbers.has(normalizeAddress(String(u.number ?? ""))) &&
      (unit === null || normalizeText(String(u.unit ?? "")) === normalizeText(unit));
    if (!forShow && unit !== null && !group.some((u) => named.has(u.id) || singled(u)))
      throw new Error(`nothing in town ${townId} matches that address with unit ${unit}`);
    for (const u of group) {
      // An address with no flat named does not single out one of several homes, and nor does a building's own id.
      const isTarget = named.has(u.id) || (unit !== null && singled(u));
      if (!isTarget) others.push({ id: u.id, kind: u.kind, stableKey: u.stable_key });
    }
  }
  const seen = new Set<string>();
  return {
    subjects,
    others: others
      .filter((o) => !seen.has(o.id) && seen.add(o.id))
      .sort((x, y) => x.stableKey.localeCompare(y.stableKey)),
  };
}

const lockTown = (t: Sql, townId: string) => t`SELECT pg_advisory_xact_lock(hashtext(${`hide:${townId}`}))`;

/**
 * Adds the restrictions that keep a home out of every published file: on the building, on the ground it
 * stands on (so a newer building there is hidden too) and on each of its addresses. Deletes nothing.
 * Repeating it adds nothing. Hashes are the published files that held anything newly hidden.
 */
export async function hideHome(
  sql: Sql,
  opts: { townId: string; target: HideTarget; reason: string; wholeBuilding?: boolean },
): Promise<HideResult> {
  const { townId } = opts;
  return sql.begin(async (tx) => {
    const t = tx as unknown as Sql;
    await lockTown(t, townId);
    const { subjects, others } = await subjectsOf(t, townId, opts.target);
    if (others.length && !opts.wholeBuilding)
      return { status: "others_in_building", entityIds: subjects, hashes: [], others };
    const open = await t<{ entity_id: string }[]>`SELECT DISTINCT entity_id FROM entity_restrictions
      WHERE active AND kind = 'hidden' AND source = ${HIDE_SOURCE} AND entity_id = ANY(${subjects}::uuid[])`;
    const done = new Set(open.map((r) => r.entity_id));
    const fresh = subjects.filter((s) => !done.has(s));
    if (!fresh.length) return { status: "already_hidden", entityIds: subjects, hashes: [] };
    const before = await loadPrivacyPolicy(t, townId);
    // The ground: a point of a newer thing inside it is hidden. One row holds the building and its ground.
    await t`INSERT INTO entity_restrictions (entity_id, town_id, kind, source, spatial_fence)
      SELECT e.id, ${townId}, 'hidden', ${HIDE_SOURCE},
        (SELECT ST_Multi(ST_Union(rg.geom)) FROM resolved_geometry rg WHERE rg.entity_id = e.id)
      FROM entities e WHERE e.town_id = ${townId} AND e.id = ANY(${fresh}::uuid[])`;
    // Each address of the home, so a pack that names the home under a new id still reads as it.
    const labels = await t<
      { entity_id: string; value: unknown }[]
    >`SELECT DISTINCT r.entity_id, r.value FROM resolved r
      WHERE r.key = 'address.label' AND jsonb_typeof(r.value) = 'string' AND r.entity_id = ANY(${fresh}::uuid[])`;
    const keys = new Map<string, Set<string>>(fresh.map((s) => [s, new Set<string>()]));
    for (const l of labels)
      for (const v of addressVariants(String(l.value))) keys.get(l.entity_id)?.add(normalizeAddress(v));
    // The address the operator typed is kept even when nothing resolved carries a label.
    if (opts.target.kind === "address")
      for (const s of fresh)
        for (const v of addressVariants(splitUnit(opts.target.address).address))
          keys.get(s)?.add(normalizeAddress(v));
    for (const [entity, set] of keys)
      for (const k of set)
        await t`INSERT INTO entity_restrictions (entity_id, town_id, kind, source, address_key)
          VALUES (${entity}, ${townId}, 'hidden', ${HIDE_SOURCE}, ${k})`;
    const after = await loadPrivacyPolicy(t, townId);
    const added = [...after.hidden].filter((id) => !before.hidden.has(id));
    return { status: "hidden", entityIds: subjects, hashes: await blobHashesFor(t, added) };
  }) as Promise<HideResult>;
}

/**
 * Switches off the restrictions `hide` wrote for a home. The next publish has it again, with the facts
 * and history it always had. The hashes are the files that may be served again: a file that also holds a
 * home still hidden stays out.
 */
export async function showHome(sql: Sql, opts: { townId: string; target: HideTarget }): Promise<ShowResult> {
  const { townId } = opts;
  return sql.begin(async (tx) => {
    const t = tx as unknown as Sql;
    await lockTown(t, townId);
    const found = await subjectsOf(t, townId, opts.target, true);
    // What `hide` wrote under the address, found again even when the labels have changed since.
    const byKey =
      opts.target.kind === "address"
        ? await t<{ entity_id: string }[]>`SELECT DISTINCT entity_id FROM entity_restrictions
            WHERE active AND kind = 'hidden' AND source = ${HIDE_SOURCE} AND entity_id IS NOT NULL
              AND address_key = ANY(${addressVariants(splitUnit(opts.target.address).address).map(normalizeAddress)}::text[])`
        : [];
    const subjects = [...new Set([...found.subjects, ...byKey.map((r) => r.entity_id)])].sort();
    const before = await loadPrivacyPolicy(t, townId);
    const off = await t`UPDATE entity_restrictions SET active = false
      WHERE active AND kind = 'hidden' AND source = ${HIDE_SOURCE} AND entity_id = ANY(${subjects}::uuid[])`;
    if (!off.count) return { status: "not_hidden", entityIds: subjects, hashes: [] };
    const after = await loadPrivacyPolicy(t, townId);
    const freed = [...before.hidden].filter((id) => !after.hidden.has(id));
    const stillHeld = new Set(await blobHashesFor(t, [...after.hidden]));
    const hashes = (await blobHashesFor(t, freed)).filter((h) => !stillHeld.has(h));
    return { status: "shown", entityIds: subjects, hashes };
  }) as Promise<ShowResult>;
}
