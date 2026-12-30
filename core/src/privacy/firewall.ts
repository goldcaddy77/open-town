// The privacy firewall. `loadPrivacyPolicy` works out, from the town's restrictions, every entity that
// may not be published (hidden) or only as public-record massing (capped): the ones named, their
// successors, whatever stands inside a fence, whatever sits at an address. `applyPrivacyFirewall` is the
// last step before a file is written: it takes those entities out of any artifact, whatever its shape,
// so a restriction holds even when an earlier stage let one through. When several apply, the strictest wins.
import type { Sql } from "../db";
import { linkCounts } from "../db/intervals";
import { ADDRESS_KEY, claimsReadAs, normalizeAddress } from "./normalize";

export type PrivacyLevel = "hidden" | "detail_cap";

export interface PrivacyPolicy {
  hidden: ReadonlySet<string>;
  capped: ReadonlySet<string>;
}

export const EMPTY_POLICY: PrivacyPolicy = { hidden: new Set(), capped: new Set() };

/** Lineage kinds a restriction follows: the thing that replaced, split from or absorbed the restricted one. */
export const LINEAGE_KINDS = ["replaced_by", "split_into", "merged_into"] as const;

/** Keys an entity under a detail cap keeps: its public-record massing, nothing estimated or contributed. */
export const MASSING = /^height\./;

const RANK: Record<PrivacyLevel, number> = { detail_cap: 1, hidden: 2 };
const stricter = (a: PrivacyLevel | undefined, b: PrivacyLevel): PrivacyLevel =>
  a && RANK[a] >= RANK[b] ? a : b;

export interface LineageEdge {
  from: string;
  to: string;
}

/**
 * Carries each seed's level to its successors along `edges` (old to new), as far as the chain goes. A
 * seed whose restriction does not propagate stays itself. The strictest level reaching an entity wins;
 * a loop in the edges is walked once.
 */
export function propagateLineage(
  seeds: { id: string; level: PrivacyLevel; propagate: boolean }[],
  edges: LineageEdge[],
): Map<string, PrivacyLevel> {
  const next = new Map<string, string[]>();
  for (const e of edges) {
    const l = next.get(e.from);
    if (l) l.push(e.to);
    else next.set(e.from, [e.to]);
  }
  const out = new Map<string, PrivacyLevel>();
  for (const s of seeds) {
    out.set(s.id, stricter(out.get(s.id), s.level));
    if (!s.propagate) continue;
    const seen = new Set([s.id]);
    let frontier = [s.id];
    while (frontier.length) {
      const more: string[] = [];
      for (const f of frontier)
        for (const t of next.get(f) ?? [])
          if (!seen.has(t)) {
            seen.add(t);
            out.set(t, stricter(out.get(t), s.level));
            more.push(t);
          }
      frontier = more;
    }
  }
  return out;
}

const toPolicy = (levels: Map<string, PrivacyLevel>): PrivacyPolicy => {
  const hidden = new Set<string>();
  const capped = new Set<string>();
  for (const [id, l] of levels) (l === "hidden" ? hidden : capped).add(id);
  return { hidden, capped };
};

