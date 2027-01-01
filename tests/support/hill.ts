// An invented hill for the invented town: a pack folder with `data/ground/hill.json` and `hill.i16`, in the
// town's own working coordinate system. The land rises to the east and north and swells into a low hill.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crsOf, type GroundMeta, projector } from "@opentown/contracts";

export const HILL_ORIGIN = { lon: 174.7805, lat: -41.2905, h_m: 0 };
export const HILL_CRS = "EPSG:32760";
const SIZE = 1000;

const centre = () => crsOf(HILL_CRS)(HILL_ORIGIN.lon, HILL_ORIGIN.lat);

/** The land's true height at a point, in metres of the grid's coordinate system. */
export function hillAt(x: number, y: number): number {
  const [cx, cy] = centre();
  const dx = x - cx;
  const dy = y - cy;
  return 18 + 0.05 * dx + 0.02 * dy + 5 * Math.exp(-(dx * dx + dy * dy) / (2 * 150 * 150));
}

const smooth = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

/** One scan node's noise on a 2 m lattice, up to 4 cm, the same every time. */
const nodeNoise = (i: number, j: number) => {
  const x = Math.sin(i * 12.9898 + j * 78.233) * 43758.5453;
  return 0.04 * (2 * (x - Math.floor(x)) - 1);
};

/**
 * The hill made harder, as a real scan is: 3 to 5 cm of noise on the 2 m lattice, a bank 2 m high along the south
 * side of the crowned lane west of its end, and a mound inside the big pond so the land there is higher than its low shore.
 */
export function hardHillAt(x: number, y: number): number {
  const [cx, cy] = centre();
  const [dx, dy] = [x - cx, y - cy];
  const [i, j] = [Math.floor(dx / 2), Math.floor(dy / 2)];
  const [u, v] = [dx / 2 - i, dy / 2 - j];
  const noise =
    nodeNoise(i, j) * (1 - u) * (1 - v) +
    nodeNoise(i + 1, j) * u * (1 - v) +
    nodeNoise(i, j + 1) * (1 - u) * v +
    nodeNoise(i + 1, j + 1) * u * v;
  const bank = -2 * smooth((-dy - 92) / 4) * smooth((80 - dx) / 20);
  const mound = 1.2 * Math.exp(-((dx - 60) ** 2 + (dy - 150) ** 2) / (2 * 40 * 40));
  return hillAt(x, y) + noise + bank + mound;
}

export function hillMeta(): GroundMeta {
  const [cx, cy] = centre();
  return {
    v: 1,
    crs: HILL_CRS,
    west: cx - SIZE / 2,
    south: cy - SIZE / 2,
    cell_m: 1,
    cols: SIZE,
    rows: SIZE,
    unit_m: 0.01,
    offset_m: 0,
    nodata: -32768,
    source: "hill-scan",
    as_of: "2026-01-01",
  };
}

/** Writes a pack folder holding the hill, as a person would hand one in. */
export function writeHillPack(
  dir: string,
  heightAt: (x: number, y: number) => number = hillAt,
  /** Settings the pack carries, and the precedence that makes them win over the town's own. */
  extra?: { settings: Record<string, unknown>; precedence: number },
): void {
  const m = hillMeta();
  const folder = join(dir, "data", "ground");
  mkdirSync(folder, { recursive: true });
  const bytes = Buffer.alloc(m.cols * m.rows * 2);
  for (let r = 0; r < m.rows; r++)
    for (let c = 0; c < m.cols; c++) {
      const x = m.west + (c + 0.5) * m.cell_m;
      const y = m.south + (m.rows - r - 0.5) * m.cell_m;
      bytes.writeInt16LE(Math.round(heightAt(x, y) / m.unit_m), (r * m.cols + c) * 2);
    }
  writeFileSync(join(folder, "hill.i16"), bytes);
  writeFileSync(join(folder, "hill.json"), JSON.stringify(m));
  writeFileSync(
    join(dir, "pack.json"),
    JSON.stringify({
      name: "zz-hill",
      version: "1.0.0",
      kind: "layer",
      title: "A hill (invented)",
      applies_to: { towns: "*" },
      licenses: [],
      sources: [],
      layers: [],
      ...(extra ?? {}),
    }),
  );
}

export const hillFrame = () => projector(HILL_ORIGIN);
