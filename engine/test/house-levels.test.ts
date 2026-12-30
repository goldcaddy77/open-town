// The live renderer's level switch: houses are sorted by distance with hysteresis, and picking follows the level drawn.
import { expect, test } from "bun:test";
import type { House } from "@opentown/contracts";
import * as THREE from "three";
import { buildHouse } from "../src/house/build";
import type { V2 } from "../src/house/frame";
import { HouseLevels } from "../src/recipes/house-levels";

const RING: V2[] = [
  [0, 0],
  [12, 0],
  [12, 8],
  [0, 8],
];
const p = ["seen", "high", null, "own"] as const;
const house = {
  v: 1,
  homes: [{ home: "a", plan: null, mirror: false, fit: null, exposed: ["front", "back", "left", "right"] }],
  parts: [
    {
      part: {
        kind: "window",
        id: "w1",
        side: "front",
        u: 2,
        v: 0.9,
        w: 1,
        h: 1.3,
        type: "double_hung",
        units: 1,
        trim: true,
        sill: true,
        shutters: false,
        finish: "trim",
      },
      p,
    },
  ],
  issues: [],
} as unknown as House;
const at = (level: 0 | 1 | 2) =>
  buildHouse({
    ring: RING,
    bearing_deg: 0,
    house,
    frames: { a: { u0_m: 0, width_m: 12, first_floor_m: 0.5 } },
    wall_height_m: 5,
    level,
  })!;

function levels() {
  const b: [ReturnType<typeof at>, ReturnType<typeof at>, ReturnType<typeof at>] = [at(0), at(1), at(2)];
  const parts = b.map((x) => x.drawn.map(() => ({ id: "w1", title: "window", how: "", estimated: false })));
  return new HouseLevels(
    [{ owner: 7, built: b, parts: parts as never }],
    new THREE.MeshBasicMaterial(),
    false,
  );
}
const drawn = (l: HouseLevels) => l.pickables().map((x) => x.mesh.geometry.drawRange.count / 3);

test("a house is drawn at one level, by distance, with hysteresis", () => {
  const l = levels();
  l.partition(null);
  expect(l.drawnLevels()).toEqual([0]);
  expect(drawn(l)[0]).toBeGreaterThan(0);
  expect(drawn(l)[1]).toBe(0);
  const centre = (l as unknown as { centres: [number, number][] }).centres[0]!;
  const eye = (d: number): [number, number] => [centre[0] + d, centre[1]];
  l.partition(eye(64));
  expect(l.drawnLevels()).toEqual([0]);
  l.partition(eye(66));
  expect(l.drawnLevels()).toEqual([1]);
  expect(drawn(l)[1]).toBe(2);
  l.partition(eye(58));
  expect(l.drawnLevels()).toEqual([1]);
  l.partition(eye(200));
  expect(l.drawnLevels()).toEqual([2]);
  expect(drawn(l)[2]).toBe(0);
});

test("picking answers for the house at the level drawn", () => {
  const l = levels();
  const centre = (l as unknown as { centres: [number, number][] }).centres[0]!;
  l.partition([centre[0] + 100, centre[1]]);
  const [, one] = l.pickables();
  expect(one!.owner(0)).toBe(7);
  expect(one!.part!(0)?.id).toBe("w1");
  expect(one!.owner(99)).toBe(-1);
});
