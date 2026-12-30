import { expect, test } from "bun:test";
import { crsOf, GroundGrid, packNodes, unpackNodes } from "./ground";

test("packed nodes come back exactly, including steps that wrap a 16-bit residual", () => {
  const cols = 7;
  const rows = 5;
  const v = new Int16Array(cols * rows);
  for (let k = 0; k < v.length; k++) v[k] = Math.round(Math.sin(k) * 3000) + (k % 11 === 0 ? 32000 : 0);
  v[3] = -32767;
  v[4] = 32767;
  expect([...unpackNodes(packNodes(v, cols, rows), cols, rows)]).toEqual([...v]);
});

test("the middle of a UTM zone is at its false easting, and a zone's south has its false northing", () => {
  const [x, y] = crsOf("EPSG:32760")(177, -41);
  expect(x).toBeCloseTo(500000, 3);
  expect(y).toBeGreaterThan(5_000_000);
  expect(crsOf("EPSG:32633")(15, 0)[0]).toBeCloseTo(500000, 3);
  expect(crsOf("EPSG:32633")(15, 0)[1]).toBeCloseTo(0, 3);
});

test("a conic a pack defines puts its origin at its false easting and northing, and is refused undefined", () => {
  const def = {
    kind: "lambert_conic" as const,
    a: 6378137,
    f: 1 / 298.257222101,
    lat1: -40,
    lat2: -42,
    lat0: -41,
    lon0: 175,
    fe: 100000,
    fn: 200000,
  };
  const [x, y] = crsOf("EPSG:1", { "EPSG:1": def })(175, -41);
  expect(x).toBeCloseTo(100000, 3);
  expect(y).toBeCloseTo(200000, 3);
  // A degree north is about 111 km further north.
  expect(crsOf("EPSG:1", { "EPSG:1": def })(175, -40)[1] - 200000).toBeGreaterThan(110000);
  expect(() => crsOf("EPSG:1")).toThrow();
});

test("a coordinate system this build does not read is refused", () => {
  expect(() => crsOf("EPSG:4326")).toThrow();
});

test("a grid is sampled bilinear between cell centres, and a hole is filled from the corners that have data", () => {
  const meta = {
    v: 1 as const,
    crs: "EPSG:32633",
    west: 0,
    south: 0,
    cell_m: 1,
    cols: 3,
    rows: 3,
    unit_m: 0.01,
    offset_m: 0,
    nodata: -32768,
    source: "s",
    as_of: "2026-01-01",
  };
  // Rows from the north: the east column rises 1 m a cell.
  const v = Int16Array.from([0, 100, 200, 0, 100, 200, 0, 100, 200]);
  const g = new GroundGrid(meta, v, (x, y) => [x, y]);
  expect(g.atXY(1.5, 1.5)).toBeCloseTo(1, 9);
  expect(g.atXY(2, 1)).toBeCloseTo(1.5, 9);
  expect(g.atXY(-1, 1)).toBeNull();
  v[4] = -32768;
  expect(new GroundGrid(meta, v, (x, y) => [x, y]).atXY(1.5, 1.5)).not.toBeNull();
});
