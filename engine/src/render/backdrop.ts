// The town past the area's edge: one small file, drawn as a few merged meshes that cast no shadow and
// cannot be tapped. It loads after the street is ready and a failed load changes nothing. See docs/backdrop.md.
import {
  BACKDROP_SECTORS,
  BACKDROP_WOOD_CELL_M,
  Backdrop,
  type BlobRef,
  ROOF_FLAT,
  ROOF_GABLE,
  ROOF_PYRAMID,
  visibleSectors,
  woodSides,
} from "@opentown/contracts";
import * as THREE from "three";
import { triangulate } from "../driveway";
import { bakeCrownSheet, type CrownKind, crownCell, crownTexture } from "../recipes/crown-sheet";
import { withCrownLight } from "./shared";

/** The viewing-angle row of the crown sheet the background's trees are drawn at: a low one, which every device carries. */
export const BACKDROP_CROWN_ROW = 1;

type V3 = [number, number, number];
/** East, north, up: metres. */
type P3 = V3;

/** The land is drawn this far under what stands on it, so it never cuts through the area's own ground. */
export const LAND_DROP_M = 0.5;
/** How far past the area's edge the haze has taken all colour. */
const HAZE_FULL_M = 1500;

const WALLS = ["#d9cfc0", "#c9c2b5", "#cdb9a0", "#bfc6c9", "#d8d2c4", "#b9b1a3", "#cfc4c4", "#c4cbb8"];
const ROOFS = ["#7b6a63", "#6d6f74", "#8a6b5a", "#5f6670", "#7d7b72", "#74605a"];
// The same hues as the area's own far trees (`treeColor`) and a spread round them.
const LEAVES = ["#5e803c", "#5d723b", "#5c8f3d", "#4c6a34", "#739744"];
const CONIFERS = ["#2d583e", "#2a4b33", "#2f654b"];
const WOOD = "#587048";
const LAND = "#7c9a5a";
const ROAD = "#85827c";

export interface Soup {
  /** Triangles, nine numbers each, east-up-south (the scene's axes). */
  positions: number[];
  /** Three numbers a vertex, linear. */
  colors: number[];
  /** The trees: two crossed crown pictures each, in the same axes, with the picture's uv in the sheet (two numbers a vertex) and a tint. */
  crowns: { positions: number[]; uvs: number[]; colors: number[] };
}

type P2 = [number, number];

/** A far road's strip as a convex outline, metres east and north from the file's own origin. */
function roadOutline(r: readonly number[], i: number): P2[] {
  const [x1, y1, x2, y2] = [r[i]! / 10, r[i + 1]! / 10, r[i + 2]! / 10, r[i + 3]! / 10];
  const half = r[i + 4]! / 20;
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  const [nx, ny] = [(-(y2 - y1) / len) * half, ((x2 - x1) / len) * half];
  return [
    [x1 - nx, y1 - ny],
    [x2 - nx, y2 - ny],
    [x2 + nx, y2 + ny],
    [x1 + nx, y1 + ny],
  ];
}

