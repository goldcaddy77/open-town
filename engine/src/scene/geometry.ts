// Draws a House as plain boxes, with no renderer and no browser, so a box with no database can prove
// it. Frames follow docs/house.md: on each side `u` runs left to right as seen from outside, `v` up from
// the first floor. Local metres: right-handed like the engine: x along the front (right as seen from the
// street), y up, the front wall at z = 0 facing +z, so the body fills z from -depth to 0.
import type { House, Part, Side } from "@opentown/contracts";

export interface HouseBox {
  width_m: number;
  depth_m: number;
  height_m: number;
}
export interface Placed {
  /** Where the house's front left corner sits, local metres (x, z). */
  at: [number, number];
  yaw_deg: number;
}
export type Vec3 = [number, number, number];

const SKIP = new Set(["side", "wall", "finish", "trim", "roof"]);
/** How far a part stands out from its wall, metres. */
function standOut(p: Part): number {
  const d = p as unknown as { depth_m?: number };
  switch (p.kind) {
    case "porch":
    case "deck":
    case "bay":
    case "overhang":
    case "cross_gable":
      return d.depth_m ?? 1;
    case "dormer":
      return d.depth_m ?? 1.2;
    case "steps":
      return 0.9;
    case "chimney":
      return 0.6;
    default:
      return 0.06;
  }
}

/** Corner of a wall point plus the unit tangent (along u) and outward normal of a side. `t x up = n` on all four. */
function frameOf(side: Side, b: HouseBox) {
  switch (side) {
    case "front":
      return { o: [0, 0, 0] as Vec3, t: [1, 0, 0] as Vec3, n: [0, 0, 1] as Vec3 };
    case "right":
      return { o: [b.width_m, 0, 0] as Vec3, t: [0, 0, -1] as Vec3, n: [1, 0, 0] as Vec3 };
    case "back":
      return { o: [b.width_m, 0, -b.depth_m] as Vec3, t: [-1, 0, 0] as Vec3, n: [0, 0, -1] as Vec3 };
    case "left":
      return { o: [0, 0, -b.depth_m] as Vec3, t: [0, 0, 1] as Vec3, n: [-1, 0, 0] as Vec3 };
  }
}

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

/** Twelve triangles of the box spanned by `o + t*[0,w] + up*[0,h] + n*[0,d]`. */
function box(o: Vec3, t: Vec3, w: number, h: number, n: Vec3, d: number): Vec3[] {
  const up: Vec3 = [0, 1, 0];
  const c = (i: number, j: number, k: number) => add(add(add(o, t, i * w), up, j * h), n, k * d);
  // Wound so every face looks outward when `t x up = n`.
  const q = (a: Vec3, b: Vec3, cc: Vec3, dd: Vec3) => [a, cc, b, a, dd, cc];
  return [
    ...q(c(0, 0, 0), c(1, 0, 0), c(1, 1, 0), c(0, 1, 0)),
    ...q(c(0, 0, 1), c(0, 1, 1), c(1, 1, 1), c(1, 0, 1)),
    ...q(c(0, 0, 0), c(0, 1, 0), c(0, 1, 1), c(0, 0, 1)),
    ...q(c(1, 0, 0), c(1, 0, 1), c(1, 1, 1), c(1, 1, 0)),
    ...q(c(0, 0, 0), c(0, 0, 1), c(1, 0, 1), c(1, 0, 0)),
    ...q(c(0, 1, 0), c(1, 1, 0), c(1, 1, 1), c(0, 1, 1)),
  ];
}

