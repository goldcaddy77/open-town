// Draws a House as plain boxes, with no renderer and no browser, so a box with no database can prove
// it. Frames follow docs/house.md: on each side `u` runs left to right as seen from outside, `v` up from
// the first floor. Local metres: right-handed like the engine: x along the front (right as seen from the
// street), y up, the front wall at z = 0 facing +z, so the body fills z from -depth to 0.
import type { House, Part, Side } from "@opentown/contracts";
import { roofTop } from "../house/parts/porch";
import { stairLayout } from "../house/parts/steps";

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
    case "bay":
    case "overhang":
    case "cross_gable":
      return d.depth_m ?? 1;
    case "dormer":
      return d.depth_m ?? 1.2;
    case "chimney":
      return 0.6;
    default:
      return 0.06;
  }
}

/** The floor slab of a porch or deck, metres thick, below its `v`. */
const FLOOR = 0.15;
const POST = 0.14;
const ROOF = 0.1;
const OVERHANG = 0.15;
const SIDE_OVERHANG = 0.1;
const RAIL = 0.05;
const WALL = 0.04;

function stepsLayout(p: Extract<Part, { kind: "steps" }>) {
  return stairLayout(p.w, p.rise_m, p.run, p.landing_m ?? 0, 0);
}

/** The lowest metre a part reaches, relative to the first floor: stairs down to the ground, floors under `v`. */
export function partLow(part: Part): number {
  if (!("v" in part) || typeof part.v !== "number") return 0;
  if (part.kind === "steps") return part.v - part.rise_m;
  if (part.kind === "porch" || part.kind === "deck") return part.v - FLOOR;
  return part.v;
}

/** A stair out from the wall: solid pieces from the ground up to each tread, as the layout says (turns included). */
function stepsTriangles(o: Vec3, t: Vec3, p: Extract<Part, { kind: "steps" }>, n: Vec3): Vec3[] {
  const layout = stepsLayout(p);
  const centre = add(o, t, p.w / 2);
  const out: Vec3[] = [];
  for (const piece of layout.all) {
    const base = add(add(add(centre, t, piece.x[0]), n, piece.z[0]), [0, 1, 0], -p.rise_m);
    out.push(...box(base, t, piece.x[1] - piece.x[0], p.rise_m + piece.top, n, piece.z[1] - piece.z[0]));
  }
  return out;
}

/** Posts of width `POST` evenly along a width `w` from `o`, the last one's outer face at depth `d`. */
function postsAlong(o: Vec3, t: Vec3, n: Vec3, w: number, d: number, count: number, y0: number, y1: number) {
  const out: Vec3[] = [];
  if (y1 - y0 < 0.01) return out;
  for (let i = 0; i < count; i++) {
    const x = count === 1 ? (w - POST) / 2 : ((w - POST) * i) / (count - 1);
    out.push(...box(add(add(add(o, t, x), n, d - POST), [0, 1, 0], y0 - o[1]), t, POST, y1 - y0, n, POST));
  }
  return out;
}

/** A top rail along the outer edge and both sides, `top` metres above `y`. */
function railsAround(o: Vec3, t: Vec3, n: Vec3, w: number, d: number, top: number): Vec3[] {
  const at = (p: Vec3) => add(p, [0, 1, 0], top - RAIL);
  return [
    ...box(at(add(o, n, d - RAIL)), t, w, RAIL, n, RAIL),
    ...box(at(o), t, RAIL, RAIL, n, d),
    ...box(at(add(o, t, w - RAIL)), t, RAIL, RAIL, n, d),
  ];
}

/** Skirt panels round the underside of a raised floor, from the ground (`lo`) up to the floor. */
function skirtAround(o: Vec3, t: Vec3, n: Vec3, w: number, d: number, lo: number, hi: number): Vec3[] {
  const h = hi - lo;
  if (h < 0.05) return [];
  const g = (p: Vec3): Vec3 => [p[0], lo, p[2]];
  return [
    ...box(g(add(o, n, d - WALL)), t, w, h, n, WALL),
    ...box(g(o), t, WALL, h, n, d - WALL),
    ...box(g(add(o, t, w - WALL)), t, WALL, h, n, d - WALL),
  ];
}

