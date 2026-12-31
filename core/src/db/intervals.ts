// Interval claims: a fact is one row from the world event that first asserts it until a narrow
// retraction row closes it. This file holds what every writer and reader of that model shares: the
// canonical geometry hash, sequence allocation, "which rows count now", the derivation walk, and the
// pure planner that turns legacy duplicate rows into intervals.
import { createHash } from "node:crypto";
import type { Sql } from "./index";

/** Seq numbers cross the driver as text (int8): kept as strings and cast in SQL. */
export type Seq = string;

export const sha256Hex = (s: string): string => createHash("sha256").update(s).digest("hex");

/** JSON with object keys sorted, so equal values give equal text whatever order they were built in. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v !== null && typeof v === "object")
    return `{${Object.keys(v as object)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

// ---------------------------------------------------------------------------------------------
// Canonical geometry
// ---------------------------------------------------------------------------------------------

/** Grid cells per degree: one cell is one centimetre of latitude. A cell of longitude is never wider. */
export const GRID_PER_DEGREE = 11131949.079;

type Pt = readonly [number, number];
export interface GeoJsonGeometry {
  type: string;
  coordinates?: unknown;
  geometries?: GeoJsonGeometry[];
}
export interface CanonicalGeometry {
  type: string;
  coordinates?: unknown;
  geometries?: CanonicalGeometry[];
}

const snap = (p: unknown): Pt => {
  const [x, y] = p as number[];
  return [Math.round(x! * GRID_PER_DEGREE), Math.round(y! * GRID_PER_DEGREE)];
};
const cmp = (a: Pt, b: Pt) => a[0] - b[0] || a[1] - b[1];
const eq = (a: Pt, b: Pt) => a[0] === b[0] && a[1] === b[1];
const key = (v: unknown) => JSON.stringify(v);
const byKey = <T>(list: T[]): T[] =>
  list
    .map((v) => [key(v), v] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([, v]) => v);

function dedupeRun(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) if (!out.length || !eq(out[out.length - 1]!, p)) out.push(p);
  return out;
}

/** Twice the signed area on the integer grid: positive when the ring runs counter-clockwise. */
function area2(ring: Pt[]): bigint {
  let a = 0n;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    a += BigInt(p[0]) * BigInt(q[1]) - BigInt(q[0]) * BigInt(p[1]);
  }
  return a;
}

/** One ring: snapped, closed, wound the wanted way and started at its smallest vertex. */
function canonicalRing(raw: unknown[], exterior: boolean): Pt[] {
  let pts = dedupeRun(raw.map(snap));
  if (pts.length > 1 && eq(pts[0]!, pts[pts.length - 1]!)) pts.pop();
  if (pts.length < 3) return [...pts, ...(pts.length ? [pts[0]!] : [])];
  const ccw = area2(pts) > 0n;
  if (area2(pts) !== 0n && ccw !== exterior) pts = pts.reverse();
  let min = pts[0]!;
  for (const p of pts) if (cmp(p, min) < 0) min = p;
  // A ring that touches itself can hold its smallest vertex twice: take the rotation that sorts first.
  let best: Pt[] | null = null;
  for (let i = 0; i < pts.length; i++) {
    if (!eq(pts[i]!, min)) continue;
    const rot = [...pts.slice(i), ...pts.slice(0, i)];
    if (!best || key(rot) < key(best)) best = rot;
  }
  return [...best!, best![0]!];
}

function canonicalPolygon(rings: unknown[][][]): Pt[][] {
  const [outer, ...holes] = rings;
  return [canonicalRing(outer ?? [], true), ...byKey(holes.map((h) => canonicalRing(h, false)))];
}

/**
 * The same shape in one form: coordinates snapped to a global integer centimetre grid, exterior rings
 * counter-clockwise and interior rings clockwise, every ring starting at its smallest vertex, and
 * unordered collections (holes, parts) sorted. A source that re-exports a shape with rotated rings,
 * the opposite winding or sub-centimetre float noise gives the same result, so never a new version.
 * Line direction is kept: a reversed line is a different claim.
 */
