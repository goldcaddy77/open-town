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

test("parts are in the home's own box on every side: u starts at 0 and stays inside the home", () => {
  const frames = { "7": { u0_m: 6, width_m: 4, first_floor_m: 0.6, exposed: [...all] } };
  const e = entries(estimateParts(input({ frames, storeys: 1 })));
  for (const p of e.filter((q) => q.side === "front" || q.side === "back")) {
    expect(p.u as number).toBeGreaterThanOrEqual(0);
    expect((p.u as number) + (p.w as number)).toBeLessThanOrEqual(4 + 1e-9);
  }
  for (const p of e.filter((q) => q.side === "left" || q.side === "right"))
    expect((p.u as number) + (p.w as number)).toBeLessThanOrEqual(10 + 1e-9);
});

test("stacked homes share a box: the storeys are split and each has its own ground door", () => {
  const f = { u0_m: 0, width_m: 12, first_floor_m: 0.6, exposed: [...all] };
  const e = estimateParts(input({ ids: ["a", "b"], frames: { a: f, b: f }, storeys: 2 }));
  const mine = (h: string) => entries(e).filter((p) => String(p.id).startsWith(`${h}.`));
  const doorU = (h: string) =>
    mine(h)
      .filter((p) => p.kind === "door")
      .map((p) => p.u);
  expect(doorU("a")).toHaveLength(1);
  expect(doorU("b")).toHaveLength(1);
  expect(doorU("a")).not.toEqual(doorU("b"));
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

test("more stacked homes than storeys: a storey belongs to at most one home", () => {
  const f = { u0_m: 0, width_m: 12, first_floor_m: 0.6, exposed: [...all] };
  const e = estimateParts(input({ ids: ["a", "b", "c"], frames: { a: f, b: f, c: f }, storeys: 2 }));
  const windows = entries(e).filter((p) => p.kind === "window");
  const keys = windows.map((p) => `${p.side}/${p.u}/${p.v}`);
  expect(new Set(keys).size).toBe(keys.length);
});

test("windows stay under the eave on a low-walled house", () => {
  const e = entries(estimateParts(input({ storeys: 2, above_floor_m: 4.6 })));
  for (const p of e.filter((q) => q.kind === "window"))
    expect((p.v as number) + (p.h as number)).toBeLessThanOrEqual(4.6);
});

test("a plan's described side counts for a mirrored home on the other side", () => {
  const plan = [
    { value: { w: { kind: "window", id: "w", side: "left", u: 1, v: 1, w: 1, h: 1, type: "double_hung" } } },
  ];
  const flat = describedSides([], ["7"], { "7": plan });
  const flipped = describedSides([], ["7"], { "7": plan }, {}, 0, { "7": true });
  expect([...flat.get("7")!]).toEqual(["left"]);
  expect([...flipped.get("7")!]).toEqual(["right"]);
});

test("a mirrored home's own side is not flipped again", () => {
  const plan = [
    {
      value: { w1: { kind: "window", id: "w1", side: "left", u: 1, v: 1, w: 1, h: 1, type: "double_hung" } },
    },
  ];
  const full = {
    value: {
      "7/w1": { kind: "window", id: "w1", side: "right", u: 1, v: 1, w: 1, h: 1, type: "double_hung" },
    },
  };
  const partial = { value: { "7/w1": { kind: "window", side: "right", shutters: true } } };
  for (const own of [full, partial])
    expect([...describedSides([own] as never, ["7"], { "7": plan }, {}, 0, { "7": true }).get("7")!]).toEqual(
      ["right"],
    );
});

test("an entry a stronger claim removed does not describe its side", () => {
  const weak = {
    id: "a",
    method: "estimated",
    confidence: "low",
    precedence: 0,
    value: { "7/x": { kind: "window", id: "x", side: "back", u: 1, v: 1, w: 1, h: 1, type: "double_hung" } },
  };
  const strong = { id: "b", method: "seen", confidence: "high", precedence: 100, value: { "7/x": null } };
  expect([...describedSides([weak, strong] as never, ["7"]).get("7")!]).toEqual([]);
});

test("describedSides reads markers and any part on a side, and places a whole-building part by its u", () => {
  const claims = [
    { value: { "a/back": { kind: "side", id: "back", side: "back" } } },
    {
      value: {
        "*/f.w": { kind: "window", id: "f.w", side: "front", u: 1, v: 1, w: 1, h: 1, type: "double_hung" },
      },
    },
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

test("a half storey gets no window row of its own, and a low eave keeps windows tall enough", () => {
  const rows = (o: Partial<Parameters<typeof estimateParts>[0]>) =>
    new Set(
      entries(estimateParts(input(o)))
        .filter((p) => p.kind === "window" && p.side === "back")
        .map((p) => p.v),
    );
  expect(rows({ storeys: 1.5, storey_m: 3 }).size).toBe(1);
  expect(rows({ storeys: 2.5, storey_m: 3 }).size).toBe(2);
  // Under a 2.2 m wall a second row would be a slit: one row, with a window at least 0.8 m tall.
  const low = entries(estimateParts(input({ storeys: 2, above_floor_m: 2.2 }))).filter(
    (p) => p.kind === "window",
  );
  expect(new Set(low.map((p) => p.v)).size).toBe(1);
  expect(Math.min(...low.map((p) => p.h as number))).toBeGreaterThanOrEqual(0.8);
});

test("a window row that reaches the door's height keeps clear of the door", () => {
  const e = entries(estimateParts(input({ storeys: 2, storey_m: 2.0 })));
  const door = e.find((p) => p.kind === "door")!;
  const clash = e.filter(
    (p) =>
      p.kind === "window" &&
      p.side === "front" &&
      (p.v as number) < (door.h as number) &&
      (p.u as number) + (p.w as number) > (door.u as number) &&
      (p.u as number) < (door.u as number) + (door.w as number),
  );
  expect(clash).toEqual([]);
});

test("an invalid merged part, or one the home's own claim removes from its plan, describes no side", () => {
  const bad = [{ value: { "7/x": { kind: "window", id: "x", side: "front" } } }];
  expect([...describedSides(bad, ["7"]).get("7")!]).toEqual([]);
  const plan = [{ value: { s: { kind: "side", id: "s", side: "left" } } }];
  expect([...describedSides([], ["7"], { "7": plan }).get("7")!]).toEqual(["left"]);
  const removed = [{ value: { "7/s": null } }];
  expect([...describedSides(removed, ["7"], { "7": plan }).get("7")!]).toEqual([]);
});

test("a home that confirms or tunes its plan's front parts still has a described front", () => {
  const plan = [
    {
      value: {
        d1: { kind: "door", id: "d1", side: "front", u: 1, v: 0, w: 1, h: 2, type: "panel" },
        w1: { kind: "window", id: "w1", side: "front", u: 3, v: 1, w: 1, h: 1, type: "double_hung" },
      },
    },
  ];
  const agrees = [{ value: { "7/d1": { agrees: "abc" }, "7/w1": { agrees: "abc" } } }];
  const tuned = [
    { value: { "7/d1": { kind: "door", glass: true }, "7/w1": { kind: "window", shutters: true } } },
  ];
  expect([...describedSides(agrees as never, ["7"], { "7": plan }).get("7")!]).toEqual(["front"]);
  expect([...describedSides(tuned as never, ["7"], { "7": plan }).get("7")!]).toEqual(["front"]);
  const removed = [{ value: { "7/d1": null, "7/w1": null } }];
  expect([...describedSides(removed as never, ["7"], { "7": plan }).get("7")!]).toEqual([]);
});

test("a wall at or below the floor level gets no estimated window", () => {
  const e = entries(estimateParts(input({ storeys: 2, above_floor_m: 0 })));
  expect(e.filter((p) => p.kind === "window")).toHaveLength(0);
});

test("a weak own guess does not outrank a confirmed plan patch when counting described sides", () => {
  const planned = {
    id: "p1",
    value: {
      "front.w1": {
        kind: "window",
        id: "front.w1",
        side: "front",
        u: 1,
        v: 0.9,
        w: 1,
        h: 1.3,
        type: "double_hung",
      },
    },
    method: "seen",
    cap: 0,
  };
  const guess = { id: "o1", value: { "7/front.w1": null }, method: "estimated" };
  const sure = { id: "o2", value: { "7/front.w1": null }, method: "seen" };
  expect([...describedSides([guess] as never, ["7"], { "7": [planned] as never }).get("7")!]).toEqual([
    "front",
  ]);
  expect([...describedSides([sure] as never, ["7"], { "7": [planned] as never }).get("7")!]).toEqual([]);
});

test("an own recorded removal outranks a plan patch capped at a guess, and holds beneath a confirmed one", () => {
  const w = { kind: "window", id: "x", side: "back", u: 1, v: 1, w: 1, h: 1, type: "double_hung" };
  const planClaim = (cap: 0 | 1 | 2) => ({
    id: "p",
    method: "seen",
    confidence: "high",
    precedence: 0,
    cap,
    value: { x: w },
  });
  const removal = { id: "o", method: "recorded", confidence: "high", precedence: 0, value: { "7/x": null } };
  // a plan capped at a guess (rung 6) loses to the own recorded removal (rung 3)
  expect([...describedSides([removal] as never, ["7"], { "7": [planClaim(2)] as never }).get("7")!]).toEqual(
    [],
  );
  // a confirmed plan patch (rung 2) beats it
  expect([...describedSides([removal] as never, ["7"], { "7": [planClaim(0)] as never }).get("7")!]).toEqual([
    "back",
  ]);
});

test("a confirmed plan removal outranks a weaker own part under the same key", () => {
  const w = { kind: "window", id: "x", side: "back", u: 1, v: 1, w: 1, h: 1, type: "double_hung" };
  const planned = { id: "p", method: "seen", confidence: "high", precedence: 0, cap: 0, value: { x: null } };
  for (const method of ["recorded", "estimated"]) {
    const own = { id: "o", method, confidence: "high", precedence: 0, value: { "7/x": w } };
    expect([...describedSides([own] as never, ["7"], { "7": [planned] as never }).get("7")!]).toEqual([]);
  }
});
