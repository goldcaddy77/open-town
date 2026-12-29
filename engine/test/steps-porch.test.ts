import { expect, test } from "bun:test";
import type { House } from "@opentown/contracts";
import { buildHouse } from "../src/house/build";
import type { V2 } from "../src/house/frame";
import { postCentres, roofTop } from "../src/house/parts/porch";
import { stairLayout } from "../src/house/parts/steps";

// One detached home in an invented town: 10 by 8 m, front on the north (bearing 0).
const RING: V2[] = [
  [0, 0],
  [10, 0],
  [10, 8],
  [0, 8],
];
const p = ["seen", "high", null, "own"] as const;
const home = { home: "a", plan: null, mirror: false, fit: null, exposed: ["front", "back", "left", "right"] };
const frames = { a: { u0_m: 0, width_m: 10, first_floor_m: 0.8 } };
const make = (parts: { part: Record<string, unknown> }[]) =>
  ({ v: 1, homes: [home], parts: parts.map((x) => ({ ...x, p })), issues: [] }) as unknown as House;
const run = (parts: { part: Record<string, unknown> }[]) =>
  buildHouse({ ring: RING, bearing_deg: 0, frames, wall_height_m: 5, house: make(parts) })!;
const steps = (o: Record<string, unknown> = {}) => ({
  part: { kind: "steps", id: "front.steps", side: "front", u: 4, v: 0, w: 1.2, h: 1, rise_m: 0.8, ...o },
});
const door = (o: Record<string, unknown> = {}) => ({
  part: { kind: "door", id: "front.door", side: "front", u: 4.1, v: 0, w: 1, h: 2.1, type: "panel", ...o },
});
const EXPECT_RIGHT_BOTH = 720;
const EXPECT_PORCH = 876;
const EXPECT_DECK = 1116;
const EXPECT_ENCLOSED = 102;
const box = (m: { pos: number[] }) => {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.pos.length; i += 3)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k]!, m.pos[i + k]!);
      hi[k] = Math.max(hi[k]!, m.pos[i + k]!);
    }
  return { lo, hi };
};

test("a straight run ends where its treads say, and drops the stated rise", () => {
  const l = stairLayout(1.2, 0.8, "straight", 0, 0.8);
  expect(l.risers).toBe(5);
  expect(l.all.length).toBe(4);
  expect(l.end[1]).toBeCloseTo(4 * 0.28, 9);
  expect(l.all.at(-1)!.top).toBeCloseTo(0.8 / 5, 9);
});

test("a turning run ends beside its landing, on the side it turns to", () => {
  for (const run of ["left", "right"] as const) {
    const l = stairLayout(1.2, 1.2, run, 0, 1.2);
    const s = run === "left" ? -1 : 1;
    // 7 risers, 6 treads: 3 out, a landing, 2 across.
    expect(l.risers).toBe(7);
    expect(l.all.length).toBe(6);
    expect(l.end[0]).toBeCloseTo(s * (0.6 + 2 * 0.28), 9);
    expect(l.end[1]).toBeCloseTo(3 * 0.28 + 0.6, 9);
    expect(l.all.at(-1)!.top).toBeCloseTo(1.2 / 7, 9);
  }
});

test("built turning steps reach the end the layout gives, in the world", () => {
  const b = run([steps({ run: "left", rise_m: 1.2, v: 0 })]);
  const l = stairLayout(1.2, 1.2, "left", 0, 0.8);
  const { lo, hi } = box(b.mesh);
  // Front is the north wall (y = 8): out is north; the viewer faces south, so left is east. Mesh z is -north.
  expect(-lo[2]!).toBeCloseTo(8 + l.end[1] + 0.6, 6);
  // The top tread is one riser under the door's floor; the run reaches 0.6 + 2 treads east of the stair's centre (u 4.6).
  expect(hi[1]).toBeCloseTo(0.8 - 1.2 / 7, 6);
  // u runs from the viewer's left, which is east here, so u 4.6 (the stair's centre) is x 5.4 and left (east) is x growing.
  expect(hi[0]! - 5.4).toBeCloseTo(0.6 + 2 * 0.28, 6);
  expect(5.4 - lo[0]!).toBeCloseTo(0.6, 6);
});

test("steps in front of the door they serve are kept; steps that cover a door are dropped and listed", () => {
  const ok = run([door(), steps()]);
  expect(ok.issues).toEqual([]);
  expect(ok.mesh.size).toBeGreaterThan(0);
  // A garage door whose sill is below the steps' top, on the same stretch of wall.
  const garage = {
    part: { kind: "garage_door", id: "front.garage", side: "front", u: 4, v: -0.5, w: 2, h: 2.1, panels: 4 },
  };
  const bad = run([garage, steps()]);
  expect(bad.issues.map((i) => i.code)).toEqual(["steps_cover_door"]);
});

