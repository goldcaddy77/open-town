import { expect, test } from "bun:test";
import type { House } from "@opentown/contracts";
import { buildHouse } from "../src/house/build";
import type { V2 } from "../src/house/frame";
import { litesGrid, parseLites } from "../src/house/parts/window";

// An invented pair in an invented town: 12 by 8 m, front on the north (bearing 0), two homes of 6 m.
// On the front `u` runs west from the east end, so `u` is 12 - x; positions are checked in x and north.
const RING: V2[] = [
  [0, 0],
  [12, 0],
  [12, 8],
  [0, 8],
];
const p = ["seen", "high", null, "own"] as const;
const frames = {
  a: { u0_m: 0, width_m: 6, first_floor_m: 0.5 },
  b: { u0_m: 6, width_m: 6, first_floor_m: 0.5 },
};
const house = (parts: unknown[]): House =>
  ({
    v: 1,
    homes: [
      { home: "a", plan: null, mirror: false, fit: null, exposed: ["front", "back", "left"] },
      { home: "b", plan: null, mirror: false, fit: null, exposed: ["front", "back", "right"] },
    ],
    parts: parts.map((part) => ({ home: "a", part, p })),
    issues: [],
  }) as unknown as House;
const build = (parts: unknown[]) =>
  buildHouse({ ring: RING, bearing_deg: 0, frames, wall_height_m: 5, house: house(parts) })!;

const win = (id: string, u: number, extra: object = {}) => ({
  kind: "window",
  id,
  side: "front",
  u,
  v: 0.9,
  w: 1,
  h: 1.3,
  type: "double_hung",
  ...extra,
});
const bayPart = (form: string, extra: object = {}) => ({
  kind: "bay",
  id: "front.bay",
  side: "front",
  u: 3,
  v: 0.4,
  w: 3,
  h: 2.2,
  depth_m: 0.6,
  form,
  ...extra,
});

/** The bounds of one part's triangles: east, up and north (the mesh stores north negated). */
function bounds(built: ReturnType<typeof build>, at: number) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  let tris = 0;
  built.mesh.tags.forEach((tag, t) => {
    if (tag !== at) return;
    tris++;
    for (let k = 0; k < 3; k++) {
      const o = t * 9 + k * 3;
      const v = [built.mesh.pos[o]!, built.mesh.pos[o + 1]!, -built.mesh.pos[o + 2]!];
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i]!, v[i]!);
        hi[i] = Math.max(hi[i]!, v[i]!);
      }
    }
  });
  return { lo, hi, tris };
}

test("a window's lites are read and laid out", () => {
  expect(parseLites("6/6")).toEqual([6, 6]);
  expect(parseLites("9")).toEqual([9]);
  expect(parseLites("six")).toBeNull();
  expect(litesGrid(6)).toEqual({ cols: 3, rows: 2 });
  expect(litesGrid(1)).toEqual({ cols: 1, rows: 1 });
  const plain = build([win("w", 1)]);
  const lit = build([win("w", 1, { lites: "6/6" })]);
  // A middle rail, then (3 - 1) bars and (2 - 1) rails in each of two sashes: 1 + 2 * (2 + 1) = 7 rects.
  expect(lit.mesh.size - plain.mesh.size).toBe(7 * 2);
  expect(build([win("w", 1, { lites: "six" })]).issues.map((i) => i.code)).toEqual([
    "window_lites_unreadable",
  ]);
});

test("shutters sit outside the trim, one each side, the window's height", () => {
  const plain = build([win("w", 1)]);
  const shut = build([win("w", 1, { shutters: true })]);
  expect(shut.issues).toEqual([]);
  expect(shut.mesh.size - plain.mesh.size).toBe(4);
  const w = bounds(plain, 0);
  const s = bounds(shut, 0);
  // The window is x 10..11 (u 1..2). Shutters are 0.4 of its width (0.4 m) with a 0.03 m gap from the trim.
  expect(w.lo[0]).toBeCloseTo(9.97, 6);
  expect(w.hi[0]).toBeCloseTo(11.03, 6);
  expect(s.lo[0]).toBeCloseTo(10 - 0.03 - 0.4, 6);
  expect(s.hi[0]).toBeCloseTo(11 + 0.03 + 0.4, 6);
  expect(s.lo[1]).toBeCloseTo(w.lo[1]!, 6);
  expect(s.hi[1]).toBeCloseTo(w.hi[1]!, 6);
  expect(s.hi[2]).toBeCloseTo(8.016 + 0.045, 6);
});