export function canonicalizeGeometry(g: GeoJsonGeometry): CanonicalGeometry {
  const c = g.coordinates as never;
  switch (g.type) {
    case "Point":
      return { type: "Point", coordinates: snap(c) };
    case "MultiPoint":
      return { type: "MultiPoint", coordinates: byKey(dedupeRun(byKey((c as unknown[]).map(snap)))) };
    case "LineString":
      return { type: "LineString", coordinates: dedupeRun((c as unknown[]).map(snap)) };
    case "MultiLineString":
      return {
        type: "MultiLineString",
        coordinates: byKey((c as unknown[][]).map((l) => dedupeRun(l.map(snap)))),
      };
    case "Polygon":
      return { type: "Polygon", coordinates: canonicalPolygon(c) };
    case "MultiPolygon":
      return {
        type: "MultiPolygon",
        coordinates: byKey((c as unknown[][][][]).map((p) => canonicalPolygon(p))),
      };
    case "GeometryCollection":
      return {
        type: "GeometryCollection",
        geometries: byKey((g.geometries ?? []).map(canonicalizeGeometry)),
      };
    default:
      throw new Error(`cannot canonicalize a ${g.type} geometry`);
  }
}

export const canonicalGeomHash = (g: GeoJsonGeometry): string =>
  sha256Hex(JSON.stringify(canonicalizeGeometry(g)));

// ---------------------------------------------------------------------------------------------
// World events
// ---------------------------------------------------------------------------------------------

export const WORLD_EVENT_KINDS = [
  "pack_ingest",
  "correction",
  "estimator_update",
  "historical_correction",
  "era_upgrade",
] as const;
export type WorldEventKind = (typeof WORLD_EVENT_KINDS)[number];

/**
 * The next seq, above `floor` (a town's high-water mark) when one is given, above the highest number
 * any release published (the database function reads it), and above OPENTOWN_HIGH_WATER_SEQ when set,
 * so a database restored from a backup never reissues a number the live site already carries.
 */
/** OPENTOWN_HIGH_WATER_SEQ as a whole number, or null when unset or empty. */
export function envHighWaterSeq(): string | null {
  const env = process.env.OPENTOWN_HIGH_WATER_SEQ?.trim() || null;
  if (env && !/^\d+$/.test(env)) throw new Error("OPENTOWN_HIGH_WATER_SEQ must be a whole number");
  return env;
}

export async function allocateSeq(sql: Sql, floor?: Seq | null): Promise<Seq> {
  const env = envHighWaterSeq();
  const [r] = await sql<
    { s: string }[]
  >`SELECT opentown_alloc_seq(GREATEST(${floor ?? null}::bigint, ${env ?? null}::bigint))::text AS s`;
  return r!.s;
}

export interface WorldEventInput {
  townId: string;
  kind: WorldEventKind;
  title: string;
  packVersionId?: string | null;
  releaseId?: string | null;
  occurredAt?: Date | string | null;
  orderHint?: number;
  eraLevel?: number;
  floor?: Seq | null;
  /** False for a beat the time slider must not show (default true). */
  visible?: boolean;
}

/** Records one beat of a town's story and returns its seq. */
export async function createWorldEvent(sql: Sql, e: WorldEventInput): Promise<Seq> {
  const seq = await allocateSeq(sql, e.floor);
  await sql`INSERT INTO world_events (seq, town_id, occurred_at, kind, title, pack_version_id, release_id, order_hint, era_level, visible)
    VALUES (${seq}::bigint, ${e.townId}, COALESCE(${e.occurredAt ?? null}::timestamptz, now()), ${e.kind}, ${e.title},
      ${e.packVersionId ?? null}, ${e.releaseId ?? null}, ${e.orderHint ?? 0}, ${e.eraLevel ?? 1}, ${e.visible ?? true})`;
  return seq;
}

/** Hands out one event the first time it is asked for: a run that changes nothing records nothing. */
export function lazyEvent(sql: Sql, e: WorldEventInput): () => Promise<Seq> {
  let seq: Promise<Seq> | undefined;
  return () => {
    seq ??= createWorldEvent(sql, e);
    return seq;
  };
}

// ---------------------------------------------------------------------------------------------
// Which rows count now
// ---------------------------------------------------------------------------------------------

