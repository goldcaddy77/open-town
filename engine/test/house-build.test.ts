import { expect, test } from "bun:test";
import type { House } from "@opentown/contracts";
import { BLANK, buildShells, WALL } from "../oc/building-geometry.mjs";
import { buildHouse, onSide } from "../src/house/build";
import type { V2 } from "../src/house/frame";
import { buildingSolid } from "../src/recipes/building-form";

// A semi-detached pair in an invented town: 12 by 8 m, front on the north (bearing 0), two homes of 6 m.
const RING: V2[] = [
  [0, 0],
  [12, 0],
  [12, 8],
  [0, 8],
];
const p = ["seen", "high", null, "own"] as const;
const win = (id: string, side: "front" | "back" | "left" | "right", u: number) => ({
  part: {
    kind: "window" as const,
    id,
    side,
    u,
    v: 0.9,
    w: 1,
    h: 1.3,
    type: "double_hung",
    units: 1,
    trim: true,
    sill: true,
    shutters: false,
    finish: "trim" as const,
  },
  p,
});
const described = (side: "front" | "back" | "left" | "right") => ({
  part: { kind: "side" as const, id: `${side}.s`, side, described: true },
  p,
});
const house = (parts: unknown[]): House =>
  ({
    v: 1,
    homes: [
      { home: "a", plan: null, mirror: false, fit: null, exposed: ["front", "back", "left"] },
      { home: "b", plan: null, mirror: false, fit: null, exposed: ["front", "back", "right"] },
    ],
    parts,
    issues: [],
  }) as House;
// `u` runs from the street's left (east, facing south): `a` is the east half, so u0 = 0, and it owns the left side.
const frames = {
  a: { u0_m: 0, width_m: 6, first_floor_m: 0.5 },
  b: { u0_m: 6, width_m: 6, first_floor_m: 0.5 },
};

test("a home's window is never placed on its neighbour's wall", () => {
  const built = buildHouse({
    ring: RING,
    bearing_deg: 0,
    frames,
    wall_height_m: 5,
    house: house([
      { ...win("a.ok", "front", 1), home: "a" },
      { ...win("a.far", "front", 7), home: "a" },
      { ...win("a.party", "right", 1), home: "a" },
      { ...win("b.ok", "front", 8), home: "b" },
    ]),
  })!;
  expect(built.issues.map((i) => [i.code, i.id])).toEqual([
    ["part_outside_home", "a.far"],
    ["part_on_party_wall", "a.party"],
  ]);
  // Two windows drawn: each is four raised trim strips and a sill with their outer edge, and glass in three shaded parts: 28 triangles.
  expect(built.mesh.size).toBe(2 * 28);
});

test("a part with no home goes to the home whose share it is in", () => {
  const built = buildHouse({
    ring: RING,
    bearing_deg: 0,
    frames,
    wall_height_m: 5,
    house: house([win("w", "front", 7)]),
  })!;
  expect(built.issues).toEqual([]);
  expect(built.mesh.size).toBe(28);
});

test("an un-homed part on a side goes to the home at that end", () => {
  const built = buildHouse({
    ring: RING,
    bearing_deg: 0,
    frames,
    wall_height_m: 5,
    house: house([win("l", "left", 1), win("r", "right", 1)]),
  })!;
  // Left belongs to a (exposes left); right to b (exposes right): neither is on a party wall.
  expect(built.issues).toEqual([]);
  expect(built.mesh.size).toBe(56);
});

test("a published house carries each home's box, so it needs no form.frame", () => {
  const h = house([{ ...win("b.hi", "front", 8), home: "b" }]);
  h.homes[0]!.frame = { u0_m: 0, width_m: 6, first_floor_m: 0.6 };
  h.homes[1]!.frame = { u0_m: 6, width_m: 6, first_floor_m: 0.6 };
  const built = buildHouse({ ring: RING, bearing_deg: 0, wall_height_m: 5, house: h })!;
  const ys = built.mesh.pos.filter((_, i) => i % 3 === 1);
  // v = 0.9 above a first floor of 0.6, less the sill below it.
  expect(Math.max(...ys)).toBeCloseTo(0.6 + 0.9 + 1.3, 6);
  const bad = house([{ ...win("a.far", "front", 7), home: "a" }]);
  const spans = buildHouse({
    ring: RING,
    bearing_deg: 0,
    wall_height_m: 5,
    foundation_m: 0.6,
    spans: [
      [0.5, 1],
      [0, 0.5],
    ],
    house: bad,
  })!;
  expect(spans.issues.map((i) => i.code)).toEqual(["part_outside_home"]);
});

