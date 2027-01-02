import { expect, test } from "bun:test";
import type { House } from "@opentown/contracts";
import { buildHouse } from "../src/house/build";
import type { V2 } from "../src/house/frame";
import { setBackOutline } from "../src/house/outline";
import { buildSceneHouse } from "../src/scene/geometry";

// An invented 12 by 8 m box, front on the north (bearing 0): on the front `u` runs west from the east end.
const RING: V2[] = [
  [0, 0],
  [12, 0],
  [12, 8],
  [0, 8],
];
const house = (porch: object, more: object[] = []) => ({
  v: 1,
  homes: [{ home: "a", plan: null, mirror: false, fit: null }],
  parts: [
    {
      home: "a",
      part: { kind: "porch", id: "p", side: "front", u: 2, w: 3, v: 0, h: 2.5, depth_m: 2, ...porch },
      p: ["seen", "high", null, "own"],
    },
    ...more.map((m) => ({
      home: "a",
      part: { kind: "porch", id: "q", side: "front", v: 0, h: 2.5, depth_m: 2, ...m },
      p: ["seen", "high", null, "own"],
    })),
  ],
  issues: [],
});

test("a porch with no wall_back_m leaves the outline as it is", () => {
  expect(setBackOutline(RING, 0, house({}))).toEqual(RING);
});

test("a porch's wall_back_m cuts a notch of that depth over its width", () => {
  const out = setBackOutline(RING, 0, house({ wall_back_m: 1.5 }));
  expect(out).toEqual([
    [0, 0],
    [12, 0],
    [12, 8],
    [10, 8],
    [10, 6.5],
    [7, 6.5],
    [7, 8],
    [0, 8],
  ]);
});

test("a porch spanning a corner is not cut", () => {
  expect(setBackOutline(RING, 0, house({ wall_back_m: 1, u: 10, w: 3 }))).toEqual(RING);
});

test("a porch at a corner moves the corner in, leaving no fin", () => {
  expect(setBackOutline(RING, 0, house({ wall_back_m: 1.5, u: 0, w: 3 }))).toEqual([
    [0, 0],
    [12, 0],
    [12, 6.5],
    [9, 6.5],
    [9, 8],
    [0, 8],
  ]);
});

test("two porches side by side with the same depth make one recessed span", () => {
  const out = setBackOutline(
    RING,
    0,
    house({ wall_back_m: 1.5, u: 3, w: 3 }, [{ wall_back_m: 1.5, u: 6, w: 3 }]),
  );
  expect(out).toEqual([
    [0, 0],
    [12, 0],
    [12, 8],
    [9, 8],
    [9, 6.5],
    [3, 6.5],
    [3, 8],
    [0, 8],
  ]);
});

test("a notch never takes more than 40% of the depth across it", () => {
  const out = setBackOutline(RING, 0, house({ wall_back_m: 6 }));
  expect(Math.min(...out.map((q) => q[1]).filter((y) => y > 1 && y < 8))).toBeCloseTo(8 - 0.4 * 8, 9);
});

test("a porch and its door build on the set-back wall with no issues", () => {
  const ring = setBackOutline(RING, 0, house({ wall_back_m: 1.5 }));
  const h = house({ wall_back_m: 1.5 }, []);
  (h.parts as unknown[]).push({
    home: "a",
    part: { kind: "door", id: "d", side: "front", u: 3, v: 0, w: 1, h: 2.1, type: "panel" },
    p: ["seen", "high", null, "own"],
  });
  (h.homes[0] as Record<string, unknown>).exposed = ["front", "back", "left", "right"];
  const built = buildHouse({
    ring,
    bearing_deg: 0,
    house: h as never,
    frames: { a: { u0_m: 0, width_m: 12, first_floor_m: 0 } },
    wall_height_m: 5,
  })!;
  expect(built.issues).toEqual([]);
  expect(built.mesh.pos.length).toBeGreaterThan(0);
  // The porch stands in the notch and reaches its 2 m out from the set-back wall, past the old 8 m line (z runs south).
  const zs = built.mesh.pos.filter((_, i) => i % 3 === 2);
  expect(Math.min(...zs)).toBeLessThan(-8.4);
});

test("a scene house sets its wall back like the building recipe, so the porch builds with no issues", () => {
  const h = house({ wall_back_m: 1.5, u: 2, w: 3 }) as unknown as House;
  const flat = buildSceneHouse(house({ u: 2, w: 3 }) as unknown as House, {
    width_m: 12,
    depth_m: 8,
    height_m: 5,
  })!;
  const set = buildSceneHouse(h, { width_m: 12, depth_m: 8, height_m: 5 })!;
  expect(set.built.issues).toEqual([]);
  expect(set.solid.model.vertices.length).not.toBe(flat.solid.model.vertices.length);
});
