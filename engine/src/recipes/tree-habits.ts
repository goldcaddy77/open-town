// Tree shapes as pure functions: unit-sized crown and trunk geometry per habit and seeded variant,
// the species-to-habit lookup, and the size a tree is drawn at. Crowns span exactly one unit across
// and one unit up, so an instance scaled by (spread, crown height, spread) has exactly that size.
import { type ChunkFeature, type RenderSpec, TREE_HABITS, type TreeHabit } from "@opentown/contracts";
import * as THREE from "three";
import { num } from "./types";

export const VARIANTS = 3;
/** Triangle caps per level. */
export const NEAR_TRIANGLE_CAP = 400;
export const FAR_TRIANGLE_CAP = 24;

const isHabit = (v: unknown): v is TreeHabit =>
  typeof v === "string" && (TREE_HABITS as readonly string[]).includes(v);

/** A species word compared without case, spaces or hyphens. */
const speciesKey = (s: string): string => s.toLowerCase().replace(/[\s-]+/g, "");

/** Habit from an explicit claim, else the pack table by species (ignoring case, spaces and hyphens), else the default. */
export function habitFor(
  habit: unknown,
  species: unknown,
  table: Record<string, unknown> = {},
  fallback: unknown = "round",
): TreeHabit {
  if (isHabit(habit)) return habit;
  if (typeof species === "string") {
    const key = speciesKey(species);
    for (const [k, v] of Object.entries(table)) if (speciesKey(k) === key && isHabit(v)) return v;
  }
  return isHabit(fallback) ? fallback : "round";
}

/** The recorded size values of a tree feature, under the spec's key names. */
export function treeInputs(
  f: ChunkFeature,
  spec: RenderSpec,
): { height: number | null; dbh: number | null; spread: number | null; crownBase: number | null } {
  return {
    height: num(f, spec, "height", "tree.height_m"),
    dbh: num(f, spec, "trunk", "tree.dbh_m"),
    spread: num(f, spec, "spread", "tree.crown_spread_m"),
    crownBase: num(f, spec, "crown_base", "tree.crown_base_m"),
  };
}

/** Keys of a tree that are drawn from the habit or the default, not from a claim. */
export function treeEstimated(
  f: ChunkFeature,
  spec: RenderSpec,
  settings: Record<string, unknown>,
): string[] {
  const table = (settings["tree.habit_table"] as Record<string, unknown> | undefined) ?? {};
  const habit = habitFor(
    f.properties["tree.habit"],
    f.properties["tree.species"],
    table,
    settings["tree.default_habit"],
  );
  const out = treeSize(habit, treeInputs(f, spec), Number(spec.default_height_m ?? 8)).estimated;
  return isHabit(f.properties["tree.habit"]) ? out : ["tree.habit", ...out];
}

export interface TreeSize {
  height: number;
  spread: number;
  crownBase: number;
  trunkRadius: number;
}

const HABIT_SHAPE: Record<TreeHabit, { aspect: number; base: number }> = {
  // aspect: spread as a share of height when no spread is recorded; base: crown base as a share of height.
  round: { aspect: 0.8, base: 0.3 },
  oval: { aspect: 0.6, base: 0.3 },
  vase: { aspect: 0.7, base: 0.35 },
  columnar: { aspect: 0.25, base: 0.15 },
  pyramidal: { aspect: 0.5, base: 0.1 },
  weeping: { aspect: 0.8, base: 0.15 },
  spreading: { aspect: 1.1, base: 0.3 },
  conifer: { aspect: 0.4, base: 0.1 },
  multi_stem: { aspect: 0.7, base: 0.2 },
  ornamental: { aspect: 0.9, base: 0.3 },
};

/** Measured values win; a missing one is filled from the habit, and `estimated` lists what was. */
export function treeSize(
  habit: TreeHabit,
  v: { height?: number | null; dbh?: number | null; spread?: number | null; crownBase?: number | null },
  defaultHeight = 8,
): { size: TreeSize; estimated: string[] } {
  const estimated: string[] = [];
  const shape = HABIT_SHAPE[habit];
  const pos = (n: number | null | undefined) =>
    typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
  let height = pos(v.height);
  if (height == null) {
    height = defaultHeight;
    estimated.push("tree.height_m");
  }
  let spread = pos(v.spread);
  if (spread == null) {
    spread = height * shape.aspect;
    estimated.push("tree.crown_spread_m");
  }
  let crownBase = typeof v.crownBase === "number" && Number.isFinite(v.crownBase) ? v.crownBase : null;
  if (crownBase == null) {
    crownBase = height * shape.base;
    estimated.push("tree.crown_base_m");
  }
  crownBase = Math.min(Math.max(0, crownBase), height * 0.9);
  let dbh = pos(v.dbh);
  if (dbh == null) {
    dbh = height * 0.025;
    estimated.push("tree.dbh_m");
  }
  return { size: { height, spread, crownBase, trunkRadius: Math.max(0.03, dbh / 2) }, estimated };
}

