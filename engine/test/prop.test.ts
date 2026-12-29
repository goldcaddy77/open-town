import { expect, test } from "bun:test";
import * as THREE from "three";
import { pole, prop, turnOf } from "../src/recipes/prop";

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

const ctx = {
  frame: { toLocal: (lon: number, lat: number) => [lon, lat, 0] },
  settings: {},
  materials: {},
  hash: () => 7,
  lowPower: false,
  groundHeight: () => 0,
} as unknown as import("../src/recipes/types").RecipeContext;
const pt = (props: Record<string, unknown>) =>
  ({
    id: "p",
    geometry: { type: "Point", coordinates: [0, 0] },
    properties: { _id: "p", ...props },
  }) as never;

// Bounding box of everything drawn, in local east/north metres.
const spread = (b: { object: THREE.Object3D }) => new THREE.Box3().setFromObject(b.object);

test("a pole layer on prop reads the standard pole keys: a stated heading turns the arm", () => {
  const spec = { recipe: "prop", model: "kit:pole" } as never;
  const south = spread(prop.build([pt({ "pole.heading_deg": 180, "pole.arms": 1 })], spec, ctx));
  const east = spread(prop.build([pt({ "pole.heading_deg": 90, "pole.arms": 1 })], spec, ctx));
  // Facing south, the 1.6 m arm lies along north-south (z); facing east, along east-west (x).
  expect(south.max.z - south.min.z).toBeCloseTo(1.6, 1);
  expect(east.max.x - east.min.x).toBeCloseTo(1.6, 1);
  expect(east.max.y).toBeCloseTo(9, 1);
});

test("the pole recipe reads height, and a taller pole is taller", () => {
  const b = spread(pole.build([pt({ "pole.height_m": 12 })], { recipe: "pole" } as never, ctx));
  expect(b.max.y).toBeCloseTo(12, 1);
});

test("a transformer sits below the lowest of three arms", () => {
  const withT = spread(
    pole.build([pt({ "pole.arms": 3, "pole.transformer": true })], { recipe: "pole" } as never, ctx),
  );
  // Lowest arm spans y 6.9..7.0 on a 9 m pole; the transformer ends at its underside and reaches down.
  expect(withT.min.y).toBeCloseTo(0, 1);
  const parts = pole.build(
    [pt({ "pole.arms": 3, "pole.transformer": true })],
    { recipe: "pole" } as never,
    ctx,
  );
  const mesh = parts.object.children[0] as THREE.Mesh;
  const pos = mesh.geometry.attributes.position!;
  let clip = 0;
  for (let k = 0; k < pos.count; k++) {
    const r = Math.hypot(pos.getX(k), pos.getZ(k));
    if (Math.abs(r - 0.3) < 0.01 && pos.getY(k) > 7.0 + 1e-3) clip++;
  }
  expect(clip).toBe(0);
});

test("a lamp has a bracket joining it to the post", () => {
  const b = spread(pole.build([pt({ "pole.lamp": true, "pole.arms": 0 })], { recipe: "pole" } as never, ctx));
  expect(b.max.x).toBeGreaterThan(1);
});

test("a lamp bracket bridges post and head, clear of a transformer on a one-arm pole", () => {
  const built = pole.build(
    [pt({ "pole.lamp": true, "pole.transformer": true, "pole.heading_deg": 90 })],
    { recipe: "pole" } as never,
    ctx,
  );
  const pos = (built.object.children[0] as THREE.Mesh).geometry.attributes.position!;
  let bridge = 0;
  let rimTop = -Infinity;
  for (let k = 0; k < pos.count; k++) {
    const x = pos.getX(k);
    const y = pos.getY(k);
    if (y > 7.9 && y < 8.05 && x > 0.2 && x < 0.7) bridge++;
    if (Math.abs(Math.hypot(x, pos.getZ(k)) - 0.3) < 0.01) rimTop = Math.max(rimTop, y);
  }
  expect(bridge).toBeGreaterThan(0);
  expect(rimTop).toBeLessThan(7.94);
});

test("pole kind and material match regardless of case", () => {
  const b = pole.build([pt({ "pole.kind": "Street Light" })], { recipe: "pole" } as never, ctx);
  expect(b.object.children.length).toBe(1);
});