test("a described shutter width replaces the default", () => {
  const s = bounds(build([win("w", 1, { shutters: true, shutter_w: 0.3 })]), 0);
  expect(s.lo[0]).toBeCloseTo(10 - 0.03 - 0.3, 6);
  expect(s.hi[0]).toBeCloseTo(11 + 0.03 + 0.3, 6);
});

test("a shutter never reaches over a neighbour window, a door or the home's edge", () => {
  // Windows 0.6 m apart, both shuttered: the gap is shared.
  const two = build([win("a", 1, { shutters: true }), win("b", 2.6, { shutters: true })]);
  expect(two.issues).toEqual([]);
  const a = bounds(two, 0);
  const b = bounds(two, 1);
  // a: x 10..11, b: x 8.4..9.4. a's shutters stay east of b's, and neither crosses into a window.
  expect(a.lo[0]).toBeGreaterThan(b.hi[0]!);
  expect(a.lo[0]).toBeGreaterThanOrEqual(9.4 + 0.03 - 1e-9);
  expect(b.hi[0]).toBeLessThanOrEqual(10 - 0.03 + 1e-9);
  // A neighbour without shutters leaves all the room but the gaps.
  const one = build([win("a", 1, { shutters: true }), win("b", 2.6)]);
  expect(bounds(one, 0).lo[0]).toBeGreaterThanOrEqual(9.4 + 0.03 + 1e-9 - 1e-9 * 2);
  // Too close for any shutter between them: dropped and listed, the outer ones stay.
  const tight = build([win("a", 1, { shutters: true }), win("b", 2.2, { shutters: true })]);
  expect(tight.issues.map((i) => i.code)).toEqual(["shutter_no_room", "shutter_no_room"]);
  expect(bounds(tight, 0).tris).toBe(28 + 2);
  // The end of the home's share (u 6): a window at u 4.9..5.9 is narrowed to the wall that is left.
  const end = build([win("e", 4.9, { shutters: true })]);
  expect(bounds(end, 0).lo[0]).toBeGreaterThanOrEqual(6 - 1e-9);
  const edge = build([win("e", 5, { shutters: true })]);
  expect(edge.issues.map((i) => i.code)).toEqual(["shutter_no_room"]);
});

test("shutters are the same twice in a row", () => {
  const parts = [win("a", 1, { shutters: true, lites: "6/6" }), win("b", 2.6, { shutters: true })];
  const x = build(parts);
  const y = build(parts);
  expect(y.mesh.pos).toEqual(x.mesh.pos);
  expect(y.mesh.tags).toEqual(x.mesh.tags);
  expect(x.mesh.size).toBe(y.mesh.size);
});