test("a wall part covers only its own home's share", () => {
  const wallOf = (home: string) => ({
    part: {
      kind: "wall" as const,
      id: `${home}.wall`,
      side: "front" as const,
      material: "clapboard",
      finish: "wall" as const,
    },
    p,
    home,
  });
  const built = buildHouse({
    ring: RING,
    bearing_deg: 0,
    frames,
    wall_height_m: 5,
    house: house([wallOf("a")]),
  })!;
  // A wall is its shaded base strip and the rest.
  expect(built.mesh.size).toBe(4);
  // East half of a north-facing front: x from 6 to 12.
  const xs = built.mesh.pos.filter((_, i) => i % 3 === 0);
  expect(Math.min(...xs)).toBeCloseTo(6, 6);
  expect(Math.max(...xs)).toBeCloseTo(12, 6);
});

test("one described side and three undescribed ones build together", () => {
  const h = house([
    { ...described("back"), home: "a" },
    { ...described("back"), home: "b" },
    { ...win("a.b1", "back", 7), home: "a" },
  ]);
  const built = buildHouse({ ring: RING, bearing_deg: 0, frames, wall_height_m: 5, house: h })!;
  expect(built.blank).toEqual(["back"]);
  expect(built.issues).toEqual([]);

  const model = buildingSolid({
    ring: [...RING, RING[0]!],
    eave_m: 5,
    top_m: 7,
    roof: "gable",
    ridge_bearing_deg: null,
  });
  const shells = buildShells([
    {
      row: 0,
      model,
      building: true,
      modern: false,
      doors: [],
      forceBlank: (pts: readonly (readonly number[])[]) =>
        built.blank.some((s) => onSide(built.frame, s, pts)),
    },
  ]);
  const plain = buildShells([{ row: 0, model, building: true, modern: false, doors: [] }]);
  // The shell with no description is what it was; the described one differs only by blank walls.
  expect(shells.surfaces.length).toBe(plain.surfaces.length);
  const range = shells.rows.get(0)!;
  // The carried vertices are (x, up, -north); the back wall is at north = 0.
  const onBack = (t: number) => [0, 1, 2].every((j) => -shells.vertices[t * 18 + j * 6 + 2]! < 0.1);
  let blankBack = 0;
  let changedElsewhere = 0;
  for (let t = range.start; t < range.end; t++) {
    if (onBack(t) && shells.surfaces[t] === BLANK) blankBack++;
    if (!onBack(t) && shells.surfaces[t] !== plain.surfaces[t]) changedElsewhere++;
  }
  expect(blankBack).toBeGreaterThan(0);
  expect(changedElsewhere).toBe(0);
  expect([...plain.surfaces].some((s) => s === WALL)).toBe(true);
});

test("a home with no house value has no blank sides and no parts", () => {
  expect(buildHouse({ ring: RING, bearing_deg: 0, wall_height_m: 5, house: undefined })).toBeNull();
});

test("frames[home].exposed applies when the house omits it", () => {
  const h = house([{ ...win("a.party", "right", 1), home: "a" }]);
  for (const x of h.homes) delete (x as { exposed?: unknown }).exposed;
  const built = buildHouse({
    ring: RING,
    bearing_deg: 0,
    wall_height_m: 5,
    frames: {
      a: { ...frames.a, exposed: ["front", "back", "left"] },
      b: { ...frames.b, exposed: ["front", "back", "right"] },
    },
    house: h,
  })!;
  expect(built.issues.map((i) => i.code)).toEqual(["part_on_party_wall"]);
  expect(built.mesh.size).toBe(0);
});

test("a wall part leaves the occluded inner returns of a front recess bare", () => {
  const ring: V2[] = [
    [0, 0],
    [12, 0],
    [12, 8],
    [8, 8],
    [8, 5],
    [4, 5],
    [4, 8],
    [0, 8],
  ];
  const wallPart = (side: "left" | "right") => ({
    part: { kind: "wall" as const, id: `w.${side}`, side, material: "clapboard", finish: "wall" as const },
    p,
  });
  const run = (side: "left" | "right") =>
    buildHouse({ ring, bearing_deg: 0, wall_height_m: 5, house: house([wallPart(side)]) })!.mesh.size;
  // Only the outer end wall is covered, not the recess returns (one rect each side).
  expect(run("left")).toBe(4);
  expect(run("right")).toBe(4);
});

