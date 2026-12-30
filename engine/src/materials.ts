// Procedural surface tiles. `finish(role, pattern, colour)` returns a colour tile and a normal tile, both drawn
// here from numbers at the pattern's real size: no image file is ever read. Pixels are plain RGBA bytes, so the
// viewer can put them on a canvas or a data texture, and tests can check them without a browser.
import type { FinishRole, Pattern } from "@opentown/contracts";

/** The contract's patterns plus the ones a wall or ground can also take. */
export type TilePattern = Pattern | "brick" | "stucco" | "concrete" | "grass" | "asphalt_shingle";

export interface Tile {
  /** Side of the square tile in pixels: 64 to 256. */
  px: number;
  /** Real size the tile covers, in metres. The texture repeats every `width_m` by `height_m`. */
  width_m: number;
  height_m: number;
  /** Exposure of one course in metres (the visible height of a board or a row), or 0 for a pattern without courses. */
  exposure_m: number;
  /** RGBA, `px * px * 4` bytes. Alpha is always 255. */
  colour: Uint8Array;
  /** Tangent-space normals as RGBA bytes, `px * px * 4`. Flat is (128, 128, 255). */
  normal: Uint8Array;
}

export interface SurfaceFinish {
  role: FinishRole;
  pattern: TilePattern;
  /** `#rrggbb`, lower case. */
  color: string;
  /** True for the sky-gradient glass: nothing is ever visible through it. */
  opaque_sky: boolean;
  tile: Tile;
}

const HEX = /^#[0-9a-f]{6}$/i;
export const FALLBACK: Record<FinishRole, string> = {
  wall: "#e8e4da",
  trim: "#f4f2ec",
  door: "#6b3b2e",
  shutter: "#2f4a3a",
  roof: "#4b4d52",
  foundation: "#8d8a84",
  porch_floor: "#7b6a58",
  railing: "#f4f2ec",
  garage: "#e8e4da",
};

interface Spec {
  px: number;
  width_m: number;
  height_m: number;
  exposure_m: number;
}

/** Real sizes. Each is a whole number of courses, so the tile joins itself when it repeats. */
export const SPECS: Record<TilePattern, Spec> = {
  plain: { px: 64, width_m: 0.5, height_m: 0.5, exposure_m: 0 },
  clapboard: { px: 128, width_m: 0.6, height_m: 0.4, exposure_m: 0.1 }, // four boards of 100 mm exposure
  shake: { px: 128, width_m: 0.6, height_m: 0.4, exposure_m: 0.2 },
  shingle: { px: 128, width_m: 0.6, height_m: 0.4, exposure_m: 0.2 },
  asphalt_shingle: { px: 128, width_m: 1.0, height_m: 0.536, exposure_m: 0.134 }, // four courses of 134 mm
  louver: { px: 64, width_m: 0.3, height_m: 0.3, exposure_m: 0.03 },
  fieldstone: { px: 256, width_m: 1.0, height_m: 1.0, exposure_m: 0 },
  block: { px: 128, width_m: 0.8, height_m: 0.4, exposure_m: 0.2 }, // 400 x 200 mm blocks
  brick: { px: 128, width_m: 0.5, height_m: 0.25, exposure_m: 0.0625 }, // four courses of 62.5 mm
  stucco: { px: 128, width_m: 0.5, height_m: 0.5, exposure_m: 0 },
  concrete: { px: 128, width_m: 1.0, height_m: 1.0, exposure_m: 0 },
  paver: { px: 128, width_m: 0.4, height_m: 0.4, exposure_m: 0.2 },
  asphalt: { px: 128, width_m: 1.0, height_m: 1.0, exposure_m: 0 },
  glass: { px: 64, width_m: 1.0, height_m: 1.0, exposure_m: 0 },
  metal: { px: 64, width_m: 0.4, height_m: 0.4, exposure_m: 0 }, // standing seams every 400 mm
  leaf: { px: 128, width_m: 0.5, height_m: 0.5, exposure_m: 0 },
  grass: { px: 128, width_m: 0.5, height_m: 0.5, exposure_m: 0 },
};

export const TILE_PATTERNS = Object.keys(SPECS) as TilePattern[];

/** Which pattern a role takes when its description names none. */
const DEFAULT_FOR_ROLE: Record<FinishRole, TilePattern> = {
  wall: "plain",
  trim: "plain",
  door: "plain",
  shutter: "louver",
  roof: "asphalt_shingle",
  foundation: "concrete",
  porch_floor: "plain",
  railing: "plain",
  garage: "plain",
};

