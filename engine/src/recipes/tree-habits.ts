// Tree shapes as pure functions: unit-sized trunk geometry, the crown outline of each habit (read by the near
// model), the species-to-habit lookup, and the size a tree is drawn at. A unit shape scaled by
// (spread, height, spread) has exactly that size.
import { type ChunkFeature, type RenderSpec, TREE_HABITS, type TreeHabit } from "@opentown/contracts";
import * as THREE from "three";
import { num } from "./types";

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

export const POINTED: ReadonlySet<TreeHabit> = new Set(["conifer", "pyramidal"]);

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

/** Unit trunk: radius 1, height 1, base at the ground. Scaled per tree. */
export function trunkGeometry(far = false): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(1, 1, 1, far ? 3 : 6, 1, true).translate(0, 0.5, 0);
}

export const triangleCount = (g: THREE.BufferGeometry): number =>
  (g.index?.count ?? g.getAttribute("position").count) / 3;