// An L-shaped pair: b's half (x 0..6) has a wing out to y = 8; a's half (x 6..12) stops at y = 5.
const L_RING: V2[] = [
  [0, 0],
  [12, 0],
  [12, 5],
  [6, 5],
  [6, 8],
  [0, 8],
];
const lHouse = (parts: unknown[]) =>
  buildHouse({ ring: L_RING, bearing_deg: 0, wall_height_m: 5, frames, house: house(parts) })!;

test("on an L-shaped pair a home's left window is not put on its neighbour's wing wall", () => {
  const built = lHouse([{ ...win("a.l", "left", 6), home: "a" }]);
  expect(built.issues.map((i) => [i.code, i.id])).toEqual([["part_outside_home", "a.l"]]);
  expect(built.mesh.size).toBe(0);
});

test("on an L-shaped pair a home's left wall does not paint its neighbour's wing wall", () => {
  const part = {
    kind: "wall" as const,
    id: "a.w",
    side: "left" as const,
    material: "clapboard",
    finish: "wall" as const,
  };
  const built = lHouse([{ part, p, home: "a" }]);
  // Only a's own end wall is covered, not b's wing.
  expect(built.mesh.size).toBe(4);
});

test("a front window near the corner of a tapered footprint does not land on the side wall", () => {
  const ring: V2[] = [
    [0, 0],
    [10, 0],
    [9.5, 8],
    [0, 8],
  ];
  const built = buildHouse({
    ring,
    bearing_deg: 0,
    wall_height_m: 5,
    house: house([win("t", "front", 0.1)]),
  })!;
  expect(built.issues.length).toBe(1);
  expect(built.mesh.size).toBe(0);
});

const partOf = (part: Record<string, unknown>) => ({ part, p, home: "a" });
const extent = (mesh: { pos: number[] }, axis: 0 | 1 | 2) => {
  const xs = mesh.pos.filter((_, i) => i % 3 === axis);
  return [Math.min(...xs), Math.max(...xs)] as const;
};
const doorPart = (over: Record<string, unknown> = {}) =>
  partOf({
    kind: "door",
    id: "front.d1",
    side: "front",
    u: 2,
    v: 0,
    w: 1,
    h: 2.1,
    type: "panel",
    glass: false,
    sidelights: "none",
    transom: false,
    finish: "door",
    ...over,
  });
const build = (parts: unknown[]) =>
  buildHouse({ ring: RING, bearing_deg: 0, frames, wall_height_m: 5, house: house(parts) })!;

test("a door is built to its size and position, the same twice", () => {
  const a = build([doorPart()]);
  const b = build([doorPart()]);
  expect(a.issues).toEqual([]);
  // Head, two jambs and the leaf: four rectangles of two triangles.
  expect(a.mesh.size).toBe(8);
  // u runs from the street's left (east) end: 2 to 3 m along the front is x = 10 to 9, over a 0.5 m first floor.
  const [x0, x1] = extent(a.mesh, 0);
  expect([x0, x1]).toEqual([9, 10].map((x) => expect.closeTo(x, 6)));
  const [y0, y1] = extent(a.mesh, 1);
  expect(y0).toBeCloseTo(0.5, 6);
  expect(y1).toBeCloseTo(2.6, 6);
  expect(b.mesh.pos).toEqual(a.mesh.pos);
  expect(b.mesh.col).toEqual(a.mesh.col);
});

test("sidelights, a transom and glass add their own triangles and stay inside the described width", () => {
  const built = build([doorPart({ glass: true, sidelights: "both", transom: true })]);
  expect(built.issues).toEqual([]);
  // Head, jambs (3); each sidelight and its bar (4); leaf and its glass (2); transom bar and glass (2).
  expect(built.mesh.size).toBe(11 * 2);
  const [x0, x1] = extent(built.mesh, 0);
  expect(x0).toBeCloseTo(9, 6);
  expect(x1).toBeCloseTo(10, 6);
  const one = build([doorPart({ sidelights: "left" })]);
  expect(one.mesh.size).toBe(6 * 2);
});

