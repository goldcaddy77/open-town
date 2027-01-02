// Tree facts as pure functions: the species-to-habit lookup, and the size a tree is drawn at.
// The shapes themselves are grown in `tree-near.ts` and pictured in `crown-sheet.ts`.
import {
  type ChunkFeature,
  habitFor,
  type RenderSpec,
  TREE_HABITS,
  type TreeHabit,
} from "@opentown/contracts";
import type * as THREE from "three";
import { num } from "./types";

const isHabit = (v: unknown): v is TreeHabit =>
  typeof v === "string" && (TREE_HABITS as readonly string[]).includes(v);

export { habitFor };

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

export const triangleCount = (g: THREE.BufferGeometry): number =>
  (g.index?.count ?? g.getAttribute("position").count) / 3;
