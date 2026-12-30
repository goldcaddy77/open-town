// The ground's data: a pack's height grid (`data/ground/<name>.json` with `<name>.i16` beside it) and the
// small file per chunk that publish cuts from it. See docs/ground.md.
import { z } from "zod";

/** A pack's grid description. The `.i16` file beside it holds the values. */
export const GroundMeta = z.object({
  v: z.literal(1),
  /** The grid's coordinate system: a UTM zone ("EPSG:326zz" north, "EPSG:327zz" south) or one a pack defines (`projections`). */
  crs: z.string(),
  /** West and south edges of the grid, in metres of `crs`. */
  west: z.number(),
  south: z.number(),
  cell_m: z.number().positive(),
  cols: z.number().int().min(2),
  rows: z.number().int().min(2),
  unit_m: z.number().positive().default(0.01),
  offset_m: z.number().default(0),
  nodata: z.number().int().default(-32768),
  source: z.string(),
  as_of: z.string(),
});
export type GroundMeta = z.infer<typeof GroundMeta>;

/** What a release says of its ground: how fine it is and whether it was made from building bases. */
export const GroundSummary = z.object({
  cell_m: z.number().positive(),
  /** True when no pack had a grid and the ground was interpolated from building bases. */
  estimated: z.boolean(),
  source: z.string().nullable(),
});
export type GroundSummary = z.infer<typeof GroundSummary>;

/**
 * One chunk's ground. Nodes sit on a lattice of `cell_m` that starts at the chunk's south-west corner
 * (`e0`, `n0`, local metres) and runs `cols` by `rows` nodes, both edges included, so a neighbouring chunk
 * holds the very same nodes along the shared edge. Row 0 is the south row. A height is `value * unit_m`
 * above the town's origin height. `data` is base64 of the residuals, see `packNodes`.
 */
export const ChunkGround = z.object({
  v: z.literal(1),
  id: z.string(),
  e0: z.number(),
  n0: z.number(),
  cell_m: z.number().positive(),
  cols: z.number().int().min(2),
  rows: z.number().int().min(2),
  unit_m: z.number().positive(),
  data: z.string(),
});
export type ChunkGround = z.infer<typeof ChunkGround>;

const wrap = (n: number) => (n << 16) >> 16;

function predict(v: Int16Array, cols: number, i: number, j: number): number {
  const at = (a: number, b: number) => v[b * cols + a]!;
  if (i > 0 && j > 0) return at(i - 1, j) + at(i, j - 1) - at(i - 1, j - 1);
  if (i > 0) return at(i - 1, j);
  if (j > 0) return at(i, j - 1);
  return 0;
}

/** Residuals from a plane guess off the left, lower and lower-left nodes, as a low-byte plane then a high-byte plane (small and repeated, so it compresses well). */
export function packNodes(v: Int16Array, cols: number, rows: number): string {
  const n = cols * rows;
  const bytes = new Uint8Array(n * 2);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const r = wrap(v[j * cols + i]! - predict(v, cols, i, j));
      bytes[j * cols + i] = r & 255;
      bytes[n + j * cols + i] = (r >> 8) & 255;
    }
  let s = "";
  for (let k = 0; k < bytes.length; k += 0x8000) s += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
  return btoa(s);
}

export function unpackNodes(text: string, cols: number, rows: number): Int16Array {
  const s = atob(text);
  const n = cols * rows;
  if (s.length !== n * 2) throw new Error("the ground file does not hold cols x rows nodes");
  const v = new Int16Array(n);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const k = j * cols + i;
      const r = wrap(s.charCodeAt(k) | (s.charCodeAt(n + k) << 8));
      v[k] = wrap(predict(v, cols, i, j) + r);
    }
  return v;
}

/** A chunk's heights, ready to sample. */
export interface GroundNodes {
  id: string;
  e0: number;
  n0: number;
  cell_m: number;
  cols: number;
  rows: number;
  /** Metres above the town's origin height. */
  h: Float32Array;
}

