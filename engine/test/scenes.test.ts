// The invented town's buildings as scenes, drawn from files with no database.
import { expect, test } from "bun:test";
import { sceneCameras, snapshotScene } from "../src/scene";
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

test("entry: both windows of the second house, shutters and all, stand clear of the porch as seen from the three-quarter camera", () => {
  const { houses } = loadScene("entry");
  const b = houses.find((h) => h.id === "b")!;
  const snap = snapshotScene(houses);
  const cam = sceneCameras(snap.bounds.min, snap.bounds.max).find((c) => c.name === "three-quarter")!;
  const part = (id: string) =>
    b.house.parts.find((p) => p.part.id === id)!.part as unknown as Record<string, number>;
  const x0 = b.placed.at[0];
  const floor = b.house.homes[0]!.frame!.first_floor_m ?? 0;
  const porch = part("front.p1");
  const wallBack = porch.wall_back_m ?? 0;
  // Everything the porch can hide something behind: its whole footprint with the roof overhangs, ground to roof.
  const porchLo = [x0 + porch.u! - 0.1, 0, -wallBack];
  const porchHi = [x0 + porch.u! + porch.w! + 0.1, floor + porch.h! + 0.5, porch.depth_m! - wallBack + 0.15];
  const blocked = (to: number[], lo = porchLo, hi = porchHi) => {
    const from = cam.position;
    let t0 = 0;
    let t1 = 1;
    for (let i = 0; i < 3; i++) {
      const d = to[i]! - from[i]!;
      if (Math.abs(d) < 1e-9) {
        if (from[i]! < lo[i]! || from[i]! > hi[i]!) return false;
        continue;
      }
      const a = (lo[i]! - from[i]!) / d;
      const c = (hi[i]! - from[i]!) / d;
      t0 = Math.max(t0, Math.min(a, c));
      t1 = Math.min(t1, Math.max(a, c));
    }
    return t0 < t1;
  };
  const shutterW = (w: Record<string, number>) => w.shutter_w ?? w.w! * 0.4;
  for (const id of ["front.w1", "front.w2"]) {
    const w = part(id);
    const mid = x0 + w.u! + w.w! / 2;
    const reach = w.w! / 2 + shutterW(w) + 0.05;
    for (const du of [-reach, 0, reach])
      for (const v of [w.v!, w.v! + w.h!]) expect(blocked([mid + du, floor + v, 0])).toBe(false);
  }
  // The set-back wall, its door and the four risers of the flight show past every post.
  const zp = porch.depth_m! - wallBack - 0.07;
  const posts = [x0 + porch.u!, x0 + porch.u! + porch.w! - 0.14].map((x) => ({
    lo: [x, floor, zp - 0.07],
    hi: [x + 0.14, floor + porch.h!, zp + 0.07],
  }));
  const door = part("front.d1");
  const flight = part("front.s1");
  const risers = 4;
  const targets: number[][] = [];
  for (const f of [0.1, 0.5, 0.9]) {
    for (const g of [0.1, 0.5, 0.9])
      targets.push([x0 + door.u! + door.w! * f, floor + door.h! * g, -wallBack]);
    for (const g of [0.25, 0.5, 0.75])
      targets.push([x0 + porch.u! + porch.w! * f, floor + porch.h! * g, -wallBack]);
  }
  for (let r = 1; r <= risers; r++)
    for (const f of [0.1, 0.5, 0.9])
      targets.push([
        x0 + flight.u! + flight.w! * f,
        floor - (flight.rise_m! * (r - 1)) / risers,
        flight.landing_m ?? 0,
      ]);
  for (const to of targets) for (const post of posts) expect(blocked(to, post.lo, post.hi)).toBe(false);
  // The two windows are the same size, with different shutters.
  expect(part("front.w1").w).toBe(part("front.w2").w);
  expect(part("front.w1").h).toBe(part("front.w2").h);
  expect(part("front.w1").shutter_w).toBeUndefined();
  expect(part("front.w2").shutter_w).toBe(0.2);
});
