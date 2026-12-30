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
export function writeHillPack(dir: string): void {
  const m = hillMeta();
  const folder = join(dir, "data", "ground");
  mkdirSync(folder, { recursive: true });
  const bytes = Buffer.alloc(m.cols * m.rows * 2);
  for (let r = 0; r < m.rows; r++)
    for (let c = 0; c < m.cols; c++) {
      const x = m.west + (c + 0.5) * m.cell_m;
      const y = m.south + (m.rows - r - 0.5) * m.cell_m;
      bytes.writeInt16LE(Math.round(hillAt(x, y) / m.unit_m), (r * m.cols + c) * 2);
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
    }),
  );
}

export const hillFrame = () => projector(HILL_ORIGIN);