test("a light, a number plate and a fixture are built at the size and place they are given", () => {
  const at = { side: "front", u: 4, v: 1.5 };
  const parts = [
    { kind: "light", id: "l", ...at, w: 0.2, h: 0.3 },
    { kind: "number_plate", id: "n", side: "front", u: 5, v: 1.5, w: 0.25, h: 0.12 },
    { kind: "fixture", id: "f", side: "front", u: 2, v: 0.2, w: 0.3, h: 0.4, type: "meter" },
    { kind: "fixture", id: "c", side: "front", u: 1, v: 0, w: 0.8, h: 0.9, type: "condenser" },
  ];
  const built = build(parts);
  expect(built.issues).toEqual([]);
  const light = bounds(built, 0);
  // Housing 5 faces (10) and a lens (2).
  expect(light.tris).toBe(12);
  expect(light.lo[0]).toBeCloseTo(12 - 4.2, 6);
  expect(light.hi[0]).toBeCloseTo(12 - 4, 6);
  expect(light.lo[1]).toBeCloseTo(2, 6);
  expect(light.hi[1]).toBeCloseTo(2.3, 6);
  expect(light.hi[2]).toBeCloseTo(8 + 0.016 + 0.14 + 0.004, 6);
  const plate = bounds(built, 1);
  expect(plate.tris).toBe(4);
  expect(plate.lo[0]).toBeCloseTo(12 - 5.25, 6);
  expect(plate.hi[0]).toBeCloseTo(12 - 5, 6);
  expect(plate.hi[1]! - plate.lo[1]!).toBeCloseTo(0.12, 6);
  const meter = bounds(built, 2);
  expect(meter.tris).toBe(10);
  expect(meter.hi[2]).toBeCloseTo(8 + 0.016 + 0.16, 6);
  const condenser = bounds(built, 3);
  expect(condenser.tris).toBe(10);
  expect(condenser.hi[2]).toBeCloseTo(8 + 0.016 + 0.7, 6);
  expect(condenser.lo[1]).toBeCloseTo(0.5, 6);
  expect(build(parts).mesh.pos).toEqual(built.mesh.pos);
});

test("a bay is built square, canted or round, at its size, the same twice", () => {
  for (const [form, tris] of [
    ["square", 10],
    ["canted", 10],
    ["round", 22],
  ] as const) {
    const built = build([bayPart(form)]);
    expect(built.issues).toEqual([]);
    const b = bounds(built, 0);
    expect(b.tris).toBe(tris);
    // u 3..6 is x 6..9; 0.4 m above a first floor of 0.5, 2.2 m high, 0.6 m out from the wall.
    expect(b.lo[0]).toBeCloseTo(6, 6);
    expect(b.hi[0]).toBeCloseTo(9, 6);
    expect(b.lo[1]).toBeCloseTo(0.9, 6);
    expect(b.hi[1]).toBeCloseTo(3.1, 6);
    expect(b.hi[2]).toBeCloseTo(8.6, 6);
    expect(build([bayPart(form)]).mesh.pos).toEqual(built.mesh.pos);
  }
});

test("a window on a bay sits on the bay's face", () => {
  const onBay = (form: string, u: number, w: number) =>
    build([bayPart(form), win("w", u, { v: 0.6, w, h: 1.2 })]);
  // Square: the face is 0.6 m out; the window's glass is on it, 3.8..4.8 along u (x 7.2..8.2).
  const sq = onBay("square", 3.9, 1);
  expect(sq.issues).toEqual([]);
  const w = bounds(sq, 1);
  expect(w.lo[2]).toBeCloseTo(8.6 + 0.016, 6);
  expect(w.hi[2]).toBeCloseTo(8.6 + 0.016 + 0.045, 6);
  expect(w.lo[0]).toBeCloseTo(12 - 4.9 - 0.0, 1);
  expect(w.tris).toBe(28);
  // Canted: the middle face is 0.6 out and 3 - 2 * 0.6 = 1.8 m wide (u 3.6..5.4).
  const ca = onBay("canted", 4, 1.2);
  expect(ca.issues).toEqual([]);
  const c = bounds(ca, 1);
  expect(c.lo[2]).toBeCloseTo(8.6 + 0.016, 6);
  expect(c.hi[2]).toBeCloseTo(8.6 + 0.016 + 0.045, 6);
  // A window in the angled face sits on that face: out between 0 and 0.6, turned 45 degrees.
  const ang = onBay("canted", 3.1, 0.5);
  expect(ang.issues).toEqual([]);
  const g = bounds(ang, 1);
  expect(g.hi[2]! - g.lo[2]!).toBeGreaterThan(0.3);
  expect(g.hi[2]).toBeLessThan(8.6 + 0.05);
  expect(g.lo[2]).toBeGreaterThan(8);
  // Across the corner of two faces: refused and listed.
  const bad = onBay("canted", 3.4, 1);
  expect(bad.issues.map((i) => i.code)).toEqual(["window_spans_corner"]);
  // Round: every facet is a face; a narrow window on one is drawn on it.
  const rd = onBay("round", 4, 0.4);
  expect(rd.issues).toEqual([]);
  expect(bounds(rd, 1).tris).toBe(28);
  // A window above the bay is on the wall, glass in its plane.
  const above = build([bayPart("square"), win("w", 3.9, { v: 3, w: 1, h: 1 })]);
  expect(bounds(above, 1).hi[2]).toBeCloseTo(8.016 + 0.045, 6);
});

