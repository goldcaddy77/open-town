import { expect, test } from "bun:test";
import { buildHouse } from "../src/house/build";
import { GARAGE_CUT_DROP_M, garageCutScene } from "../src/scenes/garage-cut";

const scene = garageCutScene();

test("the garage-cut house builds with no issue and the door sits on the cut's floor", () => {
  expect(scene.house.issues).toEqual([]);
  expect(scene.door.sill_m).toBeCloseTo(-GARAGE_CUT_DROP_M, 9);
  expect(scene.ground.height(scene.house_end[0], scene.house_end[1])).toBeCloseTo(scene.door.sill_m, 9);
  expect(scene.street_end[1]).toBeGreaterThan(scene.house_end[1]);
});

test("a walker stepped down the axis descends to the sill and climbs back", () => {
  const g = scene.ground;
  const [e, n0] = scene.street_end;
  const n1 = scene.house_end[1] + 0.1;
  const steps = 100;
  const path: [number, number][] = [];
  for (let i = 0; i <= steps; i++) path.push([e, n0 + ((n1 - n0) * i) / steps]);
  const there = path.map(([x, y]) => g.height(x, y));
  expect(there[0]).toBeCloseTo(0, 1);
  expect(Math.min(...there)).toBeCloseTo(-GARAGE_CUT_DROP_M, 1);
  for (let i = 1; i < there.length; i++) expect(there[i]!).toBeLessThanOrEqual(there[i - 1]! + 1e-9);
  const back = [...path].reverse().map(([x, y]) => g.height(x, y));
  for (let i = 1; i < back.length; i++) expect(back[i]!).toBeGreaterThanOrEqual(back[i - 1]! - 1e-9);
  expect(back.at(-1)).toBeCloseTo(0, 1);
  // Nothing stops the walker on the axis, in either direction.
  for (let i = 1; i < path.length; i++) {
    expect(g.blocks(path[i - 1]!, path[i]!)).toBe(false);
    expect(g.blocks(path[i]!, path[i - 1]!)).toBe(false);
  }
});

test("the garage door is fully visible from the street end", () => {
  const g = scene.ground;
  const eye = 1.6;
  const [e0, n0] = scene.street_end;
  const { left, right, sill_m, head_m } = scene.door;
  for (const c of [left, right]) {
    for (const y of [sill_m, head_m]) {
      for (let i = 1; i < 200; i++) {
        const t = i / 200;
        const ray = eye + (y - eye) * t;
        expect(ray).toBeGreaterThan(g.height(e0 + (c[0] - e0) * t, n0 + (c[1] - n0) * t) - 1e-9);
      }
    }
  }
});

test("the foundation wall is carried down to the sill around the door", () => {
  const ys: number[] = [];
  for (let i = 1; i < scene.house.mesh.pos.length; i += 3) ys.push(scene.house.mesh.pos[i]!);
  expect(Math.min(...ys)).toBeCloseTo(scene.door.sill_m, 9);
  // The head is below the base here, so the wall above the door reaches up to the shell at the base.
  expect(scene.door.head_m).toBeLessThan(0);
  expect(Math.max(...ys)).toBeCloseTo(0, 9);
});

test("it builds the same size, position and triangle count twice", () => {
  const again = garageCutScene();
  expect(again.house.mesh.pos).toEqual(scene.house.mesh.pos);
  expect(again.house.mesh.col).toEqual(scene.house.mesh.col);
  const a = scene.ground.mesh([-10, -5], [25, 30], 5);
  const b = again.ground.mesh([-10, -5], [25, 30], 5);
  expect(b).toEqual(a);
  // Door: head, two jambs, slab and three grooves (7); foundation: two sides and the strip over the door (3).
  expect(scene.house.mesh.size).toBe((7 + 3) * 2);
  // Ground grid with the cut clipped out, the cut floor and three retaining walls (two sides and the house end), each cut along the grid.
  expect([a.ground.length / 9, a.floor.length / 9, a.walls.length / 9]).toEqual([116, 12, 24]);
  const xs = scene.house.mesh.pos.filter((_, i) => i % 3 === 0);
  expect(Math.min(...xs)).toBeCloseTo(6.0, 6);
  expect(Math.max(...xs)).toBeCloseTo(9.6, 6);
});

