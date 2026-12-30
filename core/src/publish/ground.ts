// Publish's ground: a pack's height grids (or, with none, the building bases) cut into one small file per
// chunk. Pure and database-free; `publishTown` hands in what it has read. See docs/ground.md.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ChunkGround,
  crsOf,
  GroundGrid,
  GroundMeta,
  type GroundSummary,
  type Projection,
  type Projector,
  packNodes,
} from "@opentown/contracts";

/** The lattice the published nodes sit on is as near this as the chunk size allows, metres. */
export const GROUND_CELL_M = 2;
const UNIT_M = 0.01;
/** A hole this many nodes across or less is filled from its edges; a bigger one takes the estimate, or the nearest data. */
const SMALL_HOLE_NODES = 8;
const ESTIMATE_LATTICE_M = 8;
const ESTIMATE_NEAR = 8;

/** Reads every `data/ground/<name>.json` with its `<name>.i16` in a pack folder, by name. */
export function readPackGrids(
  dir: string,
  projections: Readonly<Record<string, Projection>> = {},
): GroundGrid[] {
  const folder = join(dir, "data", "ground");
  if (!existsSync(folder)) return [];
  const out: GroundGrid[] = [];
  for (const file of readdirSync(folder).sort()) {
    if (!file.endsWith(".json")) continue;
    const meta = GroundMeta.parse(JSON.parse(readFileSync(join(folder, file), "utf8")));
    const raw = readFileSync(join(folder, `${file.slice(0, -5)}.i16`));
    if (raw.length !== meta.cols * meta.rows * 2)
      throw new Error(`ground ${file}: ${raw.length} bytes for ${meta.cols} x ${meta.rows} cells of 2 bytes`);
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const values = new Int16Array(meta.cols * meta.rows);
    for (let k = 0; k < values.length; k++) values[k] = view.getInt16(k * 2, true);
    out.push(new GroundGrid(meta, values, crsOf(meta.crs, projections)));
  }
  return out;
}

/** Pack folders by pack name, from the roots the packs are installed from (a root is a pack folder or a folder of them). */
export function packFolders(roots: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const dirs = existsSync(join(root, "pack.json")) ? [root] : readdirSync(root).map((n) => join(root, n));
    for (const d of dirs) {
      try {
        const name = (JSON.parse(readFileSync(join(d, "pack.json"), "utf8")) as { name?: unknown }).name;
        if (typeof name === "string" && !out.has(name)) out.set(name, d);
      } catch {
        // Not a pack folder.
      }
    }
  }
  return out;
}

export interface BasePoint {
  e: number;
  n: number;
  /** Metres above the town's origin height. */
  h: number;
}

