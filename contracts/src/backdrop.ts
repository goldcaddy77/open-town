// The background file of one area: the town past the area's edge, simple and small. One file per area,
// written by the publisher and drawn by the page after the street is ready. See docs/backdrop.md.
// Positions are whole decimetres east and north of `at`; heights are whole decimetres above the ground
// under the thing (the page stands each thing on `land`). Nothing in it names a place, a street or a person.
import { z } from "zod";

export const BACKDROP_SCHEMA = 1;

/** How far past the area's edge the background reaches, metres. */
export const BACKDROP_REACH_M = 1500;
/** Buildings and roads inside this distance of the edge keep their outline; past it a building is one block. */
export const BACKDROP_NEAR_M = 300;
/** The file is cut in this many wedges by direction from `at`, one merged mesh each. */
export const BACKDROP_SECTORS = 12;
/** The most wedges one view draws. */
export const BACKDROP_MAX_DRAWN = 6;
/** The most triangles one wedge holds: six of them stay under 25,000. */
export const BACKDROP_SECTOR_TRIANGLES = 4100;
/** The file, gzipped, stays under this. */
export const BACKDROP_MAX_GZIP_BYTES = 500_000;
/** Roofs from an outline: how the page draws a near building's roof. */
export const ROOF_FLAT = 0;
export const ROOF_PYRAMID = 1;
export const ROOF_GABLE = 2;
/** Land is a grid of this many metres a cell; a wood is a grid of blocks this wide. */
export const BACKDROP_LAND_CELL_M = 80;
export const BACKDROP_WOOD_CELL_M = 60;

const ints = z.array(z.number().int());

/**
 * What one wedge holds, each a flat list of whole numbers:
 * - `near`: per building `[tint, x, y, eave, top, roof, k, ...(dx, dy) x k]`, the outline round (x, y); roof is a ROOF_ code.
 * - `far`: per building `[tint, x, y, half_u, half_v, angle_deg, eave, top, gabled]`, a block turned `angle_deg` from east.
 * - `trees`: per tree `[x, y, height, radius, conifer]`.
 * - `wood`: per block `[gx, gy, height]`, its centre at (gx, gy) times the wood cell.
 * - `roads`: per strip `[x1, y1, x2, y2, width]`.
 */
export const BackdropSector = z.object({
  near: ints,
  far: ints,
  trees: ints,
  wood: ints,
  roads: ints,
});
export type BackdropSector = z.infer<typeof BackdropSector>;

export const Backdrop = z.object({
  schema: z.literal(BACKDROP_SCHEMA),
  /** The area's centre in local metres: the file's own origin. */
  at: z.tuple([z.number(), z.number()]),
  /** From `at` to the farthest point of the area's edge, metres. */
  radius_m: z.number(),
  /** Where the land's zero stands above the published ground's datum, metres; 0 when the town has no ground heights. */
  ref_m: z.number().default(0),
  /** Half-width of the square the area's own ground covers, from `at`, metres; the land eases from its edge. */
  flat_half_m: z.number().default(0),
  /** The land: a grid whose first cell corner is (x0, y0) from `at`, in decimetres, `cols` by `rows` corners, row by row. */
  land: z.object({
    cell_m: z.number(),
    x0: z.number().int(),
    y0: z.number().int(),
    cols: z.number().int().min(0),
    rows: z.number().int().min(0),
    /** Decimetres above the area's ground; a corner no cell uses is 0. */
    h: ints,
    /** Which cells are drawn, per wedge: `[col, row]` pairs. */
    cells: z.array(ints).length(BACKDROP_SECTORS),
  }),
  sectors: z.array(BackdropSector).length(BACKDROP_SECTORS),
});
export type Backdrop = z.infer<typeof Backdrop>;

/** The wedge a position (decimetres from `at`) falls in, counted clockwise from north. */
export function sectorOf(x: number, y: number): number {
  const turn = Math.atan2(x, y) / (2 * Math.PI);
  const k = Math.floor((turn - Math.floor(turn)) * BACKDROP_SECTORS);
  return Math.min(BACKDROP_SECTORS - 1, k);
}

/** Triangles of each kind of thing. The page's geometry has exactly these counts (tested). */
export function nearTriangles(k: number, roof: number): number {
  const top = roof === ROOF_FLAT ? k - 2 : roof === ROOF_PYRAMID ? k : 6;
  return 2 * k + top;
}
export const farTriangles = (gabled: boolean) => (gabled ? 14 : 10);
/** A four-sided trunk (8) under a crown of 4 (conifer) or 36 (leafy). */
export const treeTriangles = (conifer: boolean) => (conifer ? 12 : 44);
export const ROAD_TRIANGLES = 2;
export const LAND_CELL_TRIANGLES = 2;

/** Which sides of each wood block (list `[gx, gy, h, ...]`) have no block beside them: bits 1 north, 2 east, 4 south, 8 west. */
export function woodSides(wood: readonly number[]): number[] {
  const at = new Set<string>();
  for (let i = 0; i < wood.length; i += 3) at.add(`${wood[i]},${wood[i + 1]}`);
  const out: number[] = [];
  for (let i = 0; i < wood.length; i += 3) {
    const gx = wood[i]!;
    const gy = wood[i + 1]!;
    out.push(
      (at.has(`${gx},${gy + 1}`) ? 0 : 1) |
        (at.has(`${gx + 1},${gy}`) ? 0 : 2) |
        (at.has(`${gx},${gy - 1}`) ? 0 : 4) |
        (at.has(`${gx - 1},${gy}`) ? 0 : 8),
    );
  }
  return out;
}