function hex(c: string): [number, number, number] {
  const n = Number.parseInt(c.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** A repeatable hash noise in 0..1: the lattice wraps at `period`, so a tile joins itself. */
function noise(x: number, y: number, period: number, seed: number): number {
  const ix = ((Math.floor(x) % period) + period) % period;
  const iy = ((Math.floor(y) % period) + period) % period;
  let h = Math.imul(ix + 1, 374761393) ^ Math.imul(iy + 1, 668265263) ^ Math.imul(seed + 1, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

type Sampler = (u: number, v: number) => { shade: number; height: number };

const fract = (x: number) => x - Math.floor(x);

function sampler(pattern: TilePattern, spec: Spec): Sampler {
  const rows = spec.exposure_m > 0 ? Math.round(spec.height_m / spec.exposure_m) : 0;
  switch (pattern) {
    case "clapboard":
    case "louver":
    case "asphalt_shingle":
    case "shake":
    case "shingle":
    case "brick":
    case "block": {
      const staggered = pattern !== "clapboard" && pattern !== "louver";
      // Boards and slats run unbroken across the tile: one tone per course.
      const cols =
        pattern === "brick"
          ? 4
          : pattern === "block"
            ? 2
            : pattern === "asphalt_shingle"
              ? 3
              : pattern === "clapboard" || pattern === "louver"
                ? 1
                : 6;
      return (u, v) => {
        const r = Math.floor(v * rows);
        const f = fract(v * rows);
        const uu = staggered ? fract(u + (r % 2) * (0.5 / cols)) : u;
        const c = Math.floor(uu * cols);
        const fc = fract(uu * cols);
        const tone = noise(c, r, 64, rows * 7 + cols);
        // A board is a shallow ramp lit from above; a masonry unit is flat inside a recessed joint.
        const masonry = pattern === "brick" || pattern === "block";
        const edge = masonry ? Math.min(f, 1 - f, fc, 1 - fc) : f;
        const joint = masonry ? (edge < 0.1 ? 0 : 1) : 1;
        const lip = !masonry && f < 0.12 ? 0.45 + 3.5 * f : 1;
        const gap = staggered && !masonry && fc < 0.03 ? 0.6 : 1;
        // A board is thickest at its butt (the bottom of the course) and thins upward.
        const height = masonry ? joint : 1 - f;
        return { shade: (0.9 + 0.2 * tone) * lip * gap * (masonry ? 0.55 + 0.45 * joint : 1), height };
      };
    }
    case "fieldstone":
      return (u, v) => {
        const g = 5;
        let best = 9;
        let second = 9;
        let id = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const cx = Math.floor(u * g) + dx;
            const cy = Math.floor(v * g) + dy;
            const px = cx + noise(cx, cy, g, 1);
            const py = cy + noise(cx, cy, g, 2);
            const d = Math.hypot(u * g - px, v * g - py);
            if (d < best) {
              second = best;
              best = d;
              id = (((cx % g) + g) % g) + (((cy % g) + g) % g) * g;
            } else if (d < second) second = d;
          }
        const ridge = Math.min(1, (second - best) * 4);
        return { shade: (0.75 + 0.35 * noise(id, 3, 64, 4)) * (0.5 + 0.5 * ridge), height: ridge };
      };
    case "paver":
      return (u, v) => {
        const a = Math.floor(u * 2);
        const b = Math.floor(v * 2);
        const edge = Math.min(fract(u * 2), 1 - fract(u * 2), fract(v * 2), 1 - fract(v * 2));
        const joint = edge < 0.05 ? 0 : 1;
        return { shade: (0.92 + 0.16 * noise(a, b, 64, 5)) * (0.6 + 0.4 * joint), height: joint };
      };
    case "metal":
      return (u) => {
        const seam = Math.abs(fract(u) - 0.5) > 0.45 ? 1 : 0;
        return { shade: seam ? 1.1 : 0.97, height: seam };
      };
    case "glass":
      // A sky gradient: lighter toward the top. Opaque; the same on every tile.
      return (_u, v) => ({ shade: 0.82 + 0.3 * v, height: 0 });
    default: {
      // Fine grain: stucco, concrete, asphalt, grass, leaf and plain.
      const cells = pattern === "plain" ? 8 : pattern === "leaf" ? 24 : 32;
      const strength =
        pattern === "plain" ? 0.015 : pattern === "stucco" ? 0.08 : pattern === "grass" ? 0.18 : 0.12;
      return (u, v) => {
        const n =
          noise(u * cells, v * cells, cells, 9) * 0.6 +
          noise(u * cells * 2, v * cells * 2, cells * 2, 11) * 0.4;
        return { shade: 1 + (n - 0.5) * 2 * strength, height: n };
      };
    }
  }
}

const byte = (x: number) => Math.max(0, Math.min(255, Math.round(x)));

/** Draw one pattern's colour and normal tile in `base` (`#rrggbb`). Pure and deterministic. */
export function makeTile(pattern: TilePattern, base: string): Tile {
  const spec = SPECS[pattern];
  const px = spec.px;
  const s = sampler(pattern, spec);
  const [r, g, b] = hex(base);
  const colour = new Uint8Array(px * px * 4);
  const normal = new Uint8Array(px * px * 4);
  const hmap = new Float32Array(px * px);
  for (let y = 0; y < px; y++)
    for (let x = 0; x < px; x++) {
      const { shade, height } = s((x + 0.5) / px, (y + 0.5) / px);
      const o = (y * px + x) * 4;
      colour[o] = byte(r * shade);
      colour[o + 1] = byte(g * shade);
      colour[o + 2] = byte(b * shade);
      colour[o + 3] = 255;
      hmap[y * px + x] = height;
    }
  // The surface relief is small: scale the slope by the pixel's real size, so a deep joint reads deeper on a finer tile.
  const k = (0.02 * (px / Math.max(spec.width_m, spec.height_m))) / 128;
  const at = (x: number, y: number) => hmap[((y + px) % px) * px + ((x + px) % px)] ?? 0;
  for (let y = 0; y < px; y++)
    for (let x = 0; x < px; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * k * 20;
      const dy = (at(x, y + 1) - at(x, y - 1)) * k * 20;
      const len = Math.hypot(dx, dy, 1);
      const o = (y * px + x) * 4;
      normal[o] = byte((-dx / len) * 127.5 + 127.5);
      normal[o + 1] = byte((-dy / len) * 127.5 + 127.5);
      normal[o + 2] = byte((1 / len) * 127.5 + 127.5);
      normal[o + 3] = 255;
    }
  return { px, width_m: spec.width_m, height_m: spec.height_m, exposure_m: spec.exposure_m, colour, normal };
}

const cache = new Map<string, SurfaceFinish>();

/** A role's colour and pattern with no tile drawn: the colour is checked (a bad one falls back by role), the pattern defaults by role. */
export function resolveSurface(
  role: FinishRole,
  pattern: string | null,
  colour: string,
): { color: string; pattern: TilePattern } {
  const color = HEX.test(colour) ? colour.toLowerCase() : FALLBACK[role];
  const p: TilePattern =
    pattern && Object.hasOwn(SPECS, pattern) ? (pattern as TilePattern) : DEFAULT_FOR_ROLE[role];
  return { color, pattern: p };
}

/** A role's surface, with its colour and normal tiles drawn (and kept, so each is drawn once). */
export function finish(role: FinishRole, pattern: string | null, colour: string): SurfaceFinish {
  const { color, pattern: p } = resolveSurface(role, pattern, colour);
  const key = `${role}|${p}|${color}`;
  let f = cache.get(key);
  if (!f) {
    f = { role, pattern: p, color, opaque_sky: p === "glass", tile: makeTile(p, color) };
    cache.set(key, f);
  }
  return f;
}

/** How many times a tile repeats across a face `metres` wide or high. */
export const repeats = (tileMetres: number, metres: number) => metres / tileMetres;

/**
 * Vertex shade 0..1 (1 is unshaded) for depth cues. `underEave`: metres below an eave or porch ceiling that
 * overhangs this wall. `aboveBase`: metres above the wall's base. `intoReveal`: metres deep into an opening's
 * reveal. Each darkens within a short reach, and the three multiply.
 */
export function vertexShade(p: { underEave?: number; aboveBase?: number; intoReveal?: number }): number {
  // Lightest away from the surface that shades it: toward an eave or the base it darkens...
  const ramp = (d: number | undefined, reach: number, floor: number) =>
    d === undefined || d >= reach ? 1 : floor + ((1 - floor) * Math.max(0, d)) / reach;
  // ...and deeper into a reveal it darkens.
  const deep = (d: number | undefined, reach: number, floor: number) =>
    d === undefined ? 1 : 1 - (1 - floor) * Math.min(1, Math.max(0, d) / reach);
  return ramp(p.underEave, 0.6, 0.6) * ramp(p.aboveBase, 0.4, 0.7) * deep(p.intoReveal, 0.15, 0.4);
}

/** Sky glass colour (linear 0..1) at `t` up a pane, 0 at the sill and 1 at the head: lighter toward the top. */
export function skyGlass(t: number): [number, number, number] {
  const k = Math.min(1, Math.max(0, t));
  const low = [0.04, 0.06, 0.09];
  const high = [0.2, 0.3, 0.42];
  return [0, 1, 2].map((i) => low[i]! + (high[i]! - low[i]!) * k) as [number, number, number];
}