const RING: [number, number][] = [
  [0, 0],
  [12, 0],
  [12, 8],
  [0, 8],
];
const door = (u: number, home: string) => ({
  part: {
    kind: "garage_door" as const,
    id: `${home}.g`,
    side: "front" as const,
    u,
    w: 2.4,
    h: 2.1,
    v: -2.9,
    panels: 4,
    glass_row: false,
    finish: "garage" as const,
  },
  p: ["seen", "high", null, "own"],
  home,
});
const build = (parts: ReturnType<typeof door>[], homes: string[], ring: [number, number][] = RING) =>
  buildHouse({
    ring,
    bearing_deg: 0,
    wall_height_m: 5,
    frames: Object.fromEntries(
      homes.map((h, i) => [h, { u0_m: i * 6, width_m: homes.length > 1 ? 6 : 12, first_floor_m: 0.5 }]),
    ),
    house: {
      v: 1,
      homes: homes.map((h) => ({
        home: h,
        plan: null,
        mirror: false,
        fit: null,
        exposed: ["front", "back", "left", "right"],
      })),
      parts,
      issues: [],
    },
  })!;
const extent = (pos: ArrayLike<number>, axis: number) => {
  const v = Array.from({ length: pos.length / 3 }, (_, i) => pos[i * 3 + axis]!);
  return [Math.min(...v), Math.max(...v)] as const;
};

test("the skirt stops at the corner when the door is nearer it than the skirt is wide", () => {
  const b = build([door(0.3, "a")], ["a"]);
  expect(b.issues).toEqual([]);
  // u runs east to west on the north front: u = 0.3 .. 2.7 is x = 9.3 .. 11.7, skirt 0.6 on the far side.
  const [x0, x1] = extent(b.mesh.pos, 0);
  expect(x1).toBeCloseTo(12, 6);
  expect(x0).toBeCloseTo(9.3 - 0.6, 6);
});

test("the skirt stays inside the home's share on a two-family house", () => {
  const b = build([door(3.4, "a"), door(6.2, "b")], ["a", "b"]);
  expect(b.issues).toEqual([]);
  // Home a's door ends at u = 5.8: its skirt may not cross u = 6 (x = 6).
  const xs = b.mesh.pos as ArrayLike<number>;
  const a = build([door(3.4, "a")], ["a", "b"]);
  const [lo] = extent(a.mesh.pos, 0);
  expect(lo).toBeGreaterThanOrEqual(6 - 1e-6);
  expect(xs.length).toBeGreaterThan(a.mesh.pos.length);
});

test("the door and its skirt sit in front of the house end", () => {
  const [z0] = extent(scene.house.mesh.pos, 2);
  // North is -z in the mesh: the front wall is at z = -8 and nothing reaches back behind it.
  expect(z0).toBeLessThan(-8 + 1e-6);
  expect(extent(scene.house.mesh.pos, 2)[1]).toBeLessThan(-8 + 1e-6 + 0.1);
});

test("the skirt runs past an extra footprint point near the door's middle", () => {
  // A wide door; the wall under it is flat within 3 cm of the door's plane, but a vertex near its middle
  // would tip a plane recomputed at each trial reach.
  const ring: [number, number][] = [
    [0, 0],
    [12, 0],
    [12, 8],
    [10.41, 8],
    [8.61, 8.025],
    [0, 8.025],
  ];
  const wide = door(1, "a");
  wide.part.w = 4.8;
  const b = build([wide], ["a"], ring);
  expect(b.issues).toEqual([]);
  // u = 1 .. 5.8 is x = 11 .. 6.2 on the north front: the skirt reaches the full 0.6 m past each jamb.
  const [x0, x1] = extent(b.mesh.pos, 0);
  expect(x0).toBeCloseTo(6.2 - 0.6, 2);
  expect(x1).toBeCloseTo(11 + 0.6, 2);
});