export function nodesOf(c: ChunkGround): GroundNodes {
  const v = unpackNodes(c.data, c.cols, c.rows);
  const h = new Float32Array(v.length);
  for (let k = 0; k < v.length; k++) h[k] = v[k]! * c.unit_m;
  return { id: c.id, e0: c.e0, n0: c.n0, cell_m: c.cell_m, cols: c.cols, rows: c.rows, h };
}

/** Bilinear height of one chunk at a point; a point outside the chunk takes the height at its nearest edge. */
export function sampleNodes(g: GroundNodes, e: number, n: number): number {
  const x = Math.min(g.cols - 1, Math.max(0, (e - g.e0) / g.cell_m));
  const y = Math.min(g.rows - 1, Math.max(0, (n - g.n0) / g.cell_m));
  const i = Math.min(g.cols - 2, Math.floor(x));
  const j = Math.min(g.rows - 2, Math.floor(y));
  const fx = x - i;
  const fy = y - j;
  const at = (a: number, b: number) => g.h[b * g.cols + a]!;
  return (
    at(i, j) * (1 - fx) * (1 - fy) +
    at(i + 1, j) * fx * (1 - fy) +
    at(i, j + 1) * (1 - fx) * fy +
    at(i + 1, j + 1) * fx * fy
  );
}

// ---------------------------------------------------------------------------------------------------
// A pack's grid, in the grid's own coordinate system.

export class GroundGrid {
  readonly north: number;
  constructor(
    readonly meta: GroundMeta,
    readonly values: Int16Array,
    private readonly xy: (lon: number, lat: number) => [number, number] = crsOf(meta.crs),
  ) {
    if (values.length !== meta.cols * meta.rows)
      throw new Error(
        `ground grid ${meta.source}: ${values.length} values for ${meta.cols} x ${meta.rows} cells`,
      );
    this.north = meta.south + meta.rows * meta.cell_m;
  }

  private cell(col: number, row: number): number | null {
    const v = this.values[row * this.meta.cols + col]!;
    return v === this.meta.nodata ? null : v * this.meta.unit_m + this.meta.offset_m;
  }

  /** Height at a point in the grid's coordinate system, bilinear between cell centres; null outside or with no data. */
  atXY(x: number, y: number): number | null {
    const m = this.meta;
    if (x < m.west || x > m.west + m.cols * m.cell_m || y < m.south || y > this.north) return null;
    // Cell centres: column i at west + (i + 0.5) cell, row j counted from the north edge.
    const fx = Math.min(m.cols - 1, Math.max(0, (x - m.west) / m.cell_m - 0.5));
    const fy = Math.min(m.rows - 1, Math.max(0, (this.north - y) / m.cell_m - 0.5));
    const i = Math.min(m.cols - 2, Math.floor(fx));
    const j = Math.min(m.rows - 2, Math.floor(fy));
    const tx = fx - i;
    const ty = fy - j;
    const q = [this.cell(i, j), this.cell(i + 1, j), this.cell(i, j + 1), this.cell(i + 1, j + 1)];
    const w = [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty];
    let sum = 0;
    let wsum = 0;
    let plain = 0;
    let count = 0;
    for (let k = 0; k < 4; k++) {
      if (q[k] === null) continue;
      sum += q[k]! * w[k]!;
      wsum += w[k]!;
      plain += q[k]!;
      count++;
    }
    // A hole at one corner is filled from the corners that have data.
    if (wsum > 1e-9) return sum / wsum;
    return count ? plain / count : null;
  }

  /**
   * The median of nine heights on a 3 by 3 lattice of `step` metres round a point (null unless all nine have data):
   * scan noise and a parked car do not make a bump.
   */
  medianAt(lon: number, lat: number, step: number): number | null {
    const [x, y] = this.xy(lon, lat);
    const got: number[] = [];
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++) {
        const v = this.atXY(x + a * step, y + b * step);
        if (v === null) return null;
        got.push(v);
      }
    return got.sort((p, q) => p - q)[4]!;
  }

  at(lon: number, lat: number): number | null {
    const [x, y] = this.xy(lon, lat);
    return this.atXY(x, y);
  }
}