test("steps beside a door, not across it, are not dropped", () => {
  const b = run([door({ u: 1 }), steps({ u: 5 })]);
  expect(b.issues).toEqual([]);
});

test("steps build the same twice, with a stated size and triangle count", () => {
  const parts = [steps({ run: "right", rise_m: 1.2, railing: "both", landing_m: 0.9 })];
  const a = run(parts);
  const b = run(parts);
  expect(a.mesh.pos).toEqual(b.mesh.pos);
  expect(a.mesh.size).toBe(b.mesh.size);
  // 2 landing/platform and treads: 7 boxes of 12 triangles, plus rails and posts (12 each).
  expect(a.mesh.size % 12).toBe(0);
  expect(a.mesh.size).toBeGreaterThan(7 * 12);
  const { lo, hi } = box(a.mesh);
  // The platform's rail stands 0.9 m over its floor, and is 0.06 m thick.
  expect(hi[1]).toBeCloseTo(0.8 + 0.9 + 0.03, 6);
  expect(lo[1]).toBeCloseTo(0.8 - 1.2, 6);
  // 3 treads out, the landing's depth, then 0.045 of post past the turn's far edge is inside it: it stops at the landing.
  expect(-lo[2]!).toBeCloseTo(8 + 0.9 + 3 * 0.28 + 1.2, 6);
  expect(a.mesh.size).toBe(EXPECT_RIGHT_BOTH);
});

test("a turning stair's railings never stand across the landing's exit", () => {
  const parts = [steps({ run: "right", rise_m: 1.2, railing: "both" })];
  const m = run(parts).mesh;
  // Right turn: the exit is the +0.6 edge, which on the north-facing front is x = 5.4 - 0.6 = 4.8 from z 8.84..10.04.
  // No vertex of any rail or post may lie strictly inside the opening above the landing.
  const l = stairLayout(1.2, 1.2, "right", 0, 0.8);
  const landTop = l.turn!.top;
  for (let i = 0; i < m.pos.length; i += 3) {
    const [x, y, z] = [m.pos[i]!, m.pos[i + 1]!, -m.pos[i + 2]!];
    const inOpening =
      Math.abs(x - 5.4 + 0.6) < 0.2 && z > 8 + l.turn!.z[0] + 0.1 && z < 8 + l.turn!.z[1] - 0.1;
    if (y > landTop + 0.02 && inOpening) throw new Error(`rail inside the exit at ${x},${y},${z}`);
  }
});

test("a single riser still has a tread, and so do two", () => {
  const one = stairLayout(1, 0.15, "straight", 0, 0.15);
  expect(one.risers).toBe(1);
  expect(one.all.length).toBe(1);
  expect(one.all[0]!.top).toBeCloseTo(0.15, 9);
  const b = run([steps({ rise_m: 0.15, v: 0 })]);
  expect(b.mesh.size).toBe(12);
  // Two risers: one tread, and a rail that still slopes along it.
  const two = run([steps({ rise_m: 0.3, railing: "left" })]);
  expect(two.mesh.size).toBe(12 + 3 * 12);
});

test("steps are dropped over a door whose head is below the top tread", () => {
  const garage = {
    part: {
      kind: "garage_door",
      id: "front.garage",
      side: "front",
      u: 4,
      v: -2.9,
      w: 2.1,
      h: 2.1,
      panels: 4,
    },
  };
  const b = run([garage, steps({ rise_m: 2.9, w: 1.2, u: 4.4 })]);
  expect(b.issues.map((i) => i.code)).toEqual(["steps_cover_door"]);
});

test("a deck's railing stands on its floor", () => {
  const deck = {
    part: {
      kind: "deck",
      id: "back.deck",
      side: "back",
      u: 2,
      v: 0,
      w: 5,
      h: 0.9,
      depth_m: 3,
      posts: 2,
      railing: true,
    },
  };
  const m = run([deck]).mesh;
  // Railing end posts reach the floor's top, not above it.
  const ys = new Set<number>();
  for (let i = 1; i < m.pos.length; i += 3) ys.add(Math.round(m.pos[i]! * 1e6) / 1e6);
  expect(ys.has(0.8)).toBe(true);
});