/**
 * The condition for a claim `c` (joined to its town pack `tp`) to count: a legacy row (no seq) while
 * its own version is the pack's active one; an interval row while no retraction closes it. A
 * retraction written by a revoked version is ignored, so revoking falls back to what held before.
 * The caller joins `pack_versions` on the claim, excludes revoked ones, and joins `tp` by pack.
 */
/** No retraction by a version that still stands closes this row. */
export const claimOpen = (sql: Sql, c: string) => sql`NOT EXISTS (
  SELECT 1 FROM claim_retractions rr LEFT JOIN pack_versions rv ON rv.id = rr.pack_version_id
  WHERE rr.claim_id = ${sql(c)}.id AND (rv.id IS NULL OR rv.status <> 'revoked'))`;
export const geometryOpen = (sql: Sql, g: string) => sql`NOT EXISTS (
  SELECT 1 FROM geometry_claim_retractions rr LEFT JOIN pack_versions rv ON rv.id = rr.pack_version_id
  WHERE rr.geometry_claim_id = ${sql(g)}.id AND (rv.id IS NULL OR rv.status <> 'revoked'))`;
export const linkOpen = (sql: Sql, l: string) => sql`NOT EXISTS (
  SELECT 1 FROM entity_link_retractions rr LEFT JOIN pack_versions rv ON rv.id = rr.pack_version_id
  WHERE rr.entity_link_id = ${sql(l)}.id AND (rv.id IS NULL OR rv.status <> 'revoked'))`;

export const claimCounts = (sql: Sql, c: string, tp: string) => sql`(
  (${sql(c)}.asserted_seq IS NULL AND ${sql(tp)}.active_version_id = ${sql(c)}.pack_version_id)
  OR (${sql(c)}.asserted_seq IS NOT NULL AND ${claimOpen(sql, c)}))`;

export const geometryCounts = (sql: Sql, g: string, tp: string) => sql`(
  (${sql(g)}.asserted_seq IS NULL AND ${sql(tp)}.active_version_id = ${sql(g)}.pack_version_id)
  OR (${sql(g)}.asserted_seq IS NOT NULL AND ${geometryOpen(sql, g)}))`;

export const linkCounts = (sql: Sql, l: string, tp: string) => sql`(
  (${sql(l)}.asserted_seq IS NULL AND ${sql(tp)}.active_version_id = ${sql(l)}.pack_version_id)
  OR (${sql(l)}.asserted_seq IS NOT NULL AND ${linkOpen(sql, l)}))`;

/** The same condition as text, for the one query that is built as a string (the geometry ranking). */
export const GEOMETRY_COUNTS_TEXT = (g: string, tp: string) => `(
  (${g}.asserted_seq IS NULL AND ${tp}.active_version_id = ${g}.pack_version_id)
  OR (${g}.asserted_seq IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM geometry_claim_retractions rr LEFT JOIN pack_versions rv ON rv.id = rr.pack_version_id
    WHERE rr.geometry_claim_id = ${g}.id AND (rv.id IS NULL OR rv.status <> 'revoked'))))`;

// ---------------------------------------------------------------------------------------------
// Derivation edges
// ---------------------------------------------------------------------------------------------

export interface DerivationEdge {
  parent: string;
  child: string;
}

/**
 * Every claim downstream of `roots` (children, their children, ...), nearest first, never the roots
 * themselves. A cycle in the edges is walked once and stops: each claim is visited at most once.
 */
export function downstreamOf(edges: DerivationEdge[], roots: string[]): string[] {
  const children = new Map<string, string[]>();
  for (const e of edges) {
    let list = children.get(e.parent);
    if (!list) children.set(e.parent, (list = []));
    list.push(e.child);
  }
  const seen = new Set<string>(roots);
  const out: string[] = [];
  let frontier = [...new Set(roots)];
  while (frontier.length) {
    const next: string[] = [];
    for (const p of frontier)
      for (const c of children.get(p) ?? [])
        if (!seen.has(c)) {
          seen.add(c);
          out.push(c);
          next.push(c);
        }
    frontier = next;
  }
  return out;
}

