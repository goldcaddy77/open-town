// The nearest street from walkway centrelines, as a streamed town gives them (each built street carries its own),
// and that a house is then seen straight on from that street. Invented geometry, no browser.
import { expect, test } from "bun:test";
import * as THREE from "three";
import { roadFinder } from "../src/road-point";
import { spotBefore } from "../src/view-report";

const street = {
  id: "w1",
  name: "Example Lane",
  line: [
    [20, -50],
    [20, 50],
  ] as [number, number][],
};
// A house 10 x 10 m centred at (0, 0): engine x is east, z is minus north.
const house = new THREE.Box3(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 6, 5));

test("a house is seen from its street, facing it, when the street comes from the loaded squares' walkways", () => {
  const find = roadFinder([street], [])!;
  const road = find(0, 0);
  expect(road?.name).toBe("Example Lane");
  expect(road?.e).toBeCloseTo(20, 1);
  expect(road?.n).toBeCloseTo(0, 1);
  // The lane passes closer than the front needs to fit the screen, so the walker slides along it to the spot that fits.
  const spot = spotBefore(house, road, () => 0, 60, { snap: find });
  expect(spot.position.e).toBeCloseTo(20, 1);
  expect(Math.hypot(spot.position.e, spot.position.n)).toBeGreaterThan(20.5);
  const towardHouse = (Math.atan2(-spot.position.e, -spot.position.n) * 180) / Math.PI;
  expect(spot.yaw_deg).toBeCloseTo((towardHouse + 360) % 360, 1);
});

test("with no walkway loaded there is no street, and a house is seen from the south", () => {
  expect(roadFinder([], [])).toBeNull();
  const spot = spotBefore(house, null, () => 0, 60);
  expect(spot.yaw_deg).toBe(0);
  expect(spot.position.n).toBeLessThan(0);
});

test("a street point outside the area is not offered", () => {
  const away: [number, number][][] = [
    [
      [-100, -100],
      [10, -100],
      [10, 100],
      [-100, 100],
    ],
  ];
  expect(roadFinder([street], away)!(0, 0)).toBeNull();
});