test("a garage door under the house has a negative v and a row of glass on request", () => {
  const garage = (over: Record<string, unknown> = {}) =>
    partOf({
      kind: "garage_door",
      id: "front.g1",
      side: "front",
      u: 2,
      v: -0.5,
      w: 2.4,
      h: 2.1,
      panels: 4,
      glass_row: false,
      finish: "garage",
      ...over,
    });
  const plain = build([garage()]);
  expect(plain.issues).toEqual([]);
  // Head, two jambs, the slab and three grooves.
  expect(plain.mesh.size).toBe(7 * 2);
  expect(extent(plain.mesh, 1)[0]).toBeCloseTo(0, 6);
  expect(extent(plain.mesh, 1)[1]).toBeCloseTo(2.1 + 0, 6);
  expect(build([garage({ glass_row: true })]).mesh.size).toBe(8 * 2);
  expect(build([garage()]).mesh.pos).toEqual(plain.mesh.pos);
});

test("a door across a corner is refused and listed", () => {
  // The front wall of the L-shaped footprint jogs at x = 6, which is u = 6.
  const built = buildHouse({
    ring: L_RING,
    bearing_deg: 0,
    wall_height_m: 5,
    house: house([doorPart({ id: "front.d1", side: "front", u: 5, w: 1.4 })]),
  })!;
  expect(built.mesh.size).toBe(0);
  expect(built.issues.map((i) => i.code)).toEqual(["door_spans_corner"]);
});

test("a garage door below the base draws its foundation wall past an extra point on the straight wall", () => {
  const garage = partOf({
    kind: "garage_door",
    id: "front.g1",
    side: "front",
    u: 2,
    v: -1,
    w: 2.4,
    h: 2.1,
    panels: 4,
    glass_row: false,
    finish: "garage",
  });
  const on = (ring: V2[]) =>
    buildHouse({ ring, bearing_deg: 0, frames, wall_height_m: 5, house: house([garage]) })!;
  const plain = on(RING);
  // u 2 to 4.4 is x 10 to 7.6; the extra point is 0.2 m past the far jamb, inside the 0.6 m skirt.
  const split = on([RING[0]!, RING[1]!, RING[2]!, [7.4, 8.004], RING[3]!]);
  expect(split.issues).toEqual([]);
  expect(split.mesh.size).toBe(plain.mesh.size);
  expect(extent(split.mesh, 0)[0]).toBeCloseTo(extent(plain.mesh, 0)[0], 3);
  expect(extent(plain.mesh, 0)[0]).toBeLessThan(7.6 - 0.1);
});

test("a window is one card at level 1 and nothing at level 2, and each level draws no more than the one before", () => {
  const parts = [win("w1", "front", 1), win("w2", "front", 8), described("front")];
  const at = (level: 0 | 1 | 2) =>
    buildHouse({ ring: RING, bearing_deg: 0, frames, wall_height_m: 5, house: house(parts), level })!;
  const [l0, l1, l2] = [at(0), at(1), at(2)];
  expect(l1.mesh.size).toBe(4);
  expect(l2.mesh.size).toBe(0);
  expect(l0.mesh.size).toBeGreaterThan(l1.mesh.size);
});

test("railed steps draw no railing at level 1, and a below-grade garage door keeps its foundation skirt", () => {
  const steps = {
    part: {
      kind: "steps" as const,
      id: "front.s1",
      side: "front" as const,
      u: 1,
      v: 0,
      w: 1.2,
      h: 1,
      rise_m: 1,
      run: "straight",
      railing: "both",
      landing_m: 0,
      finish: "porch_floor",
    },
    p,
  };
  const at = (parts: unknown[], level: 0 | 1 | 2) =>
    buildHouse({ ring: RING, bearing_deg: 0, frames, wall_height_m: 5, house: house(parts), level })!;
  const plain = { part: { ...steps.part, railing: "none" }, p };
  expect(at([steps], 1).mesh.size).toBe(at([plain], 1).mesh.size);
  expect(at([steps], 0).mesh.size).toBeGreaterThan(at([steps], 1).mesh.size);
  const garage = {
    part: {
      kind: "garage_door" as const,
      id: "front.g1",
      side: "front" as const,
      u: 2,
      v: -1,
      w: 2.4,
      h: 2.1,
      panels: 4,
      glass_row: false,
      finish: "garage",
    },
    p,
  };
  // The door's card, and the foundation wall beside it and (the door rises from below grade) none above it.
  expect(at([garage], 1).mesh.size).toBeGreaterThan(2);
});
