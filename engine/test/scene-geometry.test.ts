import { expect, test } from "bun:test";
import type { House } from "@opentown/contracts";
import { houseGroups, houseTriangles, partLow } from "../src/scene";

const base = { id: "x", side: "front", u: 1, v: 0, w: 1, h: 1, finish: "porch_floor" };
const house = (part: Record<string, unknown>) =>
  ({
    v: 1,
    homes: [],
    parts: [{ part, p: ["measured", "high", "t", "own"] }],
    issues: [],
  }) as unknown as House;
const BOX = { width_m: 8, depth_m: 6, height_m: 5 };
const range = (tris: number[][], k: number) => [
  Math.min(...tris.map((p) => p[k]!)),
  Math.max(...tris.map((p) => p[k]!)),
];
const group = (part: Record<string, unknown>, kind: string) =>
  houseGroups(house(part), BOX).find((g) => g.kind === kind)!.tris;

test("a turning stair reaches out and across as its layout says, down to the ground", () => {
  const part = { ...base, kind: "steps", w: 1, rise_m: 0.8, run: "left", railing: "none", landing_m: 0.6 };
  const t = group(part, "steps");
  expect(range(t, 1)[0]).toBeCloseTo(-0.8, 6);
  // 0.6 platform + 2 treads out + 1 m landing = 2.16 out from the wall, and turned left of the centre (x 1.5).
  expect(range(t, 2)[1]).toBeCloseTo(2.16, 6);
  expect(range(t, 0)[0]).toBeLessThan(1);
  expect(houseTriangles(house(part), BOX)).toEqual(houseTriangles(house(part), BOX));
});

test("a deck's floor is under its level and its posts hold it up from the ground", () => {
  const part = { ...base, kind: "deck", v: 1, w: 3, depth_m: 2, posts: 3, railing: false, skirt: false };
  const t = group(part, "deck");
  expect(range(t, 1)).toEqual([0, 1]);
  expect(t.length / 3).toBe(12 * 4);
  expect(partLow(part as never)).toBeCloseTo(0.85, 6);
  expect(group({ ...part, posts: 0 }, "deck").length / 3).toBe(12);
});

test("a porch's roof sits at its stated height, and an enclosed one has walls", () => {
  const part = {
    ...base,
    kind: "porch",
    w: 3,
    h: 2.6,
    depth_m: 1.8,
    posts: 3,
    railing: false,
    skirt: false,
    roof_form: "gable",
  };
  const open = group(part, "porch");
  expect(range(open, 1)[1]).toBeCloseTo(2.6, 6);
  const closed = group({ ...part, enclosed: true, posts: 0 }, "porch");
  expect(closed).not.toEqual(open);
  expect(group({ ...part, roof_form: "flat" }, "porch").length).toBeLessThan(open.length);
});

test("a deck at the first floor level beside a stair has posts and a skirt down to the ground", () => {
  const steps = {
    ...base,
    id: "s",
    kind: "steps",
    u: 0,
    w: 1,
    rise_m: 0.8,
    run: "straight",
    railing: "none",
    landing_m: 0,
  };
  const deck = {
    ...base,
    id: "d",
    kind: "deck",
    v: 0,
    u: 3,
    w: 3,
    depth_m: 2,
    posts: 3,
    railing: false,
    skirt: true,
  };
  const h = {
    v: 1,
    homes: [],
    parts: [steps, deck].map((part) => ({ part, p: ["measured", "high", "t", "own"] })),
    issues: [],
  } as unknown as House;
  const t = houseGroups(h, BOX).find((g) => g.kind === "deck")!.tris;
  expect(range(t, 1)[0]).toBeCloseTo(-0.8, 6);
  // Floor 12 + 3 posts of 12 + 3 skirt panels of 12.
  expect(t.length / 3).toBe(12 + 36 + 36);
  expect(houseGroups(h, BOX)).toEqual(houseGroups(h, BOX));
});