/** A deck: a floor slab whose top is at `v`, posts under it down to the ground, and a railing or skirt when set. */
function deckTriangles(
  o: Vec3,
  t: Vec3,
  n: Vec3,
  p: Extract<Part, { kind: "deck" }>,
  ground: number,
): Vec3[] {
  const floorLow = o[1] - FLOOR;
  const out = box(add(o, [0, 1, 0], -FLOOR), t, p.w, FLOOR, n, p.depth_m);
  out.push(...postsAlong(o, t, n, p.w, p.depth_m, p.posts, Math.min(ground, floorLow), floorLow));
  if (p.skirt) out.push(...skirtAround(o, t, n, p.w, p.depth_m, Math.min(ground, floorLow), floorLow));
  if (p.railing) out.push(...railsAround(o, t, n, p.w, p.depth_m, p.h));
  return out;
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

/** A hexahedron from eight local corners (bit 0 along `t`, bit 1 up, bit 2 out along `n`) about `o`. */
function hexa(o: Vec3, t: Vec3, n: Vec3, c: Vec3[]): Vec3[] {
  const p = (i: number, j: number, k: number): Vec3 => {
    const [x, y, z] = c[i + 2 * j + 4 * k]!;
    return add(add(add(o, t, x), [0, 1, 0], y), n, z);
  };
  const q = (a: Vec3, b: Vec3, cc: Vec3, dd: Vec3) => [a, cc, b, a, dd, cc];
  return [
    ...q(p(0, 0, 0), p(1, 0, 0), p(1, 1, 0), p(0, 1, 0)),
    ...q(p(0, 0, 1), p(0, 1, 1), p(1, 1, 1), p(1, 0, 1)),
    ...q(p(0, 0, 0), p(0, 1, 0), p(0, 1, 1), p(0, 0, 1)),
    ...q(p(1, 0, 0), p(1, 0, 1), p(1, 1, 1), p(1, 1, 0)),
    ...q(p(0, 0, 0), p(0, 0, 1), p(1, 0, 1), p(1, 0, 0)),
    ...q(p(0, 1, 0), p(1, 1, 0), p(1, 1, 1), p(0, 1, 1)),
  ];
}

/**
 * A porch: a floor whose top is at `v`, evenly spaced posts, a roof meeting the wall at `v + h` (shed, flat or
 * gable), and a railing, skirt or glazed enclosure when set. `posts: 0` draws none.
 */
function porchTriangles(
  o: Vec3,
  t: Vec3,
  n: Vec3,
  p: Extract<Part, { kind: "porch" }>,
  ground: number,
): Vec3[] {
  const { w, h, depth_m: d } = p;
  const form = p.roof_form ?? "shed";
  const hw = w / 2;
  const floorLow = o[1] - FLOOR;
  const top = o[1] + h;
  // Roof surface height at x measured from the porch's left end, outward distance z.
  const roofAt = (x: number, z: number) => roofTop(form, top, x - hw, z, hw, h) - o[1];
  const out = box(add(o, [0, 1, 0], -FLOOR), t, w, FLOOR, n, d);
  if (p.skirt) out.push(...skirtAround(o, t, n, w, d, Math.min(ground, floorLow), floorLow));
  const zs = [0, d + OVERHANG] as const;
  const piece = (x0: number, x1: number): Vec3[] => {
    const c: Vec3[] = [];
    for (let i = 0; i < 8; i++) {
      const x = i & 1 ? x1 : x0;
      const z = zs[(i >> 2) & 1]!;
      const y = roofAt(x, z);
      c.push([x, i & 2 ? y : y - ROOF, z]);
    }
    return hexa(o, t, n, c);
  };
  out.push(
    ...(form === "gable"
      ? [...piece(-SIDE_OVERHANG, hw), ...piece(hw, w + SIDE_OVERHANG)]
      : piece(-SIDE_OVERHANG, w + SIDE_OVERHANG)),
  );
  if (p.enclosed) {
    // Walls on the outer edge and both sides, up to the lowest underside of the roof.
    const hi = Math.min(roofAt(0, d), roofAt(w, d), roofAt(hw, d), roofAt(0, 0)) - ROOF;
    out.push(
      ...box(add(o, n, d - WALL), t, w, hi, n, WALL),
      ...box(o, t, WALL, hi, n, d - WALL),
      ...box(add(o, t, w - WALL), t, WALL, hi, n, d - WALL),
    );
  } else {
    for (let i = 0; i < p.posts; i++) {
      const x = p.posts === 1 ? (w - POST) / 2 : ((w - POST) * i) / (p.posts - 1);
      const under = roofAt(x + POST / 2, d - POST / 2) - ROOF;
      out.push(...box(add(add(o, t, x), n, d - POST), t, POST, Math.max(0.1, under), n, POST));
    }
    if (p.railing) out.push(...railsAround(o, t, n, w, d, 0.9));
  }
  return out;
}

/** Detail level: 0 every part, 1 flat opening cards and box porches, 2 solid body and roof. */
export type Level = 0 | 1 | 2;
/** Parts a level-1 house leaves out: nothing small enough to read at 60 to 150 m. */
export const SMALL = new Set<string>(["light", "fixture", "vent", "number_plate"]);
const CARDS = new Set(["window", "door", "garage_door"]);

/** Two triangles of the flat card spanned by `o + t*[0,w] + up*[0,h]`, facing `n`. */
function card(o: Vec3, t: Vec3, w: number, h: number): Vec3[] {
  const a = add(o, t, w);
  const c = add(a, [0, 1, 0], h);
  const d = add(o, [0, 1, 0], h);
  return [o, a, c, o, c, d];
}

/** The triangles of a house grouped by the part kind that made them (`wall` is the body), in drawing order. */
export function houseGroups(
  house: House,
  b: HouseBox,
  placed: Placed = { at: [0, 0], yaw_deg: 0 },
  level: Level = 0,
): { kind: string; tris: Vec3[] }[] {
  // The body reaches down to the lowest part, so a garage door below the first floor has a wall behind it.
  const low = Math.min(0, ...house.parts.map(({ part }) => partLow(part)));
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
    if (level === 2 || (level === 1 && SMALL.has(part.kind))) continue;
    const f = frameOf(part.side, b);
    const o = add(add(f.o, f.t, part.u), [0, 1, 0], part.v);
    const d = standOut(part);
    if (level === 1 && CARDS.has(part.kind)) {
      raw.push({ kind: part.kind, tris: card(add(o, f.n, d), f.t, part.w, part.h) });
      continue;
    }
    if (level === 1 && (part.kind === "porch" || part.kind === "deck")) {
      // A box porch: floor and roof (or slab) with no posts, rails, skirt or glazing.
      const plain = { ...part, posts: 0, railing: false, skirt: false, enclosed: false } as typeof part;
      raw.push({
        kind: part.kind,
        tris:
          plain.kind === "porch"
            ? porchTriangles(o, f.t, f.n, plain, low)
            : plain.kind === "deck"
              ? deckTriangles(o, f.t, f.n, plain, low)
              : [],
      });
      continue;
    }
    raw.push({
      kind: part.kind,
      tris:
        part.kind === "porch"
          ? porchTriangles(o, f.t, f.n, part, low)
          : part.kind === "steps"
            ? stepsTriangles(o, f.t, part, f.n)
            : part.kind === "deck"
              ? deckTriangles(o, f.t, f.n, part, low)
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
export function houseTriangles(house: House, b: HouseBox, placed?: Placed, level: Level = 0): Vec3[] {
  return houseGroups(house, b, placed, level).flatMap((g) => g.tris);
}