/** A height from scattered points: inverse distance weights of the nearest few, on an 8 m lattice, bilinear between. */
export function estimateField(points: readonly BasePoint[]): (e: number, n: number) => number {
  const BUCKET = 50;
  const hash = new Map<string, BasePoint[]>();
  for (const p of points) {
    const k = `${Math.floor(p.e / BUCKET)},${Math.floor(p.n / BUCKET)}`;
    const l = hash.get(k);
    if (l) l.push(p);
    else hash.set(k, [p]);
  }
  const near = (e: number, n: number): BasePoint[] => {
    if (points.length <= ESTIMATE_NEAR) return [...points];
    const ci = Math.floor(e / BUCKET);
    const cj = Math.floor(n / BUCKET);
    for (let r = 1; r < 400; r *= 2) {
      const got: BasePoint[] = [];
      for (let i = ci - r; i <= ci + r; i++)
        for (let j = cj - r; j <= cj + r; j++) got.push(...(hash.get(`${i},${j}`) ?? []));
      got.sort((a, b) => Math.hypot(a.e - e, a.n - n) - Math.hypot(b.e - e, b.n - n));
      // Stop only when the farthest kept point is no farther than the nearest edge of the searched square:
      // anything unsearched is then farther still.
      const edge = Math.min(
        e - (ci - r) * BUCKET,
        (ci + r + 1) * BUCKET - e,
        n - (cj - r) * BUCKET,
        (cj + r + 1) * BUCKET - n,
      );
      const kth = got[ESTIMATE_NEAR - 1];
      if ((kth && Math.hypot(kth.e - e, kth.n - n) <= edge) || r * 2 >= 400)
        return got.slice(0, ESTIMATE_NEAR);
    }
    return [];
  };
  const memo = new Map<string, number>();
  const node = (i: number, j: number): number => {
    const k = `${i},${j}`;
    let v = memo.get(k);
    if (v === undefined) {
      const e = i * ESTIMATE_LATTICE_M;
      const n = j * ESTIMATE_LATTICE_M;
      let sum = 0;
      let wsum = 0;
      for (const p of near(e, n)) {
        const d = Math.hypot(p.e - e, p.n - n);
        if (d < 0.5) {
          sum = p.h;
          wsum = 1;
          break;
        }
        const w = 1 / (d * d);
        sum += p.h * w;
        wsum += w;
      }
      v = wsum > 0 ? sum / wsum : 0;
      memo.set(k, v);
    }
    return v;
  };
  return (e, n) => {
    const x = e / ESTIMATE_LATTICE_M;
    const y = n / ESTIMATE_LATTICE_M;
    const i = Math.floor(x);
    const j = Math.floor(y);
    const fx = x - i;
    const fy = y - j;
    return (
      node(i, j) * (1 - fx) * (1 - fy) +
      node(i + 1, j) * fx * (1 - fy) +
      node(i, j + 1) * (1 - fx) * fy +
      node(i + 1, j + 1) * fx * fy
    );
  };
}

export interface GroundInput {
  chunkSize: number;
  /** Chunk ids ("i_j") the release has features in. */
  ids: string[];
  P: Projector;
  /** The town's origin height: published heights are relative to it. */
  originH: number;
  /** Grids in order of precedence, the first with data at a point wins. */
  grids: readonly GroundGrid[];
  /** Building bases, used where no grid has data, or everywhere when there is no grid. */
  bases?: readonly BasePoint[];
  /** Also make ground for every chunk inside the box of `ids` that has none of its own. */
  fillBox?: boolean;
}

export interface GroundOut {
  chunks: Map<string, ChunkGround>;
  summary: GroundSummary;
}

const idOf = (i: number, j: number) => `${i}_${j}`;

/**
 * One file per chunk. The nodes are a single lattice over the whole release, resampled from the grids (a median
 * of nine samples, so scan noise and a parked car leave no bump) and cut at the chunk edges, so two chunks hold
 * the same nodes along the edge they share. Returns null when there is nothing to stand on.
 */