test("a wide gable porch keeps its roof above the floor, and an enclosed one is glazed to the ridge", () => {
  const wide = porch({ u: 0, w: 10, roof_form: "gable", enclosed: true, posts: 3 });
  const b = run([wide]);
  expect(b.issues).toEqual([]);
  const { lo, hi } = box(b.mesh);
  expect(hi[1]).toBeCloseTo(0.8 + 2.6, 6);
  expect(lo[1]).toBeGreaterThanOrEqual(0.8 - 0.15 - 1e-9);
  // No roof or glass point falls below the floor.
  for (let i = 1; i < b.mesh.pos.length; i += 3)
    expect(b.mesh.pos[i]!).toBeGreaterThanOrEqual(0.8 - 0.15 - 1e-9);
  // Two flat halves of the front glazing: ridge height is the highest point under the roof.
  expect(roofTop("gable", 3.4, 5, 0, 5, 2.6)).toBeGreaterThan(0.8 + 1);
  const front = run([porch({ roof_form: "gable", enclosed: true, posts: 0 })]);
  const flat = run([porch({ roof_form: "flat", enclosed: true, posts: 0 })]);
  // The gable splits the front glazing in two: one more quad, two triangles, and a longer roof (two boxes of 12).
  expect(front.mesh.size - flat.mesh.size).toBe(2 + 12);
});

test("porch posts are evenly spaced, inside the porch", () => {
  const xs = postCentres(4, 4);
  expect(xs[0]).toBeCloseTo(-2 + 0.07, 9);
  expect(xs[3]).toBeCloseTo(2 - 0.07, 9);
  const gaps = xs.slice(1).map((x, i) => x - xs[i]!);
  for (const g of gaps) expect(g).toBeCloseTo(gaps[0]!, 9);
  expect(postCentres(4, 1)).toEqual([0]);
  expect(postCentres(4, 0)).toEqual([]);
});

const porch = (o: Record<string, unknown> = {}) => ({
  part: {
    kind: "porch",
    id: "front.porch",
    side: "front",
    u: 3,
    v: 0,
    w: 4,
    h: 2.6,
    depth_m: 2,
    posts: 3,
    roof_form: "shed",
    ...o,
  },
});

test("a porch roof meets the wall at its stated height", () => {
  for (const form of ["shed", "flat", "gable"]) {
    expect(roofTop(form, 3.4, 0, 0)).toBeCloseTo(3.4, 9);
  }
  expect(roofTop("shed", 3.4, 0, 2)).toBeLessThan(3.4);
  for (const form of ["shed", "flat", "gable"]) {
    const b = run([porch({ roof_form: form })]);
    expect(b.issues).toEqual([]);
    // Floor 0.8 + h 2.6: the highest point of the roof is the wall height.
    expect(box(b.mesh).hi[1]).toBeCloseTo(3.4, 6);
  }
});

test("a porch with a roof form not drawn yet has no roof and says so", () => {
  const b = run([porch({ roof_form: "hip" })]);
  expect(b.issues.map((i) => i.code)).toEqual(["porch_roof_form_unsupported"]);
  expect(box(b.mesh).hi[1]).toBeLessThan(3.4 - 1);
});

test("porch and deck build the same twice, within their stated size", () => {
  const deck = {
    part: {
      kind: "deck",
      id: "back.deck",
      side: "back",
      u: 2,
      v: 0,
      w: 5,
      h: 0.9,
      depth_m: 3,
      posts: 3,
      railing: true,
      skirt: true,
    },
  };
  const cases = [[porch({ railing: true, skirt: true })], [deck], [porch({ enclosed: true })]];
  const sizes = [EXPECT_PORCH, EXPECT_DECK, EXPECT_ENCLOSED];
  for (const parts of cases) {
    const a = run(parts);
    const b = run(parts);
    expect(a.issues).toEqual([]);
    expect(a.mesh.pos).toEqual(b.mesh.pos);
    expect(a.mesh.size).toBe(sizes.shift()!);
  }
  const d = box(run([deck]).mesh);
  // Back wall is y = 0: the deck reaches 3 m further south, and its railing stands 0.9 m over the floor.
  expect(d.hi[2]).toBeCloseTo(3, 6);
  expect(d.hi[1]).toBeCloseTo(0.8 + 0.9 + 0.03, 6);
  expect(d.hi[0]! - d.lo[0]!).toBeCloseTo(5, 6);
});

test("a front porch is 4 m wide and 2 m deep as stated", () => {
  const b = box(run([porch({ roof_form: "flat", railing: false, posts: 2 })]).mesh);
  // Floor spans u 3..7 and 2 m out of the north wall at y = 8; the roof overhangs 0.1 and 0.15.
  // u 3..7 on the north wall runs east to west: x 3..7 counted from the east end at 10.
  expect(b.lo[0]).toBeCloseTo(10 - 7 - 0.1, 6);
  expect(b.hi[0]).toBeCloseTo(10 - 3 + 0.1, 6);
  expect(-b.lo[2]!).toBeCloseTo(8 + 2 + 0.15, 6);
});

test("a turning stair asked for its inner hand only has no rail on the far edge of the landing", () => {
  const count = (railing: string) => run([steps({ run: "left", rise_m: 1.2, railing })]).mesh.size;
  // Left turn: the far edge lies on the right hand going up, so a left-only stair has less than a right-only one.
  expect(count("left")).toBeLessThan(count("right"));
  expect(count("none")).toBeLessThan(count("left"));
});
