// The invented town's buildings as scenes, drawn from files with no database.
import { expect, test } from "bun:test";
import { snapshotScene } from "../src/scene";
import { checkSnapshot, loadScene, sceneNames } from "./scenes";

const WANTED = ["entry", "garage-cut", "openings", "plan-copies", "roof", "street", "two-family"];

test("every scene of the book is there", () => {
  expect(sceneNames()).toEqual(WANTED);
});

for (const name of WANTED) {
  test(`${name}: the snapshot is the committed one, and the same twice`, () => {
    const { now, committed } = checkSnapshot(name);
    expect(committed).not.toBeNull();
    expect(now).toEqual(committed!);
    expect(snapshotScene(loadScene(name).houses)).toEqual(now);
    expect(now.triangles).toBeGreaterThan(12);
  });
}

test("a changed part changes the snapshot", () => {
  const { houses } = loadScene("openings");
  const before = snapshotScene(houses);
  const moved = structuredClone(houses);
  const w = moved[0]!.house.parts.find((p) => p.part.id === "front.w1")!.part as { u: number };
  w.u += 0.01;
  const after = snapshotScene(moved);
  expect(after.hash).not.toBe(before.hash);
  expect(after.triangles).toBe(before.triangles);

  const dropped = structuredClone(houses);
  dropped[0]!.house.parts.pop();
  expect(snapshotScene(dropped).parts.roof).toBeUndefined();
  expect(snapshotScene(dropped).triangles).toBeLessThan(before.triangles);
});

test("the mirrored copy is not the plain one, and the exception differs from both", () => {
  const { houses } = loadScene("plan-copies");
  const [plain, mirrored, exception] = houses.map((h) =>
    snapshotScene([{ ...h, placed: { at: [0, 0], yaw_deg: 0 } }]),
  );
  expect(mirrored!.hash).not.toBe(plain!.hash);
  expect(exception!.hash).not.toBe(plain!.hash);
  expect(exception!.hash).not.toBe(mirrored!.hash);
  expect(mirrored!.triangles).toBe(plain!.triangles);
});

test("the halves of the two-family carry their own parts, none copied across", () => {
  const { houses } = loadScene("two-family");
  const parts = houses[0]!.house.parts.map((p) => p.part as { id: string; kind: string; u?: number });
  const key = (p: { kind: string; u?: number }) => `${p.kind}@${p.u}`;
  const a = parts.filter((p) => p.id.startsWith("a.")).map(key);
  const b = parts.filter((p) => p.id.startsWith("b.")).map(key);
  expect(a.length).toBeGreaterThan(0);
  expect(b.length).toBeGreaterThan(0);
  expect(a.filter((k) => b.includes(k))).toEqual([]);
});
