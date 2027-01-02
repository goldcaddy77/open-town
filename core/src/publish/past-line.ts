// Roads past the town line. A layer that says `clip_to_town: false` keeps its lines past the town's edge; the area
// that ends at the town line publishes them as far as the land is published, into the rough and middle levels of the
// pyramid only. They are plain strips on the land: never in a chunk, so no walk, wire or home's street can attach.
import { SUPERCHUNK_M } from "@opentown/contracts";
import type { Sql } from "../db";
import type { KindCount } from "./count-check";
import { GAP_REASONS, type SourceEntity } from "./count-check";

/** The most roads one layer reads past the line in one publish: a bound on the list, not an expected size. */
export const PAST_LINE_MAX = 50_000;
/** A far stretch is drawn with corners no closer to its line than this, metres, so a long road stays few triangles. */
export const PAST_LINE_SIMPLIFY_M = 1;

/**
 * Whether a layer's lines belong past the town line: the layer says `clip_to_town: false` and draws roads. `town` is the
 * town's own road list, which is also published inside (walkable); `only` is a layer that is only ever drawn past the
 * line, so it is never cut into an area's chunks.
 */
export function pastLineRole(
  layer: {
    key: string;
    pack_version_id: string;
    geometry_type: string;
    render?: { recipe?: string; walkable?: boolean } | null;
  },
  manifests: ReadonlyMap<string, { layers?: readonly { key: string; clip_to_town?: boolean }[] }>,
): "town" | "only" | null {
  if (layer.geometry_type !== "line" || layer.render?.recipe !== "ribbon") return null;
  const spec = manifests.get(layer.pack_version_id)?.layers?.find((x) => x.key === layer.key);
  if (spec?.clip_to_town !== false) return null;
  return layer.render.walkable ? "town" : "only";
}

/**
 * The superchunks the pyramid gives land, as their south-west corners in local metres [west, south]: one for every
 * superchunk that holds a chunk of the release. A road is published past the line only over these, because a superchunk
 * with no street-level chunk gets no file at all. A superchunk that has only an earlier building's record is left out
 * here (its land is there, but a far road over it is counted as past the land).
 */
export function landCellsOf(chunkIds: Iterable<string>, chunkSize: number): [number, number][] {
  const cells = new Map<string, [number, number]>();
  for (const id of chunkIds) {
    const [i, j] = id.split("@")[0]!.split("_").map(Number) as [number, number];
    if (!Number.isFinite(i) || !Number.isFinite(j)) continue;
    const [w, s] = [Math.floor((i * chunkSize) / SUPERCHUNK_M), Math.floor((j * chunkSize) / SUPERCHUNK_M)];
    cells.set(`${w}_${s}`, [w * SUPERCHUNK_M, s * SUPERCHUNK_M]);
  }
  return [...cells.values()].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
}

export interface PastLineRow {
  id: string;
  /** The line's part past the area's edge and inside the land, as lon/lat lines. */
  lines: number[][][];
}

/**
 * The part of each road of a kind that lies past an area's edge and over the land, in lon/lat. One read of the town's
 * roads of that kind through the town and kind index and the geography index, once per area and layer for a publish.
 * `landRings` are the land's superchunks, each a closed lon/lat ring; the roads are cut to their union. A list that
 * reaches `PAST_LINE_MAX` is refused rather than cut: roads past the limit would be given a wrong reason.
 */
export async function readPastLine(
  sql: Sql,
  townId: string,
  areaId: string,
  entityKind: string,
  landRings: number[][][],
  linesOf: (g: { type: string; coordinates?: unknown; geometries?: unknown[] }) => number[][][],
): Promise<PastLineRow[]> {
  if (!landRings.length) return [];
  const box = JSON.stringify({ type: "MultiPolygon", coordinates: landRings.map((r) => [r]) });
  const rows = await sql<{ id: string; geom: string | null }[]>`
    SELECT DISTINCT ON (e.id) e.id::text AS id,
      ST_AsGeoJSON(ST_CollectionExtract(ST_Intersection(ST_Difference(rg.geom, ca.area), land.g), 2)) AS geom
    FROM entities e
    JOIN resolved_geometry rg ON rg.entity_id = e.id
    JOIN coverage_areas ca ON ca.id = ${areaId}
    CROSS JOIN (SELECT ST_UnaryUnion(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(${box}), 4326))) AS g) land
    WHERE e.town_id = ${townId} AND e.kind = ${entityKind}
      AND ST_Intersects(rg.geom, land.g) AND NOT ST_CoveredBy(rg.geom, ca.area)
    ORDER BY e.id, e.stable_key LIMIT ${PAST_LINE_MAX}`;
  if (rows.length >= PAST_LINE_MAX)
    throw new Error(
      `more than ${PAST_LINE_MAX - 1} roads of ${entityKind} reach past the town line: raise PAST_LINE_MAX`,
    );
  return rows
    .map((r) => ({
      id: r.id,
      lines: r.geom ? linesOf(JSON.parse(r.geom)).filter((ln) => ln.length >= 2) : [],
    }))
    .filter((r) => r.lines.length > 0);
}