/** The same walk in the database: a recursive query with a `CYCLE` guard, so synthetic loops end. */
export async function downstreamClaims(sql: Sql, roots: string[]): Promise<{ id: string; depth: number }[]> {
  if (!roots.length) return [];
  const rows = await sql<{ id: string; depth: number }[]>`
    WITH RECURSIVE walk(claim_id, depth) AS (
      SELECT d.child_claim_id, 1 FROM claim_derivations d WHERE d.parent_claim_id = ANY(${roots}::uuid[])
      UNION ALL
      SELECT d.child_claim_id, w.depth + 1 FROM walk w JOIN claim_derivations d ON d.parent_claim_id = w.claim_id
    ) CYCLE claim_id SET is_cycle USING path
    SELECT claim_id AS id, min(depth)::int AS depth FROM walk
    WHERE NOT is_cycle AND NOT (claim_id = ANY(${roots}::uuid[])) GROUP BY claim_id ORDER BY min(depth), claim_id`;
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Legacy rows to intervals
// ---------------------------------------------------------------------------------------------

export interface LegacyRow {
  id: string;
  /** The pack version the row was written under. */
  version: string;
  /** Everything that makes two rows the same fact, other than the version. */
  identity: string;
}

export interface IntervalPlan {
  /** One row per run of consecutive versions that held the fact: it opens at `from`, closes at `to` (null: still open). */
  keep: { id: string; identity: string; from: string; to: string | null }[];
  /** Duplicates inside a kept run, each pointing at the row that stands for them. */
  drop: { id: string; keeper: string }[];
  /** Rows written under a version that is not in the order (a revoked one): left as they are. */
  untouched: string[];
}

/**
 * `order` is the pack's versions for one town, oldest first. A fact held by v1 and v2 and gone from v3
 * is one interval [v1, v3); the same fact back in v5 is a second interval. Pure.
 */
export function planIntervals(rows: LegacyRow[], order: string[]): IntervalPlan {
  const ord = new Map(order.map((v, i) => [v, i] as const));
  const groups = new Map<string, Map<number, string[]>>();
  const untouched: string[] = [];
  for (const r of rows) {
    const o = ord.get(r.version);
    if (o === undefined) {
      untouched.push(r.id);
      continue;
    }
    let g = groups.get(r.identity);
    if (!g) groups.set(r.identity, (g = new Map()));
    let ids = g.get(o);
    if (!ids) g.set(o, (ids = []));
    ids.push(r.id);
  }
  const plan: IntervalPlan = { keep: [], drop: [], untouched };
  for (const [identity, g] of groups) {
    const ords = [...g.keys()].sort((a, b) => a - b);
    let i = 0;
    while (i < ords.length) {
      let j = i;
      while (j + 1 < ords.length && ords[j + 1] === ords[j]! + 1) j++;
      const ids = ords.slice(i, j + 1).flatMap((o) => g.get(o)!);
      const keeper = ids[0]!;
      plan.keep.push({ id: keeper, identity, from: order[ords[i]!]!, to: order[ords[j]! + 1] ?? null });
      for (const id of ids.slice(1)) plan.drop.push({ id, keeper });
      i = j + 1;
    }
  }
  return plan;
}

// ---------------------------------------------------------------------------------------------
// What a folded run keeps
// ---------------------------------------------------------------------------------------------

/** The date, source and note one duplicate row carried; `as_of` is `YYYY-MM-DD`. */
export interface FactStamp {
  as_of: string | null;
  source_id: string | null;
  note: string | null;
}

/**
 * What the one row standing for a run of duplicates carries. `members` are the run's rows, oldest version
 * first. The date is the newest any of them held; the source and the note are those of the latest version that
 * held one (a later row with no date still wins them), so a row folded away never takes its date, source or note with it. Pure.
 */
export function foldedStamp(members: readonly FactStamp[]): FactStamp {
  const last = <K extends "source_id" | "note">(k: K) =>
    [...members].reverse().find((m) => m[k] !== null)?.[k] ?? null;
  let as_of: string | null = null;
  for (const m of members) if (m.as_of !== null && (as_of === null || m.as_of > as_of)) as_of = m.as_of;
  return { as_of, source_id: last("source_id"), note: last("note") };
}