const bits = (n: number) => (n & 1) + ((n >> 1) & 1) + ((n >> 2) & 1) + ((n >> 3) & 1);

/** The triangles one wedge draws: the same count the page's merged mesh has. */
export function sectorTriangles(file: Pick<Backdrop, "land" | "sectors">, s: number): number {
  const w = file.sectors[s]!;
  let n = (file.land.cells[s]!.length / 2) * LAND_CELL_TRIANGLES;
  for (let i = 0; i < w.near.length; ) {
    const k = w.near[i + 6]!;
    n += nearTriangles(k, w.near[i + 5]!);
    i += 7 + 2 * k;
  }
  for (let i = 0; i < w.far.length; i += 9) n += farTriangles(w.far[i + 8] === 1);
  for (let i = 0; i < w.trees.length; i += 5) n += treeTriangles(w.trees[i + 4] === 1);
  n += (w.roads.length / 5) * ROAD_TRIANGLES;
  for (const sides of woodSides(w.wood)) n += 2 + 2 * bits(sides);
  return n;
}

/** The wedges one view can see, nearest the view's middle first, at most BACKDROP_MAX_DRAWN. */
export function visibleSectors(
  file: Pick<Backdrop, "at" | "land" | "sectors">,
  camera: { e: number; n: number },
  yaw_deg: number,
  hfov_deg: number,
): number[] {
  const out: { s: number; off: number }[] = [];
  // The view is a wedge from the camera. A wedge is drawn when something it really holds lies in the view,
  // and ranks by the angle of its best such thing from the view's middle.
  const half = Math.min(89.9, hfov_deg / 2 + 2);
  const tan = Math.tan((half * Math.PI) / 180);
  const yaw = (yaw_deg * Math.PI) / 180;
  const sin = Math.sin(yaw);
  const cos = Math.cos(yaw);
  const x = (camera.e - file.at[0]) * 10;
  const y = (camera.n - file.at[1]) * 10;
  for (let s = 0; s < BACKDROP_SECTORS; s++) {
    const pts = pointsOf(file, s);
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < pts.length; i += 2) {
      const f = (pts[i]! - x) * sin + (pts[i + 1]! - y) * cos;
      if (f <= 0) continue;
      const r = Math.abs((pts[i]! - x) * cos - (pts[i + 1]! - y) * sin);
      if (r > f * tan + SLACK_DM) continue;
      best = Math.min(best, Math.atan2(r, f));
    }
    if (best < Number.POSITIVE_INFINITY) out.push({ s, off: best });
  }
  return out
    .sort((a, b) => a.off - b.off || a.s - b.s)
    .slice(0, BACKDROP_MAX_DRAWN)
    .map((o) => o.s);
}

/** Things have size: a point this far (decimetres) outside the view still counts as in it. */
const SLACK_DM = 400;
/** What a wedge holds is thinned to one point per square this wide (decimetres): the mean of what falls in it. */
const BUCKET_DM = 500;

/** Where a wedge's things really are, as `[x, y, ...]` decimetres from `at`, thinned to one point a bucket. */
const points = new WeakMap<object, Float64Array[]>();
function pointsOf(file: Pick<Backdrop, "land" | "sectors">, s: number): Float64Array {
  let list = points.get(file.sectors);
  if (!list) points.set(file.sectors, (list = []));
  if (list[s]) return list[s]!;
  const w = file.sectors[s]!;
  const sums = new Map<string, [number, number, number]>();
  const add = (px: number, py: number) => {
    const key = `${Math.floor(px / BUCKET_DM)},${Math.floor(py / BUCKET_DM)}`;
    const a = sums.get(key);
    if (a) {
      a[0] += px;
      a[1] += py;
      a[2]++;
    } else sums.set(key, [px, py, 1]);
  };
  for (let i = 0; i < w.near.length; ) {
    add(w.near[i + 1]!, w.near[i + 2]!);
    i += 7 + 2 * w.near[i + 6]!;
  }
  for (let i = 0; i < w.far.length; i += 9) add(w.far[i + 1]!, w.far[i + 2]!);
  for (let i = 0; i < w.trees.length; i += 5) add(w.trees[i]!, w.trees[i + 1]!);
  for (let i = 0; i < w.roads.length; i += 5) {
    const [x1, y1, x2, y2] = [w.roads[i]!, w.roads[i + 1]!, w.roads[i + 2]!, w.roads[i + 3]!];
    const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / BUCKET_DM));
    for (let k = 0; k <= steps; k++) add(x1 + ((x2 - x1) * k) / steps, y1 + ((y2 - y1) * k) / steps);
  }
  const wood = BACKDROP_WOOD_CELL_M * 10;
  for (let i = 0; i < w.wood.length; i += 3) add(w.wood[i]! * wood, w.wood[i + 1]! * wood);
  const cell = file.land.cell_m * 10;
  const cells = file.land.cells[s]!;
  for (let i = 0; i < cells.length; i += 2)
    add(file.land.x0 + (cells[i]! + 0.5) * cell, file.land.y0 + (cells[i + 1]! + 0.5) * cell);
  const out = new Float64Array(sums.size * 2);
  let k = 0;
  for (const [px, py, n] of sums.values()) {
    out[k++] = px / n;
    out[k++] = py / n;
  }
  list[s] = out;
  return out;
}
