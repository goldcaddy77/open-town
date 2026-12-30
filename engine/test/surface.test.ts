import { expect, test } from "bun:test";
import { patternOf, shellColours, splitAtHeights, surfaceUVs } from "../src/surface";

test("a wall's coordinates run along it and up, in tile repeats", () => {
  // A wall facing north-south, 2 m wide and 1 m high, with a 0.5 by 0.25 m tile: 4 by 4 repeats.
  const pos = [0, 0, 0, 2, 0, 0, 2, 1, 0];
  const uv = surfaceUVs(pos, 0.5, 0.25);
  expect(Array.from(uv)).toEqual([0, 0, 4, 0, 4, 4]);
});

test("a flat face takes east and north", () => {
  const pos = [0, 1, 0, 0, 1, 1, 1, 1, 0];
  const uv = surfaceUVs(pos, 0.5, 0.5);
  expect(Array.from(uv)).toEqual([0, 0, 0, 2, 2, 0]);
});

test("a turned wall repeats at true metres along itself", () => {
  // A wall at 45 degrees, 2 m of run in x and z each: its length is 2*sqrt(2) m.
  const pos = [0, 0, 0, 2, 0, 2, 2, 1, 2];
  const uv = surfaceUVs(pos, 1, 1);
  expect(uv[2]!).toBeCloseTo(2 * Math.SQRT2, 6);
});

test("neighbouring triangles of one wall agree whichever way they are wound", () => {
  const a = surfaceUVs([0, 0, 0, 2, 0, 0, 2, 1, 0], 1, 1);
  const b = surfaceUVs([0, 0, 0, 2, 1, 0, 2, 0, 0], 1, 1);
  expect(a[2]!).toBe(b[4]!);
});

test("each kind of part takes its own pattern", () => {
  expect(patternOf("roof")).toBe("asphalt_shingle");
  expect(patternOf("chimney")).toBe("brick");
  expect(patternOf("window")).toBe("plain");
  expect(patternOf("wall")).toBe("stucco");
});

test("a shell darkens at the foot and under the eave, and nowhere else", () => {
  const c = shellColours([0, 0, 0, 0, 1.5, 0, 0, 2.9, 0, 0, 3, 0], [1, 1, 1], 0, 3);
  expect(c[0]!).toBeLessThan(1);
  expect(c[3]!).toBe(1);
  expect(c[9]!).toBeLessThan(c[3]!);
});

test("a gable wall keeps full brightness above its base band", () => {
  // A 10 m wide wall 5.5 m to the eave, with a gable peak at 7.5 m.
  const wall = [
    0, 0, 0, 10, 0, 0, 10, 5.5, 0, 0, 0, 0, 10, 5.5, 0, 0, 5.5, 0, 0, 5.5, 0, 10, 5.5, 0, 5, 7.5, 0,
  ];
  const pos = splitAtHeights(wall, [0.4, 4.9]);
  const c = shellColours(pos, [1, 1, 1], 0, 5.5);
  const at = (y: number) => {
    for (let i = 0; i < pos.length; i += 3) if (Math.abs(pos[i + 1]! - y) < 1e-4) return c[i]!;
    return NaN;
  };
  expect(at(0)).toBeLessThan(1);
  expect(at(0.4)).toBeCloseTo(1, 5);
  expect(at(4.9)).toBeCloseTo(1, 5);
  // The wall rises to a gable: no level eave runs along it, so no eave band.
  expect(at(5.5)).toBeCloseTo(1, 5);
  expect(at(7.5)).toBeCloseTo(1, 5);
});

test("a sloped roof's courses run along its eave, whichever way the ridge runs", () => {
  // A 6:12 slope falling to the south and one falling to the east: u grows along the eave in both.
  const south = surfaceUVs([0, 0, 0, 4, 0, 0, 4, 1, -2], 1, 1);
  const east = surfaceUVs([0, 0, 0, 0, 0, 4, 2, 1, 4], 1, 1);
  expect(south[2]! - south[0]!).toBeCloseTo(4, 6);
  expect(Math.abs(east[2]! - east[0]!)).toBeCloseTo(4, 6);
});

test("a gable end takes no flat band of eave shade", () => {
  // A wall at x = 0: 4 m of eave height, a ridge of 5.5 m, triangulated with diagonals as a clipped gable is.
  const w = [0, 0, -4, 0, 0, 0, 0, 5.5, 0, 0, 0, -4, 0, 5.5, 0, 0, 7.5, -4];
  const pos = splitAtHeights(w, [0.4, 3.4]);
  const col = shellColours(pos, [1, 1, 1], 0, 4);
  const ks = new Set<number>();
  for (let i = 0; i < pos.length; i += 3) if (pos[i + 1]! > 1) ks.add(Number(col[i]!.toFixed(4)));
  expect(ks.size).toBe(1);
  // A plain wall under the same eave is still shaded near the top.
  const plain = splitAtHeights([0, 0, 0, 5, 0, 0, 5, 4, 0], [3.4]);
  const c2 = shellColours(plain, [1, 1, 1], 0, 4);
  expect(Math.min(...Array.from(c2))).toBeLessThan(0.7);
});

test("a triangle with a vertex on the cut plane splits into two, with no stray points", () => {
  const out = splitAtHeights([0, 1, 0, 1, 2, 0, 0.5, 0, 0], [1]);
  expect(out.length).toBe(18);
  for (const v of out) expect(Number.isFinite(v)).toBe(true);
  for (let i = 1; i < out.length; i += 3) expect(out[i]).toBeGreaterThanOrEqual(0);
});