// ---------------------------------------------------------------------------------------------------
// Coordinate systems a grid may use: a UTM zone (EPSG:326zz north, EPSG:327zz south), or one a pack defines
// under `projections`, keyed by the name its grids give as `crs` (a Lambert conformal conic, two parallels). A
// grid in any other is refused. A definition lives in a pack, never in code.

const RAD = Math.PI / 180;

function lambertConic(p: {
  a: number;
  f: number;
  lat1: number;
  lat2: number;
  lat0: number;
  lon0: number;
  fe: number;
  fn: number;
}) {
  const e = Math.sqrt(p.f * (2 - p.f));
  const m = (phi: number) => Math.cos(phi) / Math.sqrt(1 - e * e * Math.sin(phi) ** 2);
  const t = (phi: number) =>
    Math.tan(Math.PI / 4 - phi / 2) / ((1 - e * Math.sin(phi)) / (1 + e * Math.sin(phi))) ** (e / 2);
  const [p1, p2, p0] = [p.lat1 * RAD, p.lat2 * RAD, p.lat0 * RAD];
  const n = (Math.log(m(p1)) - Math.log(m(p2))) / (Math.log(t(p1)) - Math.log(t(p2)));
  const F = m(p1) / (n * t(p1) ** n);
  const rho0 = p.a * F * t(p0) ** n;
  return (lon: number, lat: number): [number, number] => {
    const rho = p.a * F * t(lat * RAD) ** n;
    const theta = n * (lon - p.lon0) * RAD;
    return [p.fe + rho * Math.sin(theta), p.fn + rho0 - rho * Math.cos(theta)];
  };
}

function transverseMercator(lon0: number, south: boolean) {
  const a = 6378137;
  const f = 1 / 298.257223563;
  const k0 = 0.9996;
  const n = f / (2 - f);
  const A = (a / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64);
  const al = [
    n / 2 - (2 * n ** 2) / 3 + (5 * n ** 3) / 16,
    (13 * n ** 2) / 48 - (3 * n ** 3) / 5,
    (61 * n ** 3) / 240,
  ];
  const c = (2 * Math.sqrt(n)) / (1 + n);
  return (lon: number, lat: number): [number, number] => {
    const phi = lat * RAD;
    const dl = (lon - lon0) * RAD;
    const sinh = Math.sinh(Math.atanh(Math.sin(phi)) - c * Math.atanh(c * Math.sin(phi)));
    const xi0 = Math.atan2(sinh, Math.cos(dl));
    const eta0 = Math.atanh(Math.sin(dl) / Math.sqrt(1 + sinh * sinh));
    let xi = xi0;
    let eta = eta0;
    al.forEach((x, k) => {
      const j = 2 * (k + 1);
      xi += x * Math.sin(j * xi0) * Math.cosh(j * eta0);
      eta += x * Math.cos(j * xi0) * Math.sinh(j * eta0);
    });
    return [500000 + k0 * A * eta, (south ? 10_000_000 : 0) + k0 * A * xi];
  };
}

/** A Lambert conformal conic with two standard parallels, as a pack declares it. Degrees and metres. */
export const Projection = z.object({
  kind: z.literal("lambert_conic"),
  /** Ellipsoid: semi-major axis in metres and flattening. */
  a: z.number().positive(),
  f: z.number().positive(),
  lat1: z.number(),
  lat2: z.number(),
  lat0: z.number(),
  lon0: z.number(),
  fe: z.number(),
  fn: z.number(),
});
export type Projection = z.infer<typeof Projection>;

/** WGS84 degrees to metres of the named coordinate system. */
export function crsOf(
  crs: string,
  defined: Readonly<Record<string, Projection>> = {},
): (lon: number, lat: number) => [number, number] {
  const def = defined[crs];
  if (def) return lambertConic(def);
  const utm = /^EPSG:32([67])(\d\d)$/.exec(crs);
  if (utm && Number(utm[2]) >= 1 && Number(utm[2]) <= 60)
    return transverseMercator((Number(utm[2]) - 1) * 6 - 180 + 3, utm[1] === "7");
  throw new Error(
    `ground grid: coordinate system ${crs} is not one this build reads, and no pack defines it`,
  );
}