test("an overhanging floor is built at its size, the same twice", () => {
  const part = { kind: "overhang", id: "o", side: "front", u: 2, v: 2.4, w: 4, h: 0.3, depth_m: 0.4 };
  const built = build([part]);
  expect(built.issues).toEqual([]);
  const b = bounds(built, 0);
  expect(b.tris).toBe(10);
  expect(b.lo[0]).toBeCloseTo(12 - 6, 6);
  expect(b.hi[0]).toBeCloseTo(12 - 2, 6);
  expect(b.lo[1]).toBeCloseTo(2.9, 6);
  expect(b.hi[1]).toBeCloseTo(3.2, 6);
  expect(b.hi[2]).toBeCloseTo(8.4, 6);
  expect(build([part]).mesh.pos).toEqual(built.mesh.pos);
});

test("a shutter near a side-wall corner is narrowed, not dropped", () => {
  const near = build([win("w", 6.7, { side: "left", shutters: true })]);
  // 8 m deep: 0.3 m from the corner leaves 0.27 m for a shutter after the gap.
  expect(near.issues).toEqual([]);
  expect(bounds(near, 0).tris).toBe(28 + 4);
});

test("a window on a bay gets no shutters and no issue, and a bayed window is no neighbour", () => {
  const onBay = build([bayPart("square"), win("w", 5, { v: 0.6, h: 1.2, shutters: true })]);
  expect(onBay.issues).toEqual([]);
  const plain = build([bayPart("square"), win("w", 5, { v: 0.6, h: 1.2 })]);
  expect(onBay.mesh.size).toBe(plain.mesh.size);
});

test("shutters run past an extra footprint point on a straight wall and stop at a real jog", () => {
  const withRing = (ring: V2[], parts: unknown[]) =>
    buildHouse({ ring, bearing_deg: 0, frames, wall_height_m: 5, house: house(parts) })!;
  // The window spans u 2.8 to 3.8 (x 9.2 to 8.2); its east shutter reaches toward x 9.5, 0.3 m from the trim.
  const shuttered = [win("w", 2.8, { shutters: true })];
  const east = (b: ReturnType<typeof withRing>) => Math.max(...b.mesh.pos.filter((_, i) => i % 3 === 0));
  const plain = withRing(RING, shuttered);
  // A point on the straight wall, under that shutter, changes nothing.
  const split = withRing([RING[0]!, RING[1]!, RING[2]!, [9.4, 8], RING[3]!], shuttered);
  expect(split.issues).toEqual(plain.issues);
  expect(split.mesh.pos.length).toBe(plain.mesh.pos.length);
  expect(east(split)).toBeCloseTo(east(plain), 6);
  // A real 0.3 m jog at x 9.5 ends the shutter there, and the window itself is still drawn.
  const jog = withRing(
    [
      [0, 0],
      [12, 0],
      [12, 8],
      [9.5, 8],
      [9.5, 8.3],
      [0, 8.3],
    ],
    shuttered,
  );
  expect(jog.issues).toEqual([]);
  expect(jog.mesh.pos.length).toBeGreaterThan(0);
  expect(east(plain)).toBeGreaterThan(9.5);
  expect(east(jog)).toBeLessThanOrEqual(9.5 + 1e-6);
});
