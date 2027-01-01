// The invented town against the counts it had before CAD-3514 (measured with this helper on the commit before it).
import { expect, test } from "bun:test";
import { townCounts } from "./town-counts";

const BEFORE = {
  near: { triangles: 2175, shadowTriangles: 178 },
  far: { triangles: 1993, shadowTriangles: 0 },
  shapeBytes: 335_652,
};

test("the invented town draws no more than before, half the triangles beyond 150 m, and holds less shape memory", () => {
  const now = townCounts();
  // Within 60 m the picture is the same, so the near counts stay exactly as they were, and the shadow box reaches
  // nothing beyond 155 m, so the shadow pass is the same too.
  expect(now.houses).toBe(28);
  expect(now.near.triangles).toBe(BEFORE.near.triangles);
  expect(now.near.shadowTriangles).toBe(BEFORE.near.shadowTriangles);
  // Beyond 150 m: under half, and under 200 a house (most of a house's farthest level is its roof).
  expect(now.far.triangles).toBeLessThanOrEqual(BEFORE.far.triangles / 2);
  expect(now.far.shadowTriangles).toBe(0);
  expect(now.far.triangles / now.houses).toBeLessThan(200);
  // Memory is not halved (see docs/detail.md); it must stay at least a fifth lighter.
  expect(now.shapeBytes).toBeLessThanOrEqual(BEFORE.shapeBytes * 0.8);
});