/** A roof over the body: a gable is a prism along the ridge, any other form a flat slab. */
function roofTriangles(p: Extract<Part, { kind: "roof" }>, b: HouseBox): Vec3[] {
  const y = b.height_m;
  const e = p.overhang_m;
  // z0 is the front edge, z1 the back edge.
  const [x0, x1, z0, z1] = [-e, b.width_m + e, e, -b.depth_m - e];
  if (p.form !== "gable") return box([x0, y, z1], [1, 0, 0], x1 - x0, 0.3, [0, 0, 1], z0 - z1);
  const rise = Math.min(b.width_m, b.depth_m) / 4;
  if (p.ridge === "along") {
    // The ridge runs front to back.
    const xm = b.width_m / 2;
    const A: Vec3 = [x0, y, z0],
      B: Vec3 = [x1, y, z0],
      C: Vec3 = [xm, y + rise, z0];
    const A2: Vec3 = [x0, y, z1],
      B2: Vec3 = [x1, y, z1],
      C2: Vec3 = [xm, y + rise, z1];
    return [A, B, C, A2, C2, B2, A, C, C2, A, C2, A2, B, B2, C2, B, C2, C, A, A2, B2, A, B2, B];
  }
  const zm = -b.depth_m / 2;
  const A: Vec3 = [x0, y, z0],
    B: Vec3 = [x0, y, z1],
    C: Vec3 = [x0, y + rise, zm];
  const A2: Vec3 = [x1, y, z0],
    B2: Vec3 = [x1, y, z1],
    C2: Vec3 = [x1, y + rise, zm];
  return [A, C, B, A2, B2, C2, A, A2, C2, A, C2, C, B, C, C2, B, C2, B2, A, B, B2, A, B2, A2];
}

/** Rounded to a millimetre; `|| 0` turns -0 into 0. */
const mm = (v: number) => Math.round(v * 1000) / 1000 || 0;

/** A porch drawn open: a deck, a roof slab and two posts, so what is behind it stays in view. */
function porchTriangles(o: Vec3, t: Vec3, w: number, h: number, n: Vec3, d: number): Vec3[] {
  const slab = Math.min(0.15, h / 3);
  const post = Math.min(0.12, w / 4, d / 2);
  return [
    ...box(o, t, w, slab, n, d),
    ...box(add(o, [0, 1, 0], h - slab), t, w, slab, n, d),
    ...box(add(add(o, [0, 1, 0], slab), n, d - post), t, post, h - 2 * slab, n, post),
    ...box(add(add(add(o, [0, 1, 0], slab), t, w - post), n, d - post), t, post, h - 2 * slab, n, post),
  ];
}

/** The triangles of a house grouped by the part kind that made them (`wall` is the body), in drawing order. */
export function houseGroups(
  house: House,
  b: HouseBox,
  placed: Placed = { at: [0, 0], yaw_deg: 0 },
): { kind: string; tris: Vec3[] }[] {
  // The body reaches down to the lowest part, so a garage door below the first floor has a wall behind it.
  const low = Math.min(
    0,
    ...house.parts.map(({ part }) => ("v" in part && typeof part.v === "number" ? part.v : 0)),
  );
  const raw: { kind: string; tris: Vec3[] }[] = [
    {
      kind: "wall",
      tris: box([0, low, -b.depth_m], [1, 0, 0], b.width_m, b.height_m - low, [0, 0, 1], b.depth_m),
    },
  ];
  for (const { part } of house.parts) {
    if (part.kind === "roof") {
      raw.push({ kind: "roof", tris: roofTriangles(part, b) });
      continue;
    }
    if (SKIP.has(part.kind) || !("u" in part)) continue;
    const f = frameOf(part.side, b);
    const o = add(add(f.o, f.t, part.u), [0, 1, 0], part.v);
    const d = standOut(part);
    raw.push({
      kind: part.kind,
      tris:
        part.kind === "porch"
          ? porchTriangles(o, f.t, part.w, part.h, f.n, d)
          : box(o, f.t, part.w, part.h, f.n, d),
    });
  }
  const a = (placed.yaw_deg * Math.PI) / 180;
  const [s, c] = [Math.sin(a), Math.cos(a)];
  return raw.map(({ kind, tris }) => ({
    kind,
    tris: tris.map(
      ([x, y, z]): Vec3 => [mm(placed.at[0] + x * c + z * s), mm(y), mm(placed.at[1] - x * s + z * c)],
    ),
  }));
}

/** Every triangle of a house, three corners each, placed in the scene and rounded to a millimetre. */
export function houseTriangles(house: House, b: HouseBox, placed?: Placed): Vec3[] {
  return houseGroups(house, b, placed).flatMap((g) => g.tris);
}
