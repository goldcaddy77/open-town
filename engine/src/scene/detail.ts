// Detail thins with distance, and every row of the budget table is counted. Pure rules, no three.js, so a
// box with no browser can prove them on the scene book. Distances and limits are metres and counts.
import { houseGroups, type Level } from "./geometry";
import type { SceneHouse } from "./snapshot";

/** Where each level starts, metres from the eye: L0 under 60, L1 from 60 to 150, L2 beyond. */
export const LEVEL_FROM_M = [60, 150] as const;
export const HYSTERESIS_M = 10;
/** Merged meshes are cut into square cells this wide, metres. */
export const CELL_M = 50;

/**
 * The level for a distance. Moving out, a level changes at its edge plus half the hysteresis; moving in,
 * at its edge minus half, so a walker standing on an edge does not make the house flicker.
 */
export function levelAt(distance_m: number, current: Level | null = null): Level {
  const h = HYSTERESIS_M / 2;
  let level: Level = 0;
  for (let i = 0; i < LEVEL_FROM_M.length; i++) {
    const edge = LEVEL_FROM_M[i]!;
    const up = current === null ? edge : current > i ? edge - h : edge + h;
    if (distance_m >= up) level = (i + 1) as Level;
  }
  return level;
}

/** Every row of the budget table, phone then desktop where the table has both. */
export const BUDGET = {
  transfer_first_mb: 1.2,
  transfer_area_mb: 3,
  shell_kb: 400,
  first_frame_s: 2,
  detail_near_s: 5,
  detail_all_s: 10,
  long_task_ms: 50,
  draw_calls: { phone: 120, desktop: 250 },
  triangles: { phone: 350_000, desktop: 1_000_000 },
  home_triangles: [12_000, 1_500, 200] as const,
  geometry_mb: 48,
  texture_mb: 24,
  fps: { floor: 30, target: 50 },
} as const;

export interface SceneCounts {
  /** Triangles per home at the level it is drawn at, in input order. */
  homes: number[];
  triangles: number;
  /** One draw per 50 m cell and material (part kind) once merged. */
  drawCalls: number;
  /** Position and normal as float32, bytes. */
  geometryBytes: number;
  levels: Level[];
}

/** Counts a scene whose homes are each seen from `levelOf` at the level that distance gives. */
export function countScene(houses: readonly SceneHouse[], levelOf: (h: SceneHouse) => Level): SceneCounts {
  const cells = new Set<string>();
  const homes: number[] = [];
  const levels: Level[] = [];
  for (const h of houses) {
    const level = levelOf(h);
    levels.push(level);
    const groups = houseGroups(h.house, h.box, h.placed, level);
    homes.push(groups.reduce((n, g) => n + g.tris.length / 3, 0));
    const cell = `${Math.floor(h.placed.at[0] / CELL_M)},${Math.floor(h.placed.at[1] / CELL_M)}`;
    for (const g of groups) if (g.tris.length) cells.add(`${cell}:${g.kind}`);
  }
  const triangles = homes.reduce((a, b) => a + b, 0);
  return { homes, triangles, drawCalls: cells.size, geometryBytes: triangles * 3 * 6 * 4, levels };
}

export interface Measured {
  /** Compressed transfer of the first view, KB. */
  transferFirstKb?: number;
  transferKb?: number;
  shellKb?: number;
  firstFrameS?: number;
  /** Seconds until every home within 60 m, and every home, is at full detail. */
  detailNearS?: number;
  detailAllS?: number;
  longTasksOver50?: number;
  drawCalls?: number;
  triangles?: number;
  /** Worst home at each level, triangles. */
  homeTriangles?: [number, number, number];
  geometryMb?: number;
  textureMb?: number;
  fps?: number;
}
export interface BudgetRow {
  row: string;
  value: number | null;
  limit: number;
  /** "min" rows (frame rate) must stay at or above the limit, the others at or under. */
  kind: "max" | "min";
  ok: boolean | null;
}

/** One row per line of the budget table; null where it was not measured. */
export function budgetRows(m: Measured, phone: boolean): BudgetRow[] {
  const side = phone ? "phone" : "desktop";
  const row = (name: string, value: number | undefined, limit: number, kind: "max" | "min" = "max") => ({
    row: name,
    value: value ?? null,
    limit,
    kind,
    ok: value === undefined ? null : kind === "max" ? value <= limit : value >= limit,
  });
  return [
    row("transfer, first view (KB)", m.transferFirstKb, BUDGET.transfer_first_mb * 1024),
    row("transfer, area (KB)", m.transferKb, BUDGET.transfer_area_mb * 1024),
    row("shell script (KB)", m.shellKb, BUDGET.shell_kb),
    row("first frame (s)", m.firstFrameS, BUDGET.first_frame_s),
    row("full detail within 60 m (s)", m.detailNearS, BUDGET.detail_near_s),
    row("full detail, everything (s)", m.detailAllS, BUDGET.detail_all_s),
    row("tasks over 50 ms", m.longTasksOver50, 0),
    row(`draw calls, ${side}`, m.drawCalls, BUDGET.draw_calls[side]),
    row(`triangles, ${side}`, m.triangles, BUDGET.triangles[side]),
    ...([0, 1, 2] as const).map((l) =>
      row(`triangles per home, L${l}`, m.homeTriangles?.[l], BUDGET.home_triangles[l]),
    ),
    row("geometry memory (MB)", m.geometryMb, BUDGET.geometry_mb),
    row("texture memory (MB)", m.textureMb, BUDGET.texture_mb),
    row("frame rate (fps)", m.fps, BUDGET.fps.floor, "min"),
  ];
}
