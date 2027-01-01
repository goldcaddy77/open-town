// The round map's geometry: where points land, where north is, and when a picture must be drawn again.
import { expect, test } from "bun:test";
import { ROUND_RADIUS_M, radiusFrom } from "../src/config";
import { lensFor, needsDraw, northOn, project, type Shown, wholeTown } from "../src/view";

const look = (e: number, n: number, headingRad = 0, radiusM = 200) => ({ e, n, headingRad, radiusM });
const shown = (over: Partial<Shown> = {}): Shown => ({
  look: look(0, 0),
  whole: false,
  mark: { e: 0, n: 0, headingRad: 0 },
  revision: 1,
  dark: false,
  ...over,
});

test("a point straight ahead lands above the middle, and the rim is the radius away", () => {
  // Facing east: a point 100 m east is straight ahead, a point 200 m east is on the rim.
  const l = lensFor(look(10, 20, Math.PI / 2), 120);
  expect(project(l, 110, 20)[0]).toBeCloseTo(60, 6);
  expect(project(l, 110, 20)[1]).toBeCloseTo(30, 6);
  expect(project(l, 210, 20)[1]).toBeCloseTo(0, 6);
  // A point to the right of an east-facing walker (south of them) lands right of the middle.
  expect(project(l, 10, -80)[0]).toBeCloseTo(90, 6);
});

test("north is up when facing north, and rides the ring where north lies otherwise", () => {
  expect(northOn(lensFor(look(0, 0, 0), 120), 50)[1]).toBeCloseTo(10, 6);
  const [x, y] = northOn(lensFor(look(0, 0, Math.PI / 2), 120), 50);
  // Facing east, north is on the left.
  expect(x).toBeCloseTo(10, 6);
  expect(y).toBeCloseTo(60, 6);
});

test("the whole town fits inside the rim, north up", () => {
  const extent = { minE: -300, maxE: 500, minN: -100, maxN: 400 };
  const l = lensFor(wholeTown(extent), 120);
  for (const [e, n] of [
    [-300, -100],
    [500, 400],
    [-300, 400],
    [500, -100],
  ] as const) {
    const [x, y] = project(l, e, n);
    expect(Math.hypot(x - 60, y - 60)).toBeLessThanOrEqual(60 + 1e-9);
  }
  expect(project(l, 100, 400)[1]).toBeLessThan(project(l, 100, -100)[1]);
});

test("a map that has not moved is not drawn again; a pixel of drift or turn is", () => {
  // 200 m over 60 px is 3.33 m a pixel: three quarters of one is 2.5 m.
  expect(needsDraw(shown(), shown(), 120)).toBe(false);
  expect(needsDraw(shown(), shown({ look: look(2.4, 0) }), 120)).toBe(false);
  expect(needsDraw(shown(), shown({ look: look(2.6, 0) }), 120)).toBe(true);
  expect(needsDraw(shown(), shown({ look: look(0, 0, 0.0124) }), 120)).toBe(false);
  expect(needsDraw(shown(), shown({ look: look(0, 0, 0.0126) }), 120)).toBe(true);
  expect(needsDraw(null, shown(), 120)).toBe(true);
});

test("a turn across north counts as the short way round", () => {
  const a = shown({ look: look(0, 0, 2 * Math.PI - 0.001) });
  const b = shown({ look: look(0, 0, 0.001) });
  expect(needsDraw(a, b, 120)).toBe(false);
});

test("new outlines, another view or a change of light draw again", () => {
  expect(needsDraw(shown(), shown({ revision: 2 }), 120)).toBe(true);
  expect(needsDraw(shown(), shown({ dark: true }), 120)).toBe(true);
  expect(needsDraw(shown(), shown({ whole: true }), 120)).toBe(true);
  expect(needsDraw(shown(), shown({ look: look(0, 0, 0, 300) }), 120)).toBe(true);
});

test("overhead, the mark moving redraws, and the map's own look does not", () => {
  const over = (mark: Shown["mark"]) => shown({ whole: true, look: look(0, 0, 0, 900), mark });
  const at = { e: 0, n: 0, headingRad: 0 };
  expect(needsDraw(over(at), over({ ...at, n: 1 }), 120)).toBe(false);
  expect(needsDraw(over(at), over({ ...at, n: 20 }), 120)).toBe(true);
  expect(needsDraw(over(at), over({ ...at, headingRad: 0.5 }), 120)).toBe(true);
});

test("the radius is 200 m unless the town's setting asks for another within 50 to 500", () => {
  expect(ROUND_RADIUS_M).toBe(200);
  expect(radiusFrom({})).toBe(200);
  expect(radiusFrom({ "minimap.radius_m": 120 })).toBe(120);
  expect(radiusFrom({ "minimap.radius_m": 10 })).toBe(50);
  expect(radiusFrom({ "minimap.radius_m": 5000 })).toBe(500);
  expect(radiusFrom({ "minimap.radius_m": "far" })).toBe(200);
  expect(radiusFrom({ "minimap.radius_m": Number.NaN })).toBe(200);
});