/** The part of a convex polygon on one side of the line `a x + b y = c`: `in` keeps `a x + b y <= c`, `out` the rest. */
function clipSide(poly: readonly P2[], a: number, b: number, c: number, keep: "in" | "out"): P2[] {
  const sign = keep === "in" ? 1 : -1;
  const f = (p: P2) => sign * (a * p[0] + b * p[1] - c);
  const out: P2[] = [];
  for (let k = 0; k < poly.length; k++) {
    const [p, q] = [poly[k]!, poly[(k + 1) % poly.length]!];
    const [fp, fq] = [f(p), f(q)];
    if (fp <= 0) out.push(p);
    if (fp < 0 !== fq < 0 && fp !== 0 && fq !== 0) {
      const t = fp / (fp - fq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

const areaOf = (poly: readonly P2[]) => {
  let s = 0;
  for (let k = 0; k < poly.length; k++) {
    const [p, q] = [poly[k]!, poly[(k + 1) % poly.length]!];
    s += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(s) / 2;
};

/** Parts smaller than this are left out (square metres): a sliver the cut leaves at a corner. */
const SLIVER_M2 = 1e-4;

/**
 * A far road's strip cut at the square the area's own ground covers (`half` metres each way from the file's origin): the
 * part inside, and the parts outside as convex outlines. The inside is part of the ground, as paving is; the rest stays a strip.
 */
export function splitRoadAtSquare(
  strip: readonly P2[],
  half: number,
): { inside: P2[] | null; outside: P2[][] } {
  const outside: P2[][] = [];
  let rest: P2[] = [...strip];
  for (const [a, b] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    const out = clipSide(rest, a, b, half, "out");
    if (out.length >= 3 && areaOf(out) > SLIVER_M2) outside.push(out);
    rest = clipSide(rest, a, b, half, "in");
    if (rest.length < 3) return { inside: null, outside };
  }
  return { inside: areaOf(rest) > SLIVER_M2 ? rest : null, outside };
}

/** Two strips whose directions agree to within about a degree are one straight stretch. */
const COLLINEAR_COS = Math.cos((1 * Math.PI) / 180);
/** A chain of strips turns no more than this at a joint, or it is two roads, radians. */
const CHAIN_TURN_RAD = Math.PI / 4;

/**
 * The far roads' strips inside the square the area's own ground covers, as outlines in the area's local metres: what the
 * ground draws as road, so no grass lies over them. A run of strips that meet end to end (a road is cut into strips of 6 m
 * on hills) is one outline, so the ground is cut along a road once, not once for each strip. A strip that crosses the
 * square's edge gives its part inside, alone. Empty for a file with no such square.
 */
export function farRoadOutlines(file: Pick<Backdrop, "sectors" | "flat_half_m" | "at">): P2[][] {
  const half = file.flat_half_m;
  if (!(half > 0)) return [];
  const found: P2[][] = [];
  const whole: { a: P2; b: P2; width: number; from: string; to: string }[] = [];
  const dm = (x: number, y: number) => `${x},${y}`;
  const local = (p: P2): P2 => [file.at[0] + p[0], file.at[1] + p[1]];
  for (const wedge of file.sectors)
    for (let i = 0; i < wedge.roads.length; i += 5) {
      const r = wedge.roads;
      const strip = roadOutline(r, i);
      const { inside } = splitRoadAtSquare(strip, half);
      if (!inside) continue;
      if (strip.every((p) => Math.abs(p[0]) <= half && Math.abs(p[1]) <= half))
        whole.push({
          a: [r[i]! / 10, r[i + 1]! / 10],
          b: [r[i + 2]! / 10, r[i + 3]! / 10],
          width: r[i + 4]!,
          from: dm(r[i]!, r[i + 1]!),
          to: dm(r[i + 2]!, r[i + 3]!),
        });
      else found.push(inside.map(local));
    }
  const unit = (s: { a: P2; b: P2 }): P2 => {
    const len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) || 1;
    return [(s.b[0] - s.a[0]) / len, (s.b[1] - s.a[1]) / len];
  };
  const starts = new Map<string, number[]>();
  const ends = new Set<string>();
  whole.forEach((s, k) => {
    starts.set(s.from, [...(starts.get(s.from) ?? []), k]);
    ends.add(s.to);
  });
  const used = new Set<number>();
  // Runs begin where no strip ends, then wherever a strip is left (a ring of strips).
  const order = [...whole.keys()].sort(
    (x, y) => Number(ends.has(whole[x]!.from)) - Number(ends.has(whole[y]!.from)),
  );
  for (const first of order) {
    if (used.has(first)) continue;
    const run = [first];
    // Every vertex the run has touched: a strip that returns to one (a ring, or a lasso) would make a self-touching outline.
    const seen = new Set<string>([whole[first]!.from, whole[first]!.to]);
    used.add(first);
    for (;;) {
      const last = whole[run.at(-1)!]!;
      const [d0] = [unit(last)];
      const next = (starts.get(last.to) ?? []).find((k) => {
        // A strip that would end on any point the run has touched is left its own outline, so every outline is simple.
        if (used.has(k) || whole[k]!.width !== last.width || seen.has(whole[k]!.to)) return false;
        const d1 = unit(whole[k]!);
        return Math.acos(Math.max(-1, Math.min(1, d0[0] * d1[0] + d0[1] * d1[1]))) <= CHAIN_TURN_RAD;
      });
      if (next === undefined) break;
      used.add(next);
      seen.add(whole[next]!.to);
      run.push(next);
    }
    // A point where the road does not turn is no corner: strips cut along one straight stretch are one long strip.
    const all: P2[] = [whole[run[0]!]!.a, ...run.map((k) => whole[k]!.b)];
    const dirsAll = run.map((k) => unit(whole[k]!));
    const points: P2[] = [all[0]!];
    const dirs: P2[] = [];
    run.forEach((_, k) => {
      const d = dirsAll[k]!;
      const last = dirs.at(-1);
      if (last && last[0] * d[0] + last[1] * d[1] > COLLINEAR_COS) points[points.length - 1] = all[k + 1]!;
      else {
        dirs.push(d);
        points.push(all[k + 1]!);
      }
    });
    const reach = whole[first]!.width / 20;
    const sides: [P2[], P2[]] = [[], []];
    points.forEach((p, k) => {
      const [u, v] = [dirs[Math.max(0, k - 1)]!, dirs[Math.min(dirs.length - 1, k)]!];
      const m: P2 = [u[0] + v[0], u[1] + v[1]];
      const len = Math.hypot(m[0], m[1]) || 1;
      const n: P2 = [(-m[1] / len) * reach, (m[0] / len) * reach];
      sides[0].push([p[0] + n[0], p[1] + n[1]]);
      sides[1].push([p[0] - n[0], p[1] - n[1]]);
    });
    found.push([...sides[0], ...sides[1].reverse()].map(local));
  }
  return found;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Heights of the land under a position, metres above the area's ground: bilinear across the file's grid. */
export function landAt(file: Pick<Backdrop, "land">, xDm: number, yDm: number): number {
  const l = file.land;
  const cell = l.cell_m * 10;
  const fx = (xDm - l.x0) / cell;
  const fy = (yDm - l.y0) / cell;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  if (ix < 0 || iy < 0 || ix >= l.cols - 1 || iy >= l.rows - 1) return 0;
  const at = (c: number, r: number) => (l.h[r * l.cols + c] ?? 0) / 10;
  const tx = fx - ix;
  const ty = fy - iy;
  return (
    at(ix, iy) * (1 - tx) * (1 - ty) +
    at(ix + 1, iy) * tx * (1 - ty) +
    at(ix, iy + 1) * (1 - tx) * ty +
    at(ix + 1, iy + 1) * tx * ty
  );
}

/** The triangles of one wedge, in the scene's axes, coloured and hazed. Pure but for the colour parser. */
export function sectorSoup(
  file: Backdrop,
  s: number,
  haze: readonly [number, number, number],
  /** The area's own ground height at a local position (east, north metres), when the town has ground heights. */
  groundHeight?: (e: number, n: number) => number,
  lowPower = false,
): Soup {
  const out: Soup = { positions: [], colors: [], crowns: { positions: [], uvs: [], colors: [] } };
  const w = file.sectors[s]!;
  const [ae, an] = file.at;
  const lin = (hex: string) => new THREE.Color(hex).toArray() as [number, number, number];
  const tone = (hex: string, d: number, base = 0.12): [number, number, number] => {
    const c = lin(hex);
    // Softened by distance from the area's edge (trees start with none, to match the area's own), and all the way to haze at the file's far end.
    const k = Math.max(base + 0.5 * smooth(0, HAZE_FULL_M, d), smooth(900, HAZE_FULL_M, d));
    return [c[0] + (haze[0] - c[0]) * k, c[1] + (haze[1] - c[1]) * k, c[2] + (haze[2] - c[2]) * k];
  };
  const away = (x: number, y: number) => Math.max(0, Math.hypot(x / 10, y / 10) - file.radius_m);
  const tri = (a: P3, b: P3, c: P3, col: [number, number, number]) => {
    for (const p of [a, b, c]) {
      // East, north, up to the scene's east, up, south.
      out.positions.push(ae + p[0], p[2], -(an + p[1]));
      out.colors.push(col[0], col[1], col[2]);
    }
  };
  const quad = (a: P3, b: P3, c: P3, d: P3, col: [number, number, number]) => {
    tri(a, b, c, col);
    tri(a, c, d, col);
  };
  const ground = (xDm: number, yDm: number) => {
    const land = landAt(file, xDm, yDm);
    if (!groundHeight) return land;
    // Inside the square the area's ground covers: that ground. Past it: eased from its edge to the distant land.
    const half = file.flat_half_m;
    const x = xDm / 10;
    const y = yDm / 10;
    const out = Math.max(Math.abs(x), Math.abs(y));
    if (out <= half) return groundHeight(ae + x, an + y);
    const edge = groundHeight(
      ae + Math.max(-half, Math.min(half, x)),
      an + Math.max(-half, Math.min(half, y)),
    );
    const t = smooth(0, 400, out - half);
    return edge * (1 - t) + (file.ref_m + land) * t;
  };

  // Roofs and walls on a ring (counter-clockwise, metres relative to the file's own origin).
  const house = (
    ring: [number, number][],
    base: number,
    eave: number,
    top: number,
    roof: number,
    wall: [number, number, number],
    tile: [number, number, number],
  ) => {
    const k = ring.length;
    const at3 = (i: number, z: number): P3 => [ring[i % k]![0], ring[i % k]![1], z];
    for (let i = 0; i < k; i++) quad(at3(i, base), at3(i + 1, base), at3(i + 1, eave), at3(i, eave), wall);
    if (roof === ROOF_FLAT) {
      for (const [a, b, c] of triangulate(ring)) tri(at3(a, eave), at3(b, eave), at3(c, eave), tile);
    } else if (roof === ROOF_PYRAMID) {
      const mid: P3 = [ring.reduce((n, p) => n + p[0], 0) / k, ring.reduce((n, p) => n + p[1], 0) / k, top];
      for (let i = 0; i < k; i++) tri(at3(i, eave), at3(i + 1, eave), mid, tile);
    } else if (roof === ROOF_GABLE && k === 4) {
      // The ridge runs along the longer sides, between the middles of the shorter two.
      const len = (i: number) =>
        Math.hypot(ring[(i + 1) % 4]![0] - ring[i]![0], ring[(i + 1) % 4]![1] - ring[i]![1]);
      const r = len(0) >= len(1) ? 0 : 1;
      const v = (i: number) => ring[(r + i) % 4]!;
      const mid = (a: [number, number], b: [number, number], z: number): P3 => [
        (a[0] + b[0]) / 2,
        (a[1] + b[1]) / 2,
        z,
      ];
      const p = mid(v(3), v(0), top);
      const q = mid(v(1), v(2), top);
      const e = (i: number): P3 => [v(i)[0], v(i)[1], eave];
      quad(e(0), e(1), q, p, tile);
      quad(e(2), e(3), p, q, tile);
      tri(e(1), e(2), q, wall);
      tri(e(3), e(0), p, wall);
    }
  };

  // Land: the cells this wedge owns, under what stands on them.
  const lc = file.land;
  const cell = lc.cell_m;
  const cellDm = cell * 10;
  const corner = (c: number, r: number): P3 => {
    const x = lc.x0 + c * cellDm;
    const y = lc.y0 + r * cellDm;
    const h = groundHeight ? ground(x, y) : (lc.h[r * lc.cols + c] ?? 0) / 10;
    return [x / 10, y / 10, h - LAND_DROP_M];
  };
  const cells = lc.cells[s]!;
  for (let i = 0; i < cells.length; i += 2) {
    const c = cells[i]!;
    const r = cells[i + 1]!;
    const mid = away(lc.x0 + (c + 0.5) * cellDm, lc.y0 + (r + 0.5) * cellDm);
    // A little light and dark from the cell's own place, so the land is not one sheet.
    const shade = ((c * 7 + r * 13) % 5) / 5;
    const col = tone(LAND, mid);
    const k = 0.94 + 0.12 * shade;
    quad(corner(c, r), corner(c + 1, r), corner(c + 1, r + 1), corner(c, r + 1), [
      col[0] * k,
      col[1] * k,
      col[2] * k,
    ]);
  }

  for (let i = 0; i < w.near.length; ) {
    const k = w.near[i + 6]!;
    const cx = w.near[i + 1]!;
    const cy = w.near[i + 2]!;
    const g = ground(cx, cy);
    const d = away(cx, cy);
    const ring: [number, number][] = [];
    for (let j = 0; j < k; j++)
      ring.push([(cx + w.near[i + 7 + 2 * j]!) / 10, (cy + w.near[i + 8 + 2 * j]!) / 10]);
    const tint = w.near[i]!;
    house(
      ring,
      g - 0.8,
      g + w.near[i + 3]! / 10,
      g + w.near[i + 4]! / 10,
      w.near[i + 5]!,
      tone(WALLS[tint % WALLS.length]!, d),
      tone(ROOFS[(tint >> 3) % ROOFS.length]!, d),
    );
    i += 7 + 2 * k;
  }

  for (let i = 0; i < w.far.length; i += 9) {
    const cx = w.far[i + 1]!;
    const cy = w.far[i + 2]!;
    const g = ground(cx, cy);
    const a = (w.far[i + 5]! * Math.PI) / 180;
    const [ux, uy] = [Math.cos(a), Math.sin(a)];
    const hu = w.far[i + 3]! / 10;
    const hv = w.far[i + 4]! / 10;
    const c: [number, number] = [cx / 10, cy / 10];
    const at2 = (su: number, sv: number): [number, number] => [
      c[0] + su * hu * ux - sv * hv * uy,
      c[1] + su * hu * uy + sv * hv * ux,
    ];
    const tint = w.far[i]!;
    const d = away(cx, cy);
    house(
      [at2(-1, -1), at2(1, -1), at2(1, 1), at2(-1, 1)],
      g - 0.8,
      g + w.far[i + 6]! / 10,
      g + w.far[i + 7]! / 10,
      w.far[i + 8] === 1 ? ROOF_GABLE : ROOF_FLAT,
      tone(WALLS[tint % WALLS.length]!, d),
      tone(ROOFS[(tint >> 3) % ROOFS.length]!, d),
    );
  }

  for (let i = 0; i < w.trees.length; i += 5) {
    const x = w.trees[i]! / 10;
    const y = w.trees[i + 1]! / 10;
    const h = w.trees[i + 2]! / 10;
    const r = w.trees[i + 3]! / 10;
    const g = ground(w.trees[i]!, w.trees[i + 1]!);
    const conifer = w.trees[i + 4] === 1;
    // A tint from the tree's place in the wedge and its size, never from its position: the area's centre is rounded
    // from the database's geometry, so a machine that rounds it a decimetre differently must not recolour every tree.
    const pick = ((i / 5) * 7 + (w.trees[i + 2]! + w.trees[i + 3]! * 3)) % 5;
    const col = tone(
      conifer ? CONIFERS[pick % CONIFERS.length]! : LEAVES[pick]!,
      away(w.trees[i]!, w.trees[i + 1]!),
      0,
    );
    // Two crossed pictures of a leafy crown, trunk included, from the ground under the land up to the top: a trunk
    // runs from under the land, so nothing hangs in the air.
    const kind: CrownKind = conifer ? "conifer" : r * 2 < h * 0.3 ? "tall" : "broad";
    const [u0, v0, u1, v1] = crownCell(kind, BACKDROP_CROWN_ROW, lowPower);
    const low = g - LAND_DROP_M - 0.5;
    for (const [ax, ay] of [
      [1, 0],
      [0, 1],
    ] as const)
      for (const [s, z, u, v] of [
        [-1, low, u0, v0],
        [1, low, u1, v0],
        [1, g + h, u1, v1],
        [-1, low, u0, v0],
        [1, g + h, u1, v1],
        [-1, g + h, u0, v1],
      ] as const) {
        out.crowns.positions.push(ae + x + s * r * ax, z, -(an + y + s * r * ay));
        out.crowns.uvs.push(u, v);
        out.crowns.colors.push(col[0], col[1], col[2]);
      }
  }

  const sides = woodSides(w.wood);
  const half = (BACKDROP_WOOD_CELL_M * 10) / 20;
  for (let i = 0, n = 0; i < w.wood.length; i += 3, n++) {
    const cx = w.wood[i]! * BACKDROP_WOOD_CELL_M;
    const cy = w.wood[i + 1]! * BACKDROP_WOOD_CELL_M;
    const g = ground(cx * 10, cy * 10);
    const z = g + w.wood[i + 2]! / 10;
    const base = g - LAND_DROP_M - 0.5;
    const col = tone(WOOD, away(cx * 10, cy * 10));
    const dark: [number, number, number] = [col[0] * 0.86, col[1] * 0.86, col[2] * 0.86];
    const c = (sx: number, sy: number, h: number): P3 => [cx + sx * half, cy + sy * half, h];
    // An uneven top: each corner is raised or lowered by a hash of its own place, so blocks that meet share the
    // same fraction (their heights differ) and the canopy has no flat lid. Up to a fifth of the block's height either way.
    const lift = (sx: number, sy: number) => {
      const gx = w.wood[i]! + sx / 2;
      const gy = w.wood[i + 1]! + sy / 2;
      const hsh =
        Math.imul((Math.round(gx * 2) * 73856093) ^ (Math.round(gy * 2) * 19349663), 2654435761) >>> 0;
      return z + ((hsh & 1023) / 1023 - 0.5) * 0.4 * (z - g);
    };
    const top = (sx: number, sy: number) => c(sx, sy, lift(sx, sy));
    const [a, b, d, e] = [top(-1, -1), top(1, -1), top(1, 1), top(-1, 1)];
    quad(a, b, d, e, col);
    const m = sides[n]!;
    const low = (p: P3): P3 => [p[0], p[1], base];
    if (m & 1) quad(low(d), low(e), e, d, dark);
    if (m & 2) quad(low(b), low(d), d, b, dark);
    if (m & 4) quad(low(a), low(b), b, a, dark);
    if (m & 8) quad(low(e), low(a), a, e, dark);
  }

  for (let i = 0; i < w.roads.length; i += 5) {
    // Just under the area's own street (0.010 m at the lowest): each corner stands on the ground at its own place.
    const col = tone(ROAD, away(w.roads[i]!, w.roads[i + 1]!));
    const c = (p: P2): P3 => [p[0], p[1], ground(p[0] * 10, p[1] * 10) + 0.005];
    // Where the area's real ground lies (the square it covers) a road is part of that ground (`farRoadOutlines`): only
    // what is past the square stays a strip. With no ground heights the flat sheet is true and the whole strip is drawn.
    const strip = roadOutline(w.roads, i);
    const parts =
      groundHeight && file.flat_half_m > 0 ? splitRoadAtSquare(strip, file.flat_half_m).outside : [strip];
    for (const part of parts)
      for (let k = 1; k + 1 < part.length; k++) tri(c(part[0]!), c(part[k]!), c(part[k + 1]!), col);
  }
  return out;
}

/** The merged meshes of one file: a group the page adds to the scene. Cast no shadow, cannot be tapped. */
export function backdropGroup(
  file: Backdrop,
  camera: THREE.PerspectiveCamera,
  haze: THREE.Color,
  groundHeight?: (e: number, n: number) => number,
  lowPower = false,
): THREE.Group & { sectors: (THREE.Mesh | null)[]; crowns: (THREE.Mesh | null)[] } {
  const group = new THREE.Group() as THREE.Group & {
    sectors: (THREE.Mesh | null)[];
    crowns: (THREE.Mesh | null)[];
  };
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  // The trees' pictures: the leaf colour is the vertex colour, times the sheet's shade (the gain brings its mean to the near leaves').
  const gain = bakeCrownSheet(lowPower).gain;
  const crownMaterial = withCrownLight(
    new THREE.MeshLambertMaterial({
      vertexColors: true,
      color: new THREE.Color(gain, gain, gain),
      map: crownTexture(lowPower),
      alphaTest: 0.5,
      side: THREE.DoubleSide,
    }),
  );
  group.sectors = [];
  group.crowns = [];
  for (let s = 0; s < BACKDROP_SECTORS; s++) {
    const soup = sectorSoup(file, s, [haze.r, haze.g, haze.b], groundHeight, lowPower);
    if (soup.crowns.positions.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(soup.crowns.positions, 3));
      g.setAttribute("uv", new THREE.Float32BufferAttribute(soup.crowns.uvs, 2));
      g.setAttribute("color", new THREE.Float32BufferAttribute(soup.crowns.colors, 3));
      // Lit from above like a leafy mass, whichever way a picture faces.
      g.setAttribute(
        "normal",
        new THREE.Float32BufferAttribute(
          soup.crowns.positions.map((_, k) => (k % 3 === 1 ? 1 : 0)),
          3,
        ),
      );
      const mesh = new THREE.Mesh(g, crownMaterial);
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.matrixAutoUpdate = false;
      mesh.raycast = () => {};
      mesh.visible = false;
      group.add(mesh);
      group.crowns.push(mesh);
    } else group.crowns.push(null);
    if (!soup.positions.length) {
      group.sectors.push(null);
      continue;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(soup.positions, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(soup.colors, 3));
    g.computeVertexNormals();
    // The wedge is judged by `visibleSectors`, not by a bounding sphere that would take in most of the file.
    const mesh = new THREE.Mesh(g, material);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.raycast = () => {};
    mesh.visible = false;
    group.add(mesh);
    group.sectors.push(mesh);
  }
  const update = group.updateMatrixWorld.bind(group);
  group.updateMatrixWorld = (force?: boolean) => {
    const hfov =
      (2 * Math.atan(Math.tan((camera.fov * Math.PI) / 360) * (camera.aspect || 1)) * 180) / Math.PI;
    const show = new Set(
      visibleSectors(
        file,
        { e: camera.position.x, n: -camera.position.z },
        (-camera.rotation.y * 180) / Math.PI,
        hfov,
      ),
    );
    group.sectors.forEach((m, s) => {
      if (m) m.visible = show.has(s);
      const c = group.crowns[s];
      if (c) c.visible = show.has(s);
    });
    update(force);
  };
  group.raycast = () => {};
  return group;
}

export interface BackdropHost {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** The data root, as the loader takes it. */
  dataBase: string;
  /** The area's background file, when the release has one. */
  ref: BlobRef | undefined;
  /** Resolves when the street is ready: the file is not asked for before. */
  ready: Promise<unknown>;
  fetcher?: typeof fetch;
  /** The area's own ground height at a local position, when the town has ground heights. */
  groundHeight?: (e: number, n: number) => number;
  /** A phone: the crown sheet carries only its two low viewing angles. */
  lowPower?: boolean;
  /** Called with the file once it is read and before it is drawn: the area adds the far roads that lie on its ground. */
  onFile?: (file: Backdrop) => void;
  /** Called once the background is in the scene, so a frame is drawn. */
  onLoaded?: () => void;
  /** True once the viewer is gone: a file that arrives after that is dropped. */
  disposed?: () => boolean;
}

/**
 * Loads the area's background after the street is ready and adds it to the scene. Never throws: with no file,
 * a missing file or a file the page cannot read, the scene is left exactly as it was and this resolves null.
 */
export async function attachBackdrop(host: BackdropHost): Promise<THREE.Group | null> {
  if (!host.ref) return null;
  try {
    await host.ready;
    if (host.disposed?.()) return null;
    const base = host.dataBase.endsWith("/") ? host.dataBase : `${host.dataBase}/`;
    const res = await (host.fetcher ?? fetch)(new URL(host.ref.url, base).href);
    if (!res.ok) throw new Error(`${res.status} loading the background`);
    const file = Backdrop.parse(JSON.parse(await res.text()));
    if (host.disposed?.()) return null;
    host.onFile?.(file);
    const fog = host.scene.fog as THREE.Fog | null;
    const group = backdropGroup(
      file,
      host.camera,
      fog ? fog.color : new THREE.Color("#cfe0ea"),
      host.groundHeight,
      host.lowPower ?? false,
    );
    host.scene.add(group);
    host.onLoaded?.();
    return group;
  } catch (e) {
    console.warn("the town past the area could not be drawn", e);
    return null;
  }
}
