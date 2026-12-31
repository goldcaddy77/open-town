// The leaves of a house's yard, drawn as closed soft surfaces: a tree's crown is a heap of leaf balls and a
// shrub is a low round mound with an uneven edge. Pure and seeded by the plant's id: the same plant is the same
// bytes. Metres, y up.
import type { V3 } from "./mesh";

export interface Facet {
  /** Three corners. */
  tri: [V3, V3, V3];
  /** Which way the facet faces: out from the plant's middle. */
  out: V3;
}

/** Splits of the icosahedron a leaf clump is made of: 80 triangles, no edge longer than 0.62 of its radius. */
const SPLITS = 1;
/** A crown's half width over the tree's height (the plan's tree is 0.56 of its height across). */
const CROWN_RADIUS = 0.28;
/** A crown's half height over the tree's height; it starts a third of the way up. */
const CROWN_RISE = 0.335;
/** A crown clump's radius over the tree's height, before its own variation. */
const CLUMP = 0.11;
/** Clumps on the crown's shell, and clumps inside it so the middle is not hollow. */
const CROWN_OUTER = 34;
const CROWN_INNER = 10;
/** A mound's clump radius over its width, and how many clumps ring its middle one. */
const MOUND_CLUMP = 0.25;
const MOUND_RING = 7;

export function seedOf(id: string): number {
  return [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) | 0, 7);
}

function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A unit sphere made of triangles of nearly one size. */
function sphere(): [V3, V3, V3][] {
  const t = (1 + Math.sqrt(5)) / 2;
  const raw: V3[] = [
    [-1, t, 0],
    [1, t, 0],
    [-1, -t, 0],
    [1, -t, 0],
    [0, -1, t],
    [0, 1, t],
    [0, -1, -t],
    [0, 1, -t],
    [t, 0, -1],
    [t, 0, 1],
    [-t, 0, -1],
    [-t, 0, 1],
  ]; // prettier-ignore
  const unit = (v: V3): V3 => {
    const l = Math.hypot(v[0], v[1], v[2]);
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const vs = raw.map(unit);
  let faces: [V3, V3, V3][] = (
    [
      [0, 11, 5],
      [0, 5, 1],
      [0, 1, 7],
      [0, 7, 10],
      [0, 10, 11],
      [1, 5, 9],
      [5, 11, 4],
      [11, 10, 2],
      [10, 7, 6],
      [7, 1, 8],
      [3, 9, 4],
      [3, 4, 2],
      [3, 2, 6],
      [3, 6, 8],
      [3, 8, 9],
      [4, 9, 5],
      [2, 4, 11],
      [6, 2, 10],
      [8, 6, 7],
      [9, 8, 1],
    ] as const
  ).map(([a, b, c]) => [vs[a]!, vs[b]!, vs[c]!]); // prettier-ignore
  const mid = (a: V3, b: V3): V3 => unit([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
  for (let i = 0; i < SPLITS; i++)
    faces = faces.flatMap(([a, b, c]) => {
      const ab = mid(a, b);
      const bc = mid(b, c);
      const ca = mid(c, a);
      return [
        [a, ab, ca],
        [ab, b, bc],
        [ca, bc, c],
        [ab, bc, ca],
      ] as [V3, V3, V3][];
    });
  return faces;
}

let faces: [V3, V3, V3][] | null = null;

/** Leaf clumps: each a small closed ball, so a plant's outline is the bumpy edge of many overlapping leaves. */
function clump(map: (d: V3) => V3, middle: V3): Facet[] {
  faces ??= sphere();
  const out: Facet[] = [];
  for (const f of faces) {
    const unit = f.map((p) => p) as [V3, V3, V3];
    const tri = unit.map(map) as [V3, V3, V3];
    const c = [0, 1, 2].map((a) => (tri[0][a]! + tri[1][a]! + tri[2][a]!) / 3 - middle[a]!);
    const l = Math.hypot(c[0]!, c[1]!, c[2]!) || 1;
    out.push({ tri, out: [c[0]! / l, c[1]! / l, c[2]! / l] });
  }
  return out;
}

/** The facets of a ball of leaves at `at`, each facing out from the ball's own middle. */
function ball(at: V3, r: V3): Facet[] {
  return clump((d) => [at[0] + d[0] * r[0], at[1] + d[1] * r[1], at[2] + d[2] * r[2]], at);
}

/** A tree's crown, standing on the ground at (x, z): leaf clumps heaped through an ellipsoid as full as the plan's tree is wide. */
export function crown(x: number, z: number, height: number, id: string): Facet[] {
  const rand = random(seedOf(id));
  const mid = height * (1 - CROWN_RISE);
  const rx = height * (CROWN_RADIUS - CLUMP);
  const ry = height * (CROWN_RISE - CLUMP);
  const out: Facet[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  const total = CROWN_OUTER + CROWN_INNER;
  for (let i = 0; i < total; i++) {
    const shell = i < CROWN_OUTER;
    const n = shell ? CROWN_OUTER : CROWN_INNER;
    const k = shell ? i : i - CROWN_OUTER;
    // Evenly spread directions (a spiral), turned a little by the plant's own luck.
    const dy = 1 - (2 * (k + 0.5)) / n;
    const ring = Math.sqrt(1 - dy * dy);
    const a = k * golden + (shell ? 0 : 1.3) + (rand() - 0.5) * 0.5;
    const reach = (shell ? 0.97 : 0.45) * (0.92 + rand() * 0.1);
    const at: V3 = [
      x + Math.cos(a) * ring * rx * reach,
      mid + dy * ry * reach,
      z + Math.sin(a) * ring * rx * reach,
    ];
    const r = height * CLUMP * (0.85 + rand() * 0.25);
    out.push(...ball(at, [r, r * 0.9, r]));
  }
  return out;
}

/** A shrub `size` across, a low round mound on the ground at (x, z): a ring of leaf clumps round a taller one, an uneven edge. */
export function mound(x: number, z: number, size: number, id: string): Facet[] {
  const rand = random(seedOf(id));
  const out: Facet[] = [];
  const floor = (p: V3): V3 => [p[0], Math.max(0, p[1]), p[2]];
  // Only the facets with a corner above the ground, pressed down to it: below the ground nothing is drawn.
  const place = (px: number, pz: number, r: number, up: number) => {
    const at: V3 = [px, r * up, pz];
    for (const f of ball(at, [r, r * 0.85, r]))
      if (f.tri.some((p) => p[1] > 0)) out.push({ ...f, tri: f.tri.map(floor) as [V3, V3, V3] });
  };
  place(x, z, size * MOUND_CLUMP * 1.1, 0.5);
  for (let i = 0; i < MOUND_RING; i++) {
    const a = ((i + (rand() - 0.5) * 0.6) / MOUND_RING) * Math.PI * 2;
    const reach = size * (0.17 + rand() * 0.11);
    place(x + Math.cos(a) * reach, z + Math.sin(a) * reach, size * MOUND_CLUMP * (0.8 + rand() * 0.3), 0.4);
  }
  return out;
}