/** The restrictions in force for a town, resolved to the entities they reach right now. */
export async function loadPrivacyPolicy(sql: Sql, townId: string): Promise<PrivacyPolicy> {
  const rows = await sql<
    {
      entity_id: string | null;
      kind: string;
      propagate_lineage: boolean;
      address_key: string | null;
      has_fence: boolean;
      id: string;
    }[]
  >`SELECT r.id, r.entity_id, r.kind, r.propagate_lineage, r.address_key, r.spatial_fence IS NOT NULL AS has_fence
    FROM entity_restrictions r LEFT JOIN entities e ON e.id = r.entity_id
    WHERE r.active AND r.kind IN ('hidden', 'detail_cap') AND COALESCE(r.town_id, e.town_id) = ${townId}`;
  if (!rows.length) return EMPTY_POLICY;
  const seeds: { id: string; level: PrivacyLevel; propagate: boolean }[] = [];
  for (const r of rows) {
    const level = r.kind as PrivacyLevel;
    if (r.entity_id) seeds.push({ id: r.entity_id, level, propagate: r.propagate_lineage });
    if (r.has_fence) {
      // An entity is inside a fence when a point on its surface is: the same test that places it in an area.
      const inside = await sql<{ id: string }[]>`SELECT DISTINCT e.id FROM entity_restrictions r
        JOIN entities e ON e.town_id = ${townId}
        JOIN resolved_geometry rg ON rg.entity_id = e.id
        WHERE r.id = ${r.id} AND ST_Intersects(r.spatial_fence, ST_PointOnSurface(rg.geom))`;
      for (const x of inside) seeds.push({ id: x.id, level, propagate: r.propagate_lineage });
    }
    if (r.address_key) {
      const key = normalizeAddress(r.address_key);
      // Group each entity's address claims: a point with no label still reads as its number and street.
      const rows2 = await sql<
        { entity_id: string; key: string; value: unknown }[]
      >`SELECT r2.entity_id, r2.key, r2.value
        FROM resolved r2 JOIN entities e ON e.id = r2.entity_id AND e.town_id = ${townId}
        WHERE r2.key ~* ${ADDRESS_KEY.source} AND jsonb_typeof(r2.value) IN ('string', 'number')`;
      const byEntity = new Map<string, { key: string; value: unknown }[]>();
      for (const c of rows2) {
        const list = byEntity.get(c.entity_id) ?? [];
        list.push(c);
        byEntity.set(c.entity_id, list);
      }
      const at = [...byEntity].filter(([, cs]) => claimsReadAs(key, cs)).map(([id]) => id);
      if (at.length) {
        // The address point and whatever holds it (the building that contains it) are both at the address.
        const held = await sql<
          { id: string }[]
        >`SELECT DISTINCT CASE WHEN l.from_entity_id = ANY(${at}::uuid[])
            THEN l.to_entity_id ELSE l.from_entity_id END AS id
          FROM entity_links l
          JOIN pack_versions lv ON lv.id = l.pack_version_id AND lv.status <> 'revoked'
          JOIN town_packs tp ON tp.town_id = ${townId} AND tp.pack_id = lv.pack_id AND tp.enabled AND ${linkCounts(sql, "l", "tp")}
          WHERE l.rel IN ('contains', 'address_of')
            AND (l.from_entity_id = ANY(${at}::uuid[]) OR l.to_entity_id = ANY(${at}::uuid[]))`;
        for (const id of new Set([...at, ...held.map((h) => h.id)]))
          seeds.push({ id, level, propagate: r.propagate_lineage });
      }
    }
  }
  const edges = await sql<
    { from: string; to: string }[]
  >`SELECT l.from_entity_id AS "from", l.to_entity_id AS "to"
    FROM entity_lineage l JOIN entities e ON e.id = l.from_entity_id AND e.town_id = ${townId}
    WHERE l.kind IN ${sql([...LINEAGE_KINDS])}`;
  return toPolicy(propagateLineage(seeds, edges));
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Obj = { [k: string]: Json };

const isObj = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x);

/** The entity ids an item names itself by: `_id` or `entity_id`, on it or on its `properties`. */
function idsOf(x: Obj): string[] {
  const out: string[] = [];
  for (const k of ["_id", "entity_id"]) if (typeof x[k] === "string") out.push(x[k] as string);
  const p = x.properties;
  if (isObj(p) && typeof p._id === "string") out.push(p._id);
  return out;
}

/** A feature's properties cut to public-record massing: nothing estimated, photographed or seen. */
export function capProperties(props: Obj): Obj {
  const lead = (k: string): string | undefined => {
    const t = (props._p as Obj | undefined)?.[k];
    return Array.isArray(t) ? (t[0] as string) : undefined;
  };
  const out: Obj = {};
  const p: Obj = {};
  const pe: Obj = {};
  for (const [k, v] of Object.entries(props)) {
    if (k === "_p" || k === "_pe") continue;
    if (k.startsWith("_")) {
      out[k] = v;
      continue;
    }
    const m = lead(k);
    if (!MASSING.test(k) || m === "estimated" || m === "observed_photo" || m === "seen") continue;
    out[k] = v;
    if (isObj(props._p) && props._p[k] !== undefined) p[k] = props._p[k]!;
    if (isObj(props._pe) && props._pe[k] !== undefined) pe[k] = props._pe[k]!;
  }
  if (isObj(props._p) && props._p._geometry !== undefined) p._geometry = props._p._geometry;
  out._p = p;
  if (Object.keys(pe).length) out._pe = pe;
  out._f = { ...(isObj(props._f) ? props._f : {}), detail_cap: true };
  return out;
}

/**
 * The final publish filter, for any artifact (a chunk, a history pool, a past file, an overview, an
 * inspect or timeline file, a manifest): an item naming a hidden entity is dropped, and so is a map
 * keyed by one; a feature of a capped entity keeps its massing only. A capped entity named by an item
 * that is not a feature stays as it is: only a feature has detail to cut.
 */
export function applyPrivacyFirewall<T>(policy: PrivacyPolicy, artifact: T): T {
  if (!policy.hidden.size && !policy.capped.size) return artifact;
  const hiddenItem = (x: unknown) => isObj(x) && idsOf(x).some((i) => policy.hidden.has(i));
  const walk = (x: Json): Json => {
    if (Array.isArray(x))
      return x.filter((i) => !hiddenItem(i) && !(typeof i === "string" && policy.hidden.has(i))).map(walk);
    if (!isObj(x)) return x;
    const out: Obj = {};
    for (const [k, v] of Object.entries(x))
      if (!policy.hidden.has(k) && !hiddenItem(v) && !(typeof v === "string" && policy.hidden.has(v)))
        out[k] = walk(v);
    if (
      isObj(out.properties) &&
      typeof out.properties._id === "string" &&
      policy.capped.has(out.properties._id)
    )
      out.properties = capProperties(out.properties);
    return out;
  };
  return walk(artifact as Json) as T;
}
