// Where a walker stands to see a thing a link names: in front of it, looking at it.
import { expect, test } from "bun:test";
import * as THREE from "three";
import { spotBefore } from "../src/view-report";

const box = new THREE.Box3(new THREE.Vector3(10, 0, -22), new THREE.Vector3(20, 6, -18)); // e 10..20, n 18..22
const flat = () => 0;

test("the walker stands on the road side of the box and looks straight at its middle", () => {
  const s = spotBefore(box, { e: 15, n: 0 }, flat, 60);
  expect(s.position.e).toBeCloseTo(15, 3);
  expect(s.position.n).toBeLessThan(18 - 5);
  expect(s.position.u).toBeCloseTo(1.6, 3);
  expect(s.yaw_deg).toBeCloseTo(0, 3);
  expect(s.pitch_deg).toBeGreaterThan(0);
});

test("with no road the walker stands south of the box, and the camera keeps its lens", () => {
  const s = spotBefore(box, null, flat, 47);
  expect(s.position.e).toBeCloseTo(15, 3);
  expect(s.position.n).toBeLessThan(18);
  expect(s.vfov_deg).toBe(47);
  expect(s.yaw_deg).toBeCloseTo(0, 3);
});