export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Profile of a crown: radius (0..0.5) at heights 0..1, bottom to top. */
export const PROFILE: Record<TreeHabit, [number, number][]> = {
  round: [
    [0.05, 0.3],
    [0.3, 0.48],
    [0.55, 0.5],
    [0.8, 0.38],
    [1, 0.0],
  ],
  oval: [
    [0.05, 0.3],
    [0.3, 0.48],
    [0.5, 0.5],
    [0.8, 0.36],
    [1, 0.0],
  ],
  vase: [
    [0, 0.1],
    [0.4, 0.3],
    [0.7, 0.5],
    [0.9, 0.4],
    [1, 0.0],
  ],
  columnar: [
    [0.05, 0.4],
    [0.5, 0.5],
    [0.9, 0.38],
    [1, 0.0],
  ],
  pyramidal: [
    [0, 0.5],
    [0.5, 0.28],
    [1, 0.0],
  ],
  weeping: [
    [0, 0.3],
    [0.2, 0.5],
    [0.6, 0.42],
    [0.85, 0.25],
    [1, 0.0],
  ],
  spreading: [
    [0, 0.3],
    [0.3, 0.5],
    [0.6, 0.48],
    [0.85, 0.3],
    [1, 0.0],
  ],
  conifer: [
    [0, 0.5],
    [0.35, 0.36],
    [0.7, 0.2],
    [1, 0.0],
  ],
  multi_stem: [
    [0, 0.35],
    [0.35, 0.5],
    [0.7, 0.42],
    [1, 0.0],
  ],
  ornamental: [
    [0.05, 0.3],
    [0.4, 0.5],
    [0.7, 0.4],
    [1, 0.0],
  ],
};

const RING = 8;

/** Scales a geometry so it spans exactly one unit across and one up, standing on y = 0. */
function fitToUnit(g: THREE.BufferGeometry): THREE.BufferGeometry {
  g.computeBoundingBox();
  const b = g.boundingBox!;
  const wx = b.max.x - b.min.x;
  const wz = b.max.z - b.min.z;
  const cx = (b.max.x + b.min.x) / 2;
  const cz = (b.max.z + b.min.z) / 2;
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    pos.setXYZ(
      i,
      (pos.getX(i) - cx) / wx,
      (pos.getY(i) - b.min.y) / (b.max.y - b.min.y),
      (pos.getZ(i) - cz) / wz,
    );
  }
  g.computeVertexNormals();
  g.computeBoundingBox();
  return g;
}

/** A lathe of the habit's profile with a seeded wobble, then fitted to exactly 1 wide and 1 high. */
export function crownGeometry(habit: TreeHabit, variant: number, far = false): THREE.BufferGeometry {
  const rand = rng(TREE_HABITS.indexOf(habit) * 97 + variant * 31 + 7);
  const g = far
    ? new THREE.ConeGeometry(0.5, 1, 4, 1, true).translate(0, 0.5, 0)
    : lathe(PROFILE[habit], rand);
  return fitToUnit(g);
}

/** Crown radius (0..0.5) at height y (0..1) from the habit's profile. */
export function radiusAt(habit: TreeHabit, y: number): number {
  const p = PROFILE[habit];
  if (y <= p[0]![0]) return p[0]![1];
  for (let i = 1; i < p.length; i++) {
    const [y1, r1] = p[i]!;
    if (y <= y1) {
      const [y0, r0] = p[i - 1]!;
      return r0 + ((r1 - r0) * (y - y0)) / (y1 - y0);
    }
  }
  return 0;
}

export const MID_SIDES = 12;
const MID_HEIGHTS = [0, 0.3, 0.6, 0.8, 0.93, 0.99];
export const POINTED: ReadonlySet<TreeHabit> = new Set(["conifer", "pyramidal"]);

/**
 * The middle level: the habit's outline smoothed and drawn with shared vertices, so it shades as a
 * round crown instead of facets. Broadleaf crowns end in an elliptical dome above their widest point,
 * conifer and pyramidal ones keep their point. It has a floor, so it is solid from below.
 * 144 triangles, one unit across and one up.
 */
