import { expect, test } from "bun:test";
import * as THREE from "three";
import { turnOf } from "../src/recipes/prop";

// The arm of a pole is drawn along local +x; after the turn it must point along the heading.
const armDirection = (heading: number) => {
  const v = new THREE.Vector3(1, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), turnOf(heading, 7));
  return { east: v.x, north: -v.z };
};

test("a heading turns the arm to that bearing, square to a road running across it", () => {
  const south = armDirection(180);
  expect(south.east).toBeCloseTo(0);
  expect(south.north).toBeCloseTo(-1);
  const east = armDirection(90);
  expect(east.east).toBeCloseTo(1);
  expect(east.north).toBeCloseTo(0);
  // A road along the east-west line: the arm's dot product with the road direction is zero.
  expect(south.east * 1 + south.north * 0).toBeCloseTo(0);
});

test("without a heading the turn is the old stable pick from the id", () => {
  expect(turnOf(null, 365)).toBeCloseTo((5 * Math.PI) / 180);
});