/**
 * The count line of a layer's far stretches, apart from the layer's own: how many roads came in, how many have a
 * stretch published past the line, and why the rest have none (hidden, joined, not redistributable, gone, nothing past
 * the town line, or past the land). `published` is the set of ids with a stretch.
 */
export function reconcilePastLine(
  layer: string,
  source: readonly SourceEntity[],
  published: ReadonlySet<string>,
): KindCount {
  const gaps = Object.fromEntries([...GAP_REASONS, "unexplained"].map((r) => [r, 0])) as KindCount["gaps"];
  let count = 0;
  for (const e of source) {
    if (published.has(e.id)) {
      count++;
      continue;
    }
    if (e.hidden) gaps.hidden++;
    else if (e.suppressed) gaps.duplicate++;
    else if (e.forbidden) gaps.not_redistributable++;
    else if (e.gone) gaps.gone++;
    // Nothing of it lies outside the area's edge, or it lies outside the land: either way nothing is drawn past the line.
    else if (e.inside) gaps.in_town++;
    else gaps.past_edge++;
  }
  return {
    layer: `${layer} past the town line`,
    source: source.length,
    published: count,
    keptForServiceDrop: 0,
    gaps,
  };
}

/** Whether a point lies within `tolM` of a line. */
function nearLine(p: readonly [number, number], line: readonly [number, number][], tolM: number): boolean {
  for (let i = 1; i < line.length; i++)
    if (distanceToSegment(p, line[i - 1]!, line[i]!).d <= tolM) return true;
  return false;
}

function distanceToSegment(
  p: readonly [number, number],
  a: readonly [number, number],
  b: readonly [number, number],
): { d: number; t: number } {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return { d: Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy)), t };
}

/**
 * One end of a far stretch with the part a single near line already draws taken off. The stretch is walked from its first
 * corner while the ground itself (each whole segment, not just its corners) stays on that one near line; it starts again
 * where the near line ends. Returns the stretch as it was when its first corner is on no near line or nothing is
 * covered, `null` when all of it is covered.
 */
function trimStart(
  near: readonly [number, number][][],
  ln: [number, number][],
  tolM: number,
): [number, number][] | null {
  let best: { i: number; pt: [number, number] | null; reach: number } | null = null;
  for (const n of near) {
    if (!nearLine(ln[0]!, n, tolM)) continue;
    let i = 0;
    let pt: [number, number] | null = null;
    for (; i < ln.length - 1; i++) {
      const [a, b] = [ln[i]!, ln[i + 1]!];
      const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (nearLine(b, n, tolM) && nearLine(mid, n, tolM)) continue;
      // The near line ends on this segment: the stretch starts again there, if that is past the segment's start.
      let far = 0;
      for (const end of [n[0]!, n[n.length - 1]!]) {
        const { d, t } = distanceToSegment(end, a, b);
        const along = t * Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (d <= tolM && along > tolM && along > far) {
          far = along;
          pt = end;
        }
      }
      break;
    }
    const covered = i >= ln.length - 1;
    const reach = covered ? Number.POSITIVE_INFINITY : i + (pt ? 0.5 : 0);
    if (!best || reach > best.reach) best = { i: covered ? -1 : i, pt, reach };
  }
  if (!best) return ln;
  if (best.i === -1) return null;
  if (!best.pt) return best.i === 0 ? ln : ln.slice(best.i);
  // The next corner may lie on the new start: leave it out rather than repeat the point.
  const rest = ln.slice(best.i + 1);
  if (rest.length > 1 && Math.hypot(rest[0]![0] - best.pt[0], rest[0]![1] - best.pt[1]) <= tolM) rest.shift();
  return [best.pt, ...rest];
}

/** `trimStart` again and again until nothing more comes off: an overlap covered by several near lines that touch. */
function trimStartAll(
  near: readonly [number, number][][],
  line: [number, number][],
  tolM: number,
): [number, number][] | null {
  let cur: [number, number][] | null = line;
  for (let n = 0; cur && n <= near.length; n++) {
    const next: [number, number][] | null = trimStart(near, cur, tolM);
    if (!next || next.length < 2) return null;
    if (next.length === cur.length && next[0]![0] === cur[0]![0] && next[0]![1] === cur[0]![1]) return next;
    cur = next;
  }
  return cur;
}

/**
 * The far stretches of a road with the part its own near lines already draw taken off, at each end separately: a
 * stretch that starts on a near line (the near cut of a home's street runs up to 30 m past the town line) starts again
 * where that near line ends, so the two meet at one point and the ground between is drawn once. A stretch between two
 * near cuts of one road (a road that leaves the town and comes back) keeps the ground between them. A stretch that
 * meets nothing stays as it is; one wholly on a near line is dropped.
 */
export function trimNearOverlap(
  near: readonly [number, number][][],
  far: readonly [number, number][][],
  tolM: number,
): [number, number][][] {
  const out: [number, number][][] = [];
  for (const line of far) {
    const head = trimStartAll(near, line, tolM);
    if (!head) continue;
    const tail = trimStartAll(near, [...head].reverse(), tolM);
    if (!tail || tail.length < 2) continue;
    out.push(tail.reverse());
  }
  return out;
}