export function midCrownGeometry(habit: TreeHabit): THREE.BufferGeometry {
  const smooth = (y: number) =>
    (radiusAt(habit, Math.max(0, y - 0.12)) +
      2 * radiusAt(habit, y) +
      radiusAt(habit, Math.min(1, y + 0.12))) /
    4;
  let widest = 0.5;
  if (!POINTED.has(habit)) {
    let best = 0;
    for (let y = 0.5; y <= 0.8; y += 0.02) {
      if (smooth(y) > best) {
        best = smooth(y);
        widest = y;
      }
    }
  }
  const r0 = Math.max(0.12, smooth(widest));
  const rings = MID_HEIGHTS.map((y) => {
    if (POINTED.has(habit)) return { y, r: radiusAt(habit, y) };
    if (y <= widest) return { y, r: Math.max(0.12, smooth(y)) };
    const t = (y - widest) / (1 - widest);
    return { y, r: r0 * Math.sqrt(Math.max(0, 1 - t * t)) };
  });
  const pos: number[] = [];
  for (const { y, r } of rings)
    for (let k = 0; k < MID_SIDES; k++) {
      const a = (k / MID_SIDES) * Math.PI * 2;
      pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
    }
  const apex = rings.length * MID_SIDES;
  pos.push(0, 1, 0);
  const floor = apex + 1;
  pos.push(0, 0, 0);
  const index: number[] = [];
  for (let i = 0; i + 1 < rings.length; i++)
    for (let k = 0; k < MID_SIDES; k++) {
      const a = i * MID_SIDES + k;
      const b = i * MID_SIDES + ((k + 1) % MID_SIDES);
      index.push(a, a + MID_SIDES, b, b, a + MID_SIDES, b + MID_SIDES);
    }
  const top = (rings.length - 1) * MID_SIDES;
  for (let k = 0; k < MID_SIDES; k++) index.push(top + k, apex, top + ((k + 1) % MID_SIDES));
  for (let k = 0; k < MID_SIDES; k++) index.push(floor, k, (k + 1) % MID_SIDES);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  return fitToUnit(g);
}

/** Middle-level trunk: four sides, radius 1 at the base, height 1. */
export function midTrunkGeometry(): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(0.8, 1, 1, 4, 1, true).translate(0, 0.5, 0);
}

const LEAF_HSL = [0.25, 0.36, 0.37] as const;
const CONIFER_HSL = [0.4, 0.32, 0.26] as const;

/** A tree's own leaf colour, from a seed taken from its id: always the same for the same seed. */
export function treeColor(seed: number, conifer: boolean): THREE.Color {
  const rand = rng(Math.imul(seed, 2654435761) + 12345);
  const [h, s, l] = conifer ? CONIFER_HSL : LEAF_HSL;
  return new THREE.Color().setHSL(
    h + (rand() - 0.5) * 0.06,
    Math.min(1, Math.max(0, s + (rand() - 0.5) * 0.12)),
    l + (rand() - 0.5) * 0.12,
    THREE.SRGBColorSpace,
  );
}

function lathe(profile: [number, number][], rand: () => number): THREE.BufferGeometry {
  const rings = profile.map(([y, r]) => ({
    y,
    pts: Array.from({ length: RING }, (_, k) => {
      const a = (k / RING) * Math.PI * 2;
      const rr = r === 0 ? 0 : r * (0.85 + rand() * 0.3);
      return [Math.cos(a) * rr, Math.sin(a) * rr] as const;
    }),
  }));
  const pos: number[] = [];
  const v = (ring: (typeof rings)[number], k: number) => [
    ring.pts[k % RING]![0],
    ring.y,
    ring.pts[k % RING]![1],
  ];
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let k = 0; k < RING; k++) {
      const a = v(rings[i]!, k);
      const b = v(rings[i]!, k + 1);
      const c = v(rings[i + 1]!, k + 1);
      const d = v(rings[i + 1]!, k);
      pos.push(...a, ...c, ...b);
      if (rings[i + 1]!.pts[0]![0] !== 0 || rings[i + 1]!.pts[0]![1] !== 0) pos.push(...a, ...d, ...c);
    }
  }
  // Underside cap so the crown reads as solid from below.
  const first = rings[0]!;
  for (let k = 0; k < RING; k++) pos.push(0, first.y, 0, ...v(first, k), ...v(first, k + 1));
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

/** Unit trunk: radius 1, height 1, base at the ground. Scaled per tree. */
export function trunkGeometry(far = false): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(1, 1, 1, far ? 3 : 6, 1, true).translate(0, 0.5, 0);
}

export const triangleCount = (g: THREE.BufferGeometry): number =>
  (g.index?.count ?? g.getAttribute("position").count) / 3;
