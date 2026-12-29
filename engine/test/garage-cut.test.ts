import { expect, test } from "bun:test";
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
  // Ground grid with the cut clipped out, the cut floor, and three retaining walls (two sides and the house end).
  expect([a.ground.length / 9, a.floor.length / 9, a.walls.length / 9]).toEqual([116, 2, 6]);
  const xs = scene.house.mesh.pos.filter((_, i) => i % 3 === 0);
  expect(Math.min(...xs)).toBeCloseTo(6.0, 6);
  expect(Math.max(...xs)).toBeCloseTo(9.6, 6);
});
