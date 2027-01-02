// Detail thins with distance, and every row of the budget table is counted. Pure rules, no three.js, so a
// box with no browser can prove them on the scene book. Distances and limits are metres and counts.
import { houseGroups, type Level } from "./geometry";
import type { SceneHouse } from "./snapshot";

/** Where each level starts, metres from the eye: L0 under 60, L1 from 60 to 150, L2 beyond. */
export const LEVEL_FROM_M = [60, 150] as const;
export const HYSTERESIS_M = 10;
/** Merged meshes are cut into square cells this wide, metres, so a camera (the sun's shadow box too) skips the cells it cannot see. */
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

/** The square cell a point (metres east and south) falls in, as a key: what is merged into one mesh shares it. */
export function cellKey(x: number, z: number): string {
  return `${Math.floor(x / CELL_M)},${Math.floor(z / CELL_M)}`;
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
  /** The slowest 5% of frames: a walk may dip, but not below this. */
  fps_slow: 20,
  /** Compiling and linking every shader on the first frame, milliseconds. */
  compile_ms: 1000,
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

/** Counts a scene whose homes are each seen from `levelOf` at the level that distance gives; `lowPower` is a phone's build. */
export function countScene(
  houses: readonly SceneHouse[],
  levelOf: (h: SceneHouse) => Level,
  lowPower = false,
): SceneCounts {
  const cells = new Set<string>();
  const homes: number[] = [];
  const levels: Level[] = [];
  for (const h of houses) {
    const level = levelOf(h);
    levels.push(level);
    const groups = houseGroups(h.house, h.box, h.placed, level, lowPower);
    homes.push(groups.reduce((n, g) => n + g.tris.length / 3, 0));
    const cell = cellKey(h.placed.at[0], h.placed.at[1]);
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
  /** What the texture count holds, shown beside it. */
  textureNote?: string;
  /** Triangles the shadow pass drew; the picture's own count is `triangles`. */
  shadowTriangles?: number;
  /** Milliseconds compiling and linking shaders on the first frame. */
  compileMs?: number;
  /** Frame rate while moving, over the last ten seconds: the middle frame and the slowest 5%. */
  fpsMiddle?: number;
  fpsSlow?: number;
  /** The longest frame of the last walk, milliseconds, and what ran in it (see `partsText`). */
  longestFrameMs?: number;
  longestFrameParts?: string;
}
export interface BudgetRow {
  row: string;
  value: number | null;
  /** Null on a row that is only reported, with no budget. */
  limit: number | null;
  /** Said beside the value, where it needs a word. */
  note?: string;
  /** "min" rows (frame rate) must stay at or above the limit, the others at or under. */
  kind: "max" | "min";
  ok: boolean | null;
}

/** One row per line of the budget table; null where it was not measured. */
export function budgetRows(m: Measured, phone: boolean): BudgetRow[] {
  const side = phone ? "phone" : "desktop";
  const row = (
    name: string,
    value: number | undefined,
    limit: number | null,
    kind: "max" | "min" = "max",
    note?: string,
  ): BudgetRow => ({
    row: name,
    value: value ?? null,
    limit,
    ...(note ? { note } : {}),
    kind,
    ok: value === undefined || limit === null ? null : kind === "max" ? value <= limit : value >= limit,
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
    row(
      `triangles, ${side}`,
      m.triangles,
      BUDGET.triangles[side],
      "max",
      m.shadowTriangles === undefined ? undefined : "picture, without shadows",
    ),
    row("triangles, shadow pass", m.shadowTriangles, null),
    ...([0, 1, 2] as const).map((l) =>
      row(`triangles per home, L${l}`, m.homeTriangles?.[l], BUDGET.home_triangles[l]),
    ),
    row("geometry memory (MB)", m.geometryMb, BUDGET.geometry_mb),
    row("texture memory (MB)", m.textureMb, BUDGET.texture_mb, "max", m.textureNote),
    row("first frame shader compile (ms)", m.compileMs, BUDGET.compile_ms),
    row("frame rate, middle (fps)", m.fpsMiddle, BUDGET.fps.floor, "min"),
    row("frame rate, slowest 5% (fps)", m.fpsSlow, BUDGET.fps_slow, "min"),
    // Reported, no limit here: the walk checks hold it to a baseline.
    row("longest frame while walking (ms)", m.longestFrameMs, null, "max", m.longestFrameParts || undefined),
  ];
}

const MB = 1024 * 1024;

/** One texture or render target as the page uploads it: size, bytes a pixel, and whether it has mip levels. */
export interface TextureDesc {
  width: number;
  height: number;
  bytesPerPixel: number;
  mips?: boolean;
  /** Layers or faces (a cube map has 6). */
  layers?: number;
  /** Multisample count of a render buffer. */
  samples?: number;
  /** A render target, not an image. */
  target?: boolean;
}

/** Bytes of one texture; null when its size could not be read. A full mip chain adds a third. */
export function textureBytes(t: TextureDesc): number | null {
  const ok = [t.width, t.height, t.bytesPerPixel, t.layers ?? 1, t.samples ?? 1].every(
    (n) => Number.isFinite(n) && n > 0,
  );
  if (!ok) return null;
  const base = t.width * t.height * t.bytesPerPixel * (t.layers ?? 1) * (t.samples ?? 1);
  return t.mips ? Math.ceil((base * 4) / 3) : base;
}

/**
 * Texture memory in MB, counted from what is uploaded, and whether render targets are in it. Null when any
 * texture could not be read: a partial count would pass for a whole one.
 */
export function textureMemory(items: readonly TextureDesc[]): { mb: number; note: string } | null {
  let bytes = 0;
  for (const t of items) {
    const b = textureBytes(t);
    if (b === null) return null;
    bytes += b;
  }
  const note = items.some((t) => t.target) ? "images and render targets" : "images only";
  return { mb: bytes / MB, note };
}

/** One buffer attribute or index: how many items, values to an item, and bytes to a value. */
export interface BufferDesc {
  count: number;
  itemSize: number;
  bytesPer: number;
}

/** Geometry memory in MB from the buffers uploaded; null when any buffer could not be read. */
export function geometryMemory(buffers: readonly BufferDesc[]): number | null {
  let bytes = 0;
  for (const b of buffers) {
    if (![b.count, b.itemSize, b.bytesPer].every((v) => Number.isFinite(v) && v >= 0)) return null;
    const n = b.count * b.itemSize * b.bytesPer;
    bytes += n;
  }
  return bytes / MB;
}

/** How long the frame-rate window is, milliseconds. */
export const FPS_WINDOW_MS = 10_000;

/** A frame drawn at `at` after `ms` since the one before; both milliseconds. */
export interface FrameSample {
  at: number;
  ms: number;
  /** What the frame before this gap ran, as `[name, milliseconds]` in the order it ran. Unset where it was not timed. */
  parts?: readonly (readonly [string, number])[];
}

/**
 * The longest frame among `samples` and what ran in it, for a phone browser that reports no long tasks. The time the
 * named parts do not account for is named "outside the frame" (slices, the worker, the browser). Null with no frames.
 */
export function longestFrame(
  samples: readonly FrameSample[],
): { ms: number; parts: [string, number][] } | null {
  let worst: FrameSample | null = null;
  for (const s of samples) if (Number.isFinite(s.ms) && (!worst || s.ms > worst.ms)) worst = s;
  if (!worst) return null;
  const parts = (worst.parts ?? []).map(([n, ms]) => [n, ms] as [string, number]);
  const outside = worst.ms - parts.reduce((n, [, ms]) => n + ms, 0);
  if (outside > 0) parts.push(["outside the frame", outside]);
  return { ms: worst.ms, parts: parts.sort((a, b) => b[1] - a[1]) };
}

/** The parts of a frame as one line, biggest first, each over 1 ms: "ground 182, trees 31". */
export function partsText(parts: readonly (readonly [string, number])[]): string {
  return parts
    .filter(([, ms]) => ms >= 1)
    .map(([n, ms]) => `${n} ${Math.round(ms)}`)
    .join(", ");
}

/**
 * Frame rate over the last ten seconds before `now`: the middle frame and the slowest 5% (the rate at the
 * 95th percentile of frame time). A zero-length sample (two ticks in one clock reading) is dropped, not read as
 * a fault. Null with no frames left in the window or a frame time that could not be read.
 */
export function frameRates(
  samples: readonly FrameSample[],
  now: number,
): { middle: number; slow: number } | null {
  const ms = samples
    .filter((s) => s.at > now - FPS_WINDOW_MS && s.at <= now)
    .map((s) => s.ms)
    .filter((x) => x !== 0)
    .sort((a, b) => a - b);
  if (!ms.length || ms.some((x) => !Number.isFinite(x) || x < 0)) return null;
  const at = (q: number) => ms[Math.min(ms.length - 1, Math.floor(q * ms.length))]!;
  return { middle: 1000 / at(0.5), slow: 1000 / at(0.95) };
}

/**
 * The numbers to show at `now`: the last ten seconds of the walk, counted back from the last frame walked (not
 * from `now`), so stopping freezes them instead of sliding the window off the walk, and the last walk's
 * numbers when no frames are left.
 */
export function walkRates(
  samples: readonly FrameSample[],
  now: number,
  last: { middle: number; slow: number } | null,
): { middle: number; slow: number } | null {
  return keepRates(frameRates(samples, samples.at(-1)?.at ?? now), last);
}

/** The numbers to show: this walk's, or the last walk's when the window holds none (the walker stopped). */
export function keepRates(
  now: { middle: number; slow: number } | null,
  last: { middle: number; slow: number } | null,
): { middle: number; slow: number } | null {
  return now ?? last;
}

/**
 * Splits what the renderer counted in one frame into the picture and the shadow pass. A frame that redrew the
 * shadow map holds both: the shadow pass is what is over the picture's count from a frame that did not. Null
 * where that cannot be told yet.
 */
export function splitTriangles(
  total: number,
  redrewShadow: boolean,
  picture: number | null,
): { picture: number | null; shadow: number | null } {
  if (!redrewShadow) return { picture: total, shadow: null };
  if (picture === null) return { picture: null, shadow: null };
  return { picture, shadow: Math.max(0, total - picture) };
}

/** Rows whose value depends on how fast the machine ran, not on the scene. */
const TIMED = /\((s|ms)\)|frame rate|tasks over|transfer|shell script/;

/**
 * The text the copy button puts on the clipboard: the device, then every row. With `stable` a row that
 * depends on timing says "measured" in place of its number and the device is left unnamed, so a picture of the
 * table repeats from one machine to the next.
 */
export function perfText(
  rows: readonly BudgetRow[],
  device: { name: string; pixelRatio: number },
  stable = false,
): string {
  const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
  const shown = (r: BudgetRow) =>
    r.value === null ? "not measured" : stable && TIMED.test(r.row) ? "measured" : fmt(r.value);
  // A timed row's note names what ran, which changes from one run to the next: a stable table leaves it out.
  const note = (r: BudgetRow) => (r.note && !(stable && TIMED.test(r.row)) ? ` (${r.note})` : "");
  const line = (r: BudgetRow) => `${r.row}: ${shown(r)}${r.limit === null ? "" : ` of ${r.limit}`}${note(r)}`;
  return [`${stable ? "device" : device.name}, pixel ratio ${device.pixelRatio}`, ...rows.map(line)].join(
    "\n",
  );
}
