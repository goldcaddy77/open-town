// Estimated parts: pure box-in, claim-out tests, and the invented town as a whole.
import { expect, test } from "bun:test";
import { House, projector } from "@opentown/contracts";
import { estimate } from "../src/estimators";
import { describedSides, estimateParts } from "../src/estimators/parts";

type Pt = [number, number];
const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];
const all = ["front", "right", "back", "left"] as const;
const input = (over: Partial<Parameters<typeof estimateParts>[0]> = {}) => ({
  ids: ["7"],
  frames: { "7": { u0_m: 0, width_m: 12, first_floor_m: 0.6, exposed: [...all] } },
  width_m: 12,
  depth_m: 10,
  storeys: 2,
  storey_m: 3,
  bay_m: 2.6,
  door: { width_m: 1, height_m: 2.1 },
  described: new Map(),
  ...over,
});
const entries = (c: ReturnType<typeof estimateParts>) =>
  Object.values(c[0]?.value ?? {}) as Record<string, unknown>[];

test("a window per bay per storey on every exposed side, one door, all as estimator claims", () => {
  const c = estimateParts(input());
  expect(c).toHaveLength(1);
  expect(c[0]).toMatchObject({ origin: "estimator", method: "estimated", confidence: "low" });
  const e = entries(c);
  expect(e.filter((p) => p.kind === "door")).toHaveLength(1);
  // Front: 12 m is 5 bays, over two storeys, minus the windows the door covers on the ground floor.
  const front = e.filter((p) => p.kind === "window" && p.side === "front");
  expect(front.length).toBeLessThan(10);
  expect(front.length).toBeGreaterThanOrEqual(8);
  expect(new Set(e.map((p) => p.side))).toEqual(new Set(all));
  expect(new Set(e.filter((p) => p.kind === "window").map((p) => p.v))).toEqual(new Set([0.9, 3.9]));
});

test("a side another source describes gets nothing, and neither does a party wall", () => {
  const described = new Map([["7", new Set(["front" as const])]]);
  const frames = { "7": { u0_m: 0, width_m: 12, first_floor_m: 0.6, exposed: ["front", "back"] as never } };
  const e = entries(estimateParts(input({ described, frames })));
  expect(new Set(e.map((p) => p.side))).toEqual(new Set(["back"]));
  expect(e.some((p) => p.kind === "door")).toBe(false);
});

test("the back runs the other way: a home's share of the back is mirrored from its share of the front", () => {
  const frames = { "7": { u0_m: 0, width_m: 4, first_floor_m: 0.6, exposed: [...all] } };
  const e = entries(estimateParts(input({ frames, storeys: 1 })));
  const back = e.filter((p) => p.side === "back").map((p) => p.u as number);
  // The home's front is u 0 to 4, so its back is u 8 to 12.
  for (const u of back) {
    expect(u).toBeGreaterThanOrEqual(8);
    expect(u).toBeLessThanOrEqual(12);
  }
  for (const p of e.filter((q) => q.side === "front")) expect(p.u as number).toBeLessThanOrEqual(4);
});

test("stacked homes share a box: the storeys are split and only the lowest has the door", () => {
  const f = { u0_m: 0, width_m: 12, first_floor_m: 0.6, exposed: [...all] };
  const e = estimateParts(input({ ids: ["a", "b"], frames: { a: f, b: f }, storeys: 2 }));
  const mine = (h: string) => entries(e).filter((p) => String(p.id).startsWith(`${h}.`));
  expect(mine("a").some((p) => p.kind === "door")).toBe(true);
  expect(mine("b").some((p) => p.kind === "door")).toBe(false);
  expect(
    new Set(
      mine("a")
        .filter((p) => p.kind === "window")
        .map((p) => p.v),
    ),
  ).toEqual(new Set([0.9]));
  expect(
    new Set(
      mine("b")
        .filter((p) => p.kind === "window")
        .map((p) => p.v),
    ),
  ).toEqual(new Set([3.9]));
});

test("describedSides reads markers and any part on a side, and places a whole-building part by its u", () => {
  const claims = [
    { value: { "a/back": { kind: "side", id: "back", side: "back" } } },
    { value: { "*/f.w": { kind: "window", id: "f.w", side: "front", u: 1, w: 1 } } },
    { value: { "b/x": { kind: "side", id: "x", side: "left", described: false } } },
  ];
  const frames = {
    a: { u0_m: 0, width_m: 6, first_floor_m: 0, exposed: [...all] },
    b: { u0_m: 6, width_m: 6, first_floor_m: 0, exposed: [...all] },
  };
  const d = describedSides(claims, ["a", "b"], {}, frames, 12);
  expect([...d.get("a")!].sort()).toEqual(["back", "front"]);
  expect([...d.get("b")!]).toEqual([]);
});

test("every house of the invented town has estimated parts, and each says so", () => {
  const frame = projector({ lon: 174.78, lat: -41.29, h_m: 0 });
  const rings = [box(-26, 8, -14, 18), box(-6, 8, 6, 18), box(14, 8, 26, 18)];
  const out = estimate({
    settings: {},
    frame,
    buildings: rings.map((ring, i) => ({
      entity_id: `b${i}`,
      stable_key: `k${i}`,
      ring,
      front_bearing_deg: 180,
      values: { "structure.kind": "building" },
    })),
  });
  for (let i = 0; i < rings.length; i++) {
    const row = out.find((x) => x.entity_id === `b${i}` && x.key === "house");
    const house = House.parse(row?.value);
    expect(house.parts.length).toBeGreaterThan(0);
    for (const p of house.parts) expect(p.p[0]).toBe("estimated");
  }
});