export function cutGround(input: GroundInput): GroundOut | null {
  const { chunkSize, P, originH, grids } = input;
  const cells = Math.max(1, Math.ceil(chunkSize / GROUND_CELL_M));
  const cell = chunkSize / cells;
  const ids = new Set(input.ids);
  if (!ids.size) return null;
  const ij = [...ids].map((id) => id.split("_").map(Number) as [number, number]);
  if (input.fillBox) {
    const [i0, i1] = [Math.min(...ij.map((p) => p[0])), Math.max(...ij.map((p) => p[0]))];
    const [j0, j1] = [Math.min(...ij.map((p) => p[1])), Math.max(...ij.map((p) => p[1]))];
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) ids.add(idOf(i, j));
  }
  const all = [...ids].map((id) => id.split("_").map(Number) as [number, number]);
  const I0 = Math.min(...all.map((p) => p[0]));
  const J0 = Math.min(...all.map((p) => p[1]));
  const W = (Math.max(...all.map((p) => p[0])) - I0 + 1) * cells + 1;
  const H = (Math.max(...all.map((p) => p[1])) - J0 + 1) * cells + 1;
  const bases = input.bases ?? [];
  const estimate = bases.length ? estimateField(bases) : null;
  if (!grids.length && !estimate) return null;

  const lattice = new Float32Array(W * H).fill(Number.NaN);
  const at = (i: number, j: number) => lattice[j * W + i]!;
  const step = Math.min(cell / 2, ...grids.map((g) => g.meta.cell_m));
  const sample = (e: number, n: number): number | null => {
    const [lon, lat] = P.toLonLat(e, n, 0);
    for (const g of grids) {
      // The window must be wholly in the grid: a node at its edge has too few samples to trust.
      const v = g.medianAt(lon, lat, step);
      if (v !== null) return v - originH;
    }
    return null;
  };
  const eOf = (i: number) => (I0 * cells + i) * cell;
  const nOf = (j: number) => (J0 * cells + j) * cell;
  const chunkOfNode = (i: number, j: number): boolean => {
    // A node belongs to the (up to four) chunks around it.
    for (const di of i % cells === 0 ? [-1, 0] : [0])
      for (const dj of j % cells === 0 ? [-1, 0] : [0]) {
        const ci = Math.floor(i / cells) + di;
        const cj = Math.floor(j / cells) + dj;
        if (ids.has(idOf(I0 + ci, J0 + cj))) return true;
      }
    return false;
  };
  // Only the nodes of the chunks wanted are made.
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++)
      if (chunkOfNode(i, j)) lattice[j * W + i] = sample(eOf(i), nOf(j)) ?? Number.NaN;

  // Holes: small ones are filled from their edges, in rings; what is left takes the estimate.
  const needs = (i: number, j: number) => Number.isNaN(at(i, j)) && chunkOfNode(i, j);
  const fillRing = (): number => {
    const set: [number, number, number][] = [];
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        if (!needs(i, j)) continue;
        let sum = 0;
        let count = 0;
        for (const [di, dj] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          const a = i + di;
          const b = j + dj;
          if (a < 0 || b < 0 || a >= W || b >= H) continue;
          const v = at(a, b);
          if (!Number.isNaN(v)) {
            sum += v;
            count++;
          }
        }
        if (count) set.push([i, j, sum / count]);
      }
    for (const [i, j, v] of set) lattice[j * W + i] = v;
    return set.length;
  };
  const known = lattice.some((v) => !Number.isNaN(v));
  if (known) for (let r = 0; r < SMALL_HOLE_NODES; r++) if (!fillRing()) break;
  if (estimate)
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) if (needs(i, j)) lattice[j * W + i] = estimate(eOf(i), nOf(j));
  // No estimate and a big hole (a grid that ends inside the release): the nearest data carries on, so nothing drops to zero.
  if (known) while (fillRing()) {}
  if (!lattice.some((v) => !Number.isNaN(v))) return null;

  const out = new Map<string, ChunkGround>();
  for (const id of [...ids].sort()) {
    const [ci, cj] = id.split("_").map(Number) as [number, number];
    const v = new Int16Array((cells + 1) * (cells + 1));
    for (let b = 0; b <= cells; b++)
      for (let a = 0; a <= cells; a++) {
        const h = at((ci - I0) * cells + a, (cj - J0) * cells + b);
        v[b * (cells + 1) + a] = Math.max(
          -32767,
          Math.min(32767, Math.round((Number.isNaN(h) ? 0 : h) / UNIT_M)),
        );
      }
    out.set(id, {
      v: 1,
      id,
      e0: ci * chunkSize,
      n0: cj * chunkSize,
      cell_m: cell,
      cols: cells + 1,
      rows: cells + 1,
      unit_m: UNIT_M,
      data: packNodes(v, cells + 1, cells + 1),
    });
  }
  return {
    chunks: out,
    summary: {
      cell_m: cell,
      estimated: !grids.length,
      source: grids.length ? grids.map((g) => g.meta.source).join(", ") : null,
    },
  };
}
