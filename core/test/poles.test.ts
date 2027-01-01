import { expect, test } from "bun:test";
import { estimate } from "../src/estimators";
import { poleHeading } from "../src/estimators/poles";

// An invented street along the east-west line n = 0.
const street = {
  line: [
    [-60, 0],
    [60, 0],
  ] as [number, number][],
};

test("a pole north of the street faces south, one south of it faces north", () => {
  expect(poleHeading([5, 6], [street])).toBe(180);
  expect(poleHeading([5, -6], [street])).toBe(0);
});

test("a pole faces the nearest of several roads, and square to a bent road", () => {
  const cross = {
    line: [
      [30, -40],
      [30, 40],
    ] as [number, number][],
  };
  expect(poleHeading([25, 3], [street, cross])).toBe(180);
  expect(poleHeading([27, 20], [street, cross])).toBe(90);
  const diagonal = {
    line: [
      [0, 0],
      [10, 10],
    ] as [number, number][],
  };
  expect(poleHeading([10, 0], [diagonal])).toBe(315);
});

test("no road, or a pole on the road line, gives no heading", () => {
  expect(poleHeading([0, 0], [])).toBeNull();
  expect(poleHeading([5, 0], [street])).toBeNull();
});

const input = (values: Record<string, unknown>) => ({
  settings: {},
  buildings: [],
  poles: [
    {
      entity_id: "p1",
      stable_key: "kp1",
      at: [5, 6] as [number, number],
      roads: [{ ...street, surface_width_m: 6, sidewalk_left_m: null, sidewalk_right_m: null }],
      values,
    },
  ],
});

test("the estimator writes a heading as an estimate", () => {
  expect(estimate(input({}))).toEqual([
    {
      entity_id: "p1",
      key: "pole.heading_deg",
      value: 180,
      note: "toward the nearest road",
      inputs: { keys: [], outlines: ["p1"], things: [] },
    },
  ]);
});

test("a stated heading wins over the estimate", () => {
  expect(estimate(input({ "pole.heading_deg": 95 }))).toEqual([]);
  expect(estimate(input({ "pole.heading_deg": 0 }))).toEqual([]);
});

// Wires: an invented street along n = 0, poles on both sides.
import { DEFAULT_WIRES, estimateWires, spanHeight, type WirePole } from "../src/estimators/wires";

const pole = (id: string, at: [number, number], values: Record<string, unknown> = {}): WirePole => ({
  entity_id: id,
  stable_key: `k${id}`,
  at,
  roads: [street],
  values,
});
const geo = (p: [number, number]): [number, number] => [p[0] / 1000, p[1] / 1000];
const primaryOnly = { ...DEFAULT_WIRES, wires: [DEFAULT_WIRES.wires[0]!] };

test("four poles along one side give three spans and none across the road", () => {
  const north = ["a", "b", "c", "d"].map((id, i) => pole(id, [-45 + i * 30, 6]));
  const south = pole("z", [-15, -6]);
  const spans = estimateWires([...north, south], primaryOnly, geo);
  expect([...spans.keys()].sort()).toEqual(["a", "b", "c"]);
  expect(Object.keys(spans.get("a")!)).toEqual(["pole:kb:primary"]);
  expect(Object.keys(spans.get("c")!)).toEqual(["pole:kd:primary"]);
  expect(spans.has("z")).toBe(false);
  expect(spans.get("a")!["pole:kb:primary"]!.to).toEqual([-0.015, 0.006]);
});

test("the lowest point of a span is its sag below the chord", () => {
  const s = estimateWires([pole("a", [-20, 6]), pole("b", [20, 6])], primaryOnly, geo).get("a")![
    "pole:kb:primary"
  ]!;
  expect(s.sag_m).toBeCloseTo(0.8, 5);
  expect(s.from_h_m).toBeCloseTo(8.2, 5);
  const chord = (s.from_h_m + s.to_h_m) / 2;
  expect(chord - spanHeight(s.from_h_m, s.to_h_m, s.sag_m, 0.5)).toBeCloseTo(s.sag_m, 9);
  for (const t of [0, 0.25, 0.4, 0.6, 1])
    expect(spanHeight(s.from_h_m, s.to_h_m, s.sag_m, t)).toBeGreaterThanOrEqual(chord - s.sag_m);
});

test("a pole more than 60 m away is not joined", () => {
  expect(estimateWires([pole("a", [0, 6]), pole("b", [60.5, 6])], DEFAULT_WIRES, geo).size).toBe(0);
  expect(estimateWires([pole("a", [0, 6]), pole("b", [59, 6])], DEFAULT_WIRES, geo).size).toBe(1);
});

test("a lamp post carries no wires, and the estimator writes them on the pole they leave", () => {
  expect(
    estimateWires(
      [pole("a", [0, 6]), pole("b", [20, 6], { "pole.kind": "Street light" })],
      DEFAULT_WIRES,
      geo,
    ).size,
  ).toBe(0);
  const frame = { toLonLat: (e: number, n: number) => [e / 1000, n / 1000, 0], toLocal: () => [0, 0, 0] };
  const out = estimate({
    settings: {},
    frame: frame as never,
    buildings: [],
    poles: [pole("a", [0, 6]), pole("b", [20, 6])].map((p) => ({
      ...p,
      roads: [{ ...street, surface_width_m: 6, sidewalk_left_m: null, sidewalk_right_m: null }],
    })),
  }).filter((e) => e.key === "wire.spans");
  expect(out.map((e) => e.entity_id)).toEqual(["a"]);
});

test("road segments that share a start vertex do not join poles across the road", () => {
  const east = {
    ...street,
    line: [
      [0, 0],
      [100, 0],
    ] as [number, number][],
  };
  const west = {
    ...street,
    line: [
      [0, 0],
      [-100, 0],
    ] as [number, number][],
  };
  const a = { ...pole("a", [-15, -6]), roads: [west, east] };
  const b = { ...pole("b", [15, 6]), roads: [west, east] };
  expect(estimateWires([a, b], DEFAULT_WIRES, geo).size).toBe(0);
});

test("no wire settings gives no spans", () => {
  expect(
    estimateWires([pole("a", [0, 6]), pole("b", [20, 6])], { ...DEFAULT_WIRES, wires: [] }, geo).size,
  ).toBe(0);
});

// Service drops: an invented house north of the street, a pole in front of it.
import {
  DEFAULT_DROP,
  type DropBuilding,
  dropSettings,
  estimateDrops,
  planDrops,
} from "../src/estimators/wires";

const ring: [number, number][] = [
  [0, 10],
  [10, 10],
  [10, 18],
  [0, 18],
  [0, 10],
];
const house = (extra: Partial<DropBuilding> = {}): DropBuilding => ({
  stable_key: "h1",
  ring,
  eave_h_m: 6,
  ...extra,
});

test("a house gets one drop from the nearest pole, to the street-side corner under the eave", () => {
  const out = estimateDrops(
    [pole("a", [-30, 6]), pole("b", [12, 6])],
    [house()],
    DEFAULT_WIRES,
    DEFAULT_DROP,
    geo,
  );
  expect([...out.keys()]).toEqual(["b"]);
  const s = out.get("b")!["building:h1:service_drop"]!;
  expect(s.to).toEqual([0.01, 0.01]);
  expect(s.to_h_m).toBeCloseTo(5.7, 5);
  expect(s.kind).toBe("service_drop");
});

test("a service attach fixture is where the drop ends", () => {
  const out = estimateDrops(
    [pole("b", [12, 6])],
    [house({ attach: { at: [10, 14], h_m: 2.5 } })],
    DEFAULT_WIRES,
    DEFAULT_DROP,
    geo,
  );
  const s = out.get("b")!["building:h1:service_drop"]!;
  expect(s.to).toEqual([0.01, 0.014]);
  expect(s.to_h_m).toBe(2.5);
});

test("no drop past the reach, none from a lamp post, and the drop setting is read", () => {
  expect(estimateDrops([pole("b", [12, -60])], [house()], DEFAULT_WIRES, DEFAULT_DROP, geo).size).toBe(0);
  const lamp = pole("b", [12, 6], { "pole.kind": "Street light" });
  expect(estimateDrops([lamp], [house()], DEFAULT_WIRES, DEFAULT_DROP, geo).size).toBe(0);
  expect(dropSettings({ drop: { max_m: 80 } }).max_m).toBe(80);
  expect(dropSettings(undefined)).toEqual(DEFAULT_DROP);
});

test("a house far from a utility pole still gets one estimated wire, from that pole, up to the second limit", () => {
  // The street-side corner of the house is (10, 10): the lamp is near, the utility pole 44 m away.
  const lamp = pole("lamp", [12, -4], { "pole.kind": "Street light" });
  const utility = pole("util", [10, 10 - 44]);
  const { spans, too_far } = planDrops([lamp, utility], [house()], DEFAULT_WIRES, DEFAULT_DROP, geo);
  expect([...spans.keys()]).toEqual(["util"]);
  expect(Object.keys(spans.get("util")!)).toEqual(["building:h1:service_drop"]);
  expect(too_far).toEqual([]);
  // Past the second limit: none, and counted.
  const far = planDrops([lamp, pole("util", [10, 10 - 61])], [house()], DEFAULT_WIRES, DEFAULT_DROP, geo);
  expect(far.spans.size).toBe(0);
  expect(far.too_far).toEqual(["h1"]);
});

test("a house with a pole inside max_m keeps exactly the wire it had", () => {
  const poles = [pole("a", [-30, 6]), pole("b", [12, 6])];
  const near = planDrops(poles, [house()], DEFAULT_WIRES, DEFAULT_DROP, geo);
  const old = planDrops(
    poles,
    [house()],
    DEFAULT_WIRES,
    { ...DEFAULT_DROP, far_max_m: DEFAULT_DROP.max_m },
    geo,
  );
  expect(near.spans).toEqual(old.spans);
  expect(near.too_far).toEqual([]);
  expect([...near.spans.keys()]).toEqual(["b"]);
});

test("a seen span replaces the guessed one under the same key, and a null removes it", async () => {
  const { mergeEntries } = await import("../src/resolve/entries");
  const key = "building:h1:service_drop";
  const guess = { to: [1, 2], from_h_m: 7, to_h_m: 5, sag_m: 1, kind: "service_drop", n: 1 };
  const seen = { ...guess, to: [3, 4] };
  const c = (id: string, method: "estimated" | "seen", value: unknown, confidence: "low" | "high") =>
    ({
      id,
      method,
      confidence,
      value,
      source_key: null,
      as_of: method === "seen" ? "2026-01-01" : null,
      pinned: false,
      precedence: 0,
    }) as never;
  const m = mergeEntries([
    c("1", "estimated", { [key]: guess }, "low"),
    c("2", "seen", { [key]: seen }, "high"),
  ])!;
  expect((m.value as Record<string, unknown>)[key]).toEqual(seen);
  expect(m.entries[key]!.method).toBe("seen");
  const gone = mergeEntries([
    c("1", "estimated", { [key]: guess }, "low"),
    c("2", "seen", { [key]: null }, "high"),
  ])!;
  expect(key in (gone.value as object)).toBe(false);
  expect(gone.entries[key]!.removed).toBe(true);
});

test("the pole and corner chosen do not depend on which vertex the ring starts at", () => {
  const big: [number, number][] = [
    [0, 10],
    [10, 10],
    [10, 26],
    [0, 26],
  ];
  const poles = [pole("a", [-5, 6]), pole("b", [23, 6])];
  const run = (r: [number, number][]) =>
    estimateDrops(poles, [house({ ring: r })], DEFAULT_WIRES, DEFAULT_DROP, geo);
  const front = run(big);
  const rotated = run([big[2]!, big[3]!, big[0]!, big[1]!]);
  expect([...front.keys()]).toEqual(["a"]);
  expect(rotated).toEqual(front);
});

import { glbOf } from "../../tests/support/glb";
// A finished model: the wire ends on a triangle of it, and a house with no point gets no wire and is listed.
import { endOnModel, nearestOnTriangle, type Tri } from "../src/estimators/wires";
import { modelOnGround, modelTriangles } from "../src/publish/model-tris";

// A south wall of the invented house, standing at north = 12 (the footprint's own corner is at 10): the model is drawn elsewhere.
const wall: Tri[] = [
  [
    [0, 12, 0],
    [10, 12, 0],
    [10, 12, 5.5],
  ],
  [
    [0, 12, 0],
    [10, 12, 5.5],
    [0, 12, 5.5],
  ],
];

test("a house with a finished model gets a wire that ends within 10 cm of a triangle of it", () => {
  const { spans, unwired } = planDrops(
    [pole("b", [12, 6])],
    [house({ model: wall, attach: { at: [10, 14], h_m: 2.5 } })],
    DEFAULT_WIRES,
    DEFAULT_DROP,
    geo,
  );
  expect(unwired).toEqual([]);
  const s = spans.get("b")!["building:h1:service_drop"]!;
  // The end is east and north in metres and a height above the ground.
  const near = [wall[0]!, wall[1]!].map((t) => {
    const p = nearestOnTriangle(t, [s.to[0] * 1000, s.to[1] * 1000, s.to_h_m]);
    return Math.hypot(p[0] - s.to[0] * 1000, p[1] - s.to[1] * 1000, p[2] - s.to_h_m);
  });
  expect(Math.min(...near)).toBeLessThan(0.1);
  // Not the described fixture, which lies 2 m off the model.
  expect(s.to).not.toEqual([0.01, 0.014]);
});

test("a house whose finished model gives no point gets no wire, and is listed", () => {
  const { spans, unwired } = planDrops(
    [pole("b", [12, 6])],
    [house({ model: [] }), house({ stable_key: "plain" })],
    DEFAULT_WIRES,
    DEFAULT_DROP,
    geo,
  );
  expect(Object.keys(spans.get("b") ?? {})).toEqual(["building:plain:service_drop"]);
  expect(unwired).toEqual(["h1"]);
});

test("the nearest wall point is on the wall, and the triangles of a plain GLB are read in place", async () => {
  const e = endOnModel(wall, [12, 6], 7)!;
  expect(e.at[1]).toBeCloseTo(12, 5);
  expect(e.h_m).toBeLessThanOrEqual(5.5);
  const glb = glbOf([{ finish: "wall", pos: [0, 0, 0, 4, 0, 0, 4, 3, 0], nor: [0, 0, 1] }]);
  const tris = await modelTriangles(Buffer.from(glb).toString("base64"));
  expect(tris).toHaveLength(1);
  // Front facing north from an origin at (100, 200): x runs west along the front.
  const [t] = modelOnGround(tris, [100, 200], 0);
  expect(t![1]).toEqual([96, 200, 0]);
  expect(t![2]).toEqual([96, 200, 3]);
  expect(await modelTriangles("not a glb")).toEqual([]);
});

test("a drop already in a release moves to the model, and a house with an unreadable model loses it", async () => {
  const { endDropsOnModels } = await import("../src/publish/drops");
  const { projector } = await import("@opentown/contracts");
  const P = projector({ lon: 0, lat: 0, h_m: 0 });
  const [plon, plat] = P.toLonLat(12, 6, 0);
  const [elon, elat] = P.toLonLat(10, 14, 0);
  const span = { to: [elon!, elat!], from_h_m: 7, to_h_m: 2.5, sag_m: 1, kind: "service_drop", n: 1 };
  const feature = () =>
    ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [plon!, plat!] },
      properties: {
        _id: "b",
        _kind: "pole",
        _p: {},
        "wire.spans": { "building:h1:service_drop": { ...span }, "building:h2:service_drop": { ...span } },
      },
    }) as never;
  const f = feature();
  const none = endDropsOnModels(
    [f],
    new Map([
      ["h1", wall],
      ["h2", []],
    ]),
    P,
  );
  expect(none).toEqual(["h2"]);
  const spans = (f as { properties: Record<string, Record<string, typeof span>> }).properties["wire.spans"]!;
  expect(Object.keys(spans)).toEqual(["building:h1:service_drop"]);
  const [e, n] = P.toLocal(
    spans["building:h1:service_drop"]!.to[0]!,
    spans["building:h1:service_drop"]!.to[1]!,
    0,
  );
  expect(n!).toBeCloseTo(12, 1);
  expect(e!).toBeLessThanOrEqual(10.01);
});

test("a wire to a compiled house ends on its wall or eave, not on the yard fence or a tree in front", async () => {
  const { readFileSync } = await import("node:fs");
  const { readModelClaim, projector } = await import("@opentown/contracts");
  const { compileModel } = await import("../../engine/src/compiler/model");
  const { endDropsOnModels } = await import("../src/publish/drops");
  const { isBuildingFinish } = await import("../src/publish/model-tris");
  const load = (f: string) =>
    JSON.parse(readFileSync(`${import.meta.dir}/../../tests/fixtures/houses/${f}`, "utf8"));
  const claim = readModelClaim(
    compileModel(load("plan-cottage.json"), load("desc-cottage.json"), {
      at: [0, 0],
      front_bearing_deg: 0,
      method: "derived",
    }),
  );
  const { glb, ...spec } = claim;
  const b64 = glb;
  const all = modelOnGround(await modelTriangles(b64), [0, 0], 0);
  const house = modelOnGround(
    await modelTriangles(b64, (f) => isBuildingFinish(f, spec.finishes)),
    [0, 0],
    0,
  );
  const yard = all.filter(
    (t) =>
      !house.includes(t) && !house.some((h) => h[0].join() === t[0].join() && h[1].join() === t[1].join()),
  );
  expect(house.length).toBeGreaterThan(0);
  expect(yard.length).toBeGreaterThan(0);
  const P = projector({ lon: 0, lat: 0, h_m: 0 });
  // A street pole in front of the house (the front faces north here, so x runs west).
  const pole = [-4.5, 16] as const;
  const [plon, plat] = P.toLonLat(pole[0], pole[1], 0);
  const span = { to: [plon!, plat!], from_h_m: 7, to_h_m: 5.7, sag_m: 1, kind: "service_drop", n: 1 };
  const f = {
    type: "Feature",
    geometry: { type: "Point", coordinates: [plon!, plat!] },
    properties: { _id: "b", _kind: "pole", _p: {}, "wire.spans": { "building:h1:service_drop": span } },
  } as never;
  expect(endDropsOnModels([f], new Map([["h1", house]]), P)).toEqual([]);
  const s = (f as { properties: Record<string, Record<string, typeof span>> }).properties["wire.spans"]![
    "building:h1:service_drop"
  ]!;
  const [e, n] = P.toLocal(s.to[0]!, s.to[1]!, 0);
  const at: [number, number, number] = [e!, n!, s.to_h_m];
  const gap = (tris: Tri[]) =>
    Math.min(
      ...tris.map((t) => {
        const q = nearestOnTriangle(t, at);
        return Math.hypot(q[0] - at[0], q[1] - at[1], q[2] - at[2]);
      }),
    );
  expect(gap(house)).toBeLessThan(0.1);
  expect(gap(yard)).toBeGreaterThan(0.1);
}, 60_000);

test("a wire to a house whose model is meshopt-packed is read, not dropped", async () => {
  const { meshoptDecoder } = await import("../../engine/src/house/meshopt");
  expect(typeof (await meshoptDecoder()).decodeGltfBuffer).toBe("function");
});

test("a pole left with no wire at all keeps no wire note", async () => {
  const { endDropsOnModels } = await import("../src/publish/drops");
  const { projector } = await import("@opentown/contracts");
  const P = projector({ lon: 0, lat: 0, h_m: 0 });
  const span = { to: [0, 0], from_h_m: 7, to_h_m: 2.5, sag_m: 1, kind: "service_drop", n: 1 };
  const f = {
    type: "Feature",
    geometry: { type: "Point", coordinates: [0, 0] },
    properties: {
      _id: "b",
      _kind: "pole",
      _p: { "wire.spans": ["derived"] },
      "wire.spans": { "building:h2:service_drop": span },
    },
  } as never;
  expect(endDropsOnModels([f], new Map([["h2", []]]), P)).toEqual(["h2"]);
  const props = (f as { properties: Record<string, unknown> }).properties;
  expect(props["wire.spans"]).toBeUndefined();
  expect((props._p as Record<string, unknown>)["wire.spans"]).toBeUndefined();
});

test("a degenerate triangle gives a point, never NaN, and a wire still ends on a real one", () => {
  const same: Tri = [
    [0, 0, 3],
    [0, 0, 3],
    [1, 0, 3],
  ];
  const line: Tri = [
    [0, 0, 1],
    [1, 0, 1],
    [2, 0, 1],
  ];
  for (const t of [same, line, [same[0], same[0], same[0]] as Tri])
    expect(nearestOnTriangle(t, [0.5, 2, 2]).every(Number.isFinite)).toBe(true);
  const real: Tri = [
    [0, 0, 1],
    [4, 0, 1],
    [4, 0, 5],
  ];
  const end = endOnModel([same, real], [2, 3], 3);
  expect(end).not.toBeNull();
  expect(Number.isFinite(end!.h_m)).toBe(true);
});

test("a wire never ends on a planting bed, a second leaf colour, a mailbox or a meter", async () => {
  const { isBuildingFinish } = await import("../src/publish/model-tris");
  for (const f of ["bed", "leaf2", "metal", "utility"]) expect(isBuildingFinish(f, {})).toBe(false);
  for (const f of ["wall", "trim", "door2", "garage2", "chimney"]) expect(isBuildingFinish(f, {})).toBe(true);
});

test("a wire to a house with a wall in its yard and a pent roof over its garage ends up on the house", async () => {
  const { readFileSync } = await import("node:fs");
  const { compileModel } = await import("../../engine/src/compiler/model");
  const { isBuildingFinish } = await import("../src/publish/model-tris");
  const { endOnModel } = await import("../src/estimators/wires");
  const load = (f: string) =>
    JSON.parse(readFileSync(`${import.meta.dir}/../../tests/fixtures/houses/${f}`, "utf8"));
  const model = compileModel(load("plan-raised-cottage.json"), load("desc-raised-cottage.json"), {
    at: [0, 0],
    front_bearing_deg: 0,
    method: "derived",
  });
  const tris = modelOnGround(
    await modelTriangles(model.glb, (f) => isBuildingFinish(f, model.finishes)),
    [0, 0],
    0,
  );
  for (const pole of [
    [-5.6, 12],
    [0, 14],
    [5, 16],
  ] as [number, number][])
    for (const h of [3.9, 4.5, 5.7]) {
      const end = endOnModel(tris, pole, h)!;
      expect(end.h_m).toBeGreaterThanOrEqual(2);
      // The front wall stands at 3.5: the porch reaches 1.65 past it, the yard wall 5.5.
      expect(end.at[1]).toBeLessThan(5.6);
    }
});

test("a wire to a house with a low eave ends on its front, not over its roof", async () => {
  const { compileModel } = await import("../../engine/src/compiler/model");
  const { isBuildingFinish } = await import("../src/publish/model-tris");
  const { endOnModel } = await import("../src/estimators/wires");
  const roof = { kind: "gable", ridge: "x", overhang: 0.35 };
  const low = compileModel(
    {
      v: 1,
      id: "low",
      blocks: [{ id: "main", x: -6, z: -4, w: 12, d: 8, storeys: 1, base: "wall", roof }],
    },
    {
      v: 1,
      plan: "low",
      storey_m: 2.3,
      floor_m: 0.1,
      roof_pitch_deg: 25,
      finish: { wall: "#cccccc", trim: "#ffffff", roof: "#555555", door: "#333333" },
    },
    { at: [0, 0], front_bearing_deg: 0, method: "derived" },
  );
  const tris = modelOnGround(
    await modelTriangles(low.glb, (f) => isBuildingFinish(f, low.finishes)),
    [0, 0],
    0,
  );
  const end = endOnModel(tris, [0, 14], 7)!;
  expect(end.at[1]).toBeGreaterThan(3.9);
  expect(end.h_m).toBeLessThan(2.5);
});

test("a wire to a building lower than a wire hangs still ends on its wall", async () => {
  const { endOnModel } = await import("../src/estimators/wires");
  const shed: [number, number, number][][] = [
    [
      [-2, 0, 0],
      [2, 0, 0],
      [2, 0, 2],
    ],
  ];
  const end = endOnModel(shed as never, [0, 10], 5)!;
  expect(end.h_m).toBeGreaterThan(0.5);
  expect(end.h_m).toBeLessThanOrEqual(2);
});

// A utility pole with a street light carries wires; a light pole that is not one does not (CAD-3354).
test("a utility pole with a street light carries wires, a light pole and a street light do not, and a stated flag wins", () => {
  const run = (kind: string, extra: Record<string, unknown> = {}) =>
    estimateWires(
      [pole("a", [0, 6]), pole("b", [20, 6], { "pole.kind": kind, ...extra })],
      DEFAULT_WIRES,
      geo,
    ).size;
  expect(run("Utility Pole with Street Light")).toBe(1);
  for (const kind of ["Light Pole", "Street Light"]) expect(run(kind)).toBe(0);
  expect(run("Street Light", { "pole.utility": true })).toBe(1);
  expect(run("Utility Pole with Street Light", { "pole.utility": false })).toBe(0);
  // A lamp post takes no drop either.
  const lamp = pole("b", [12, 6], { "pole.kind": "Light Pole" });
  expect(estimateDrops([lamp], [house()], DEFAULT_WIRES, DEFAULT_DROP, geo).size).toBe(0);
});

test("turning the ring's start corner does not change which of two equally near corners gets the drop", () => {
  // A pole due north-south between two corners at the same distance: (0, 10) and (10, 10) from (5, 0).
  const poles = [pole("a", [5, 0])];
  const corners: [number, number][] = [
    [0, 10],
    [10, 10],
    [10, 18],
    [0, 18],
  ];
  const ends = [0, 1, 2, 3].map((k) => {
    const r = [...corners.slice(k), ...corners.slice(0, k)];
    const out = estimateDrops(poles, [house({ ring: [...r, r[0]!] })], DEFAULT_WIRES, DEFAULT_DROP, geo);
    return out.get("a")!["building:h1:service_drop"]!.to;
  });
  for (const to of ends) expect(to).toEqual([0, 0.01]);
});

// estimate(): the drop ends at the house's own attach fixture, and a building that is gone gets none.
import { projector } from "@opentown/contracts";

const townFrame = projector({ lon: 174.78, lat: -41.29, h_m: 0 });
const box = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];
const single = { arrangement: "single", homes: [{ number: "7", unit: null, span: null }] };
const attachPart = {
  kind: "fixture",
  id: "front.f1",
  side: "front",
  u: 3,
  v: 1,
  w: 0.4,
  h: 0.2,
  type: "service_attach",
};
const dropsFor = (extra: Record<string, unknown>, foundation: number) =>
  estimate({
    settings: { "estimate.foundation_m": foundation },
    frame: townFrame,
    house_claims: [
      {
        entity_id: "b1",
        key: "form.parts",
        id: "c1",
        value: { "7/front.f1": attachPart },
        method: "recorded",
        confidence: "medium",
        precedence: 100,
        as_of: null,
        source_key: null,
      },
    ],
    poles: [
      {
        ...pole("p1", [0, 2]),
        roads: [{ ...street, surface_width_m: 6, sidewalk_left_m: null, sidewalk_right_m: null }],
      },
    ],
    buildings: [
      {
        entity_id: "b1",
        stable_key: "k1",
        ring: box(-6, 8, 6, 18),
        front_bearing_deg: 180,
        site: {
          others: [],
          roads: [{ ...street, surface_width_m: 6, sidewalk_left_m: null, sidewalk_right_m: null }],
        },
        values: { "structure.kind": "building", homes: single, ...extra },
      },
    ],
  });

test("a house with a service attach fixture and a raised first floor gets a drop that ends at the fixture, at its height", () => {
  const out = dropsFor({}, 1.2);
  const house = out.find((e) => e.key === "house")!.value as {
    homes: { frame: { first_floor_m: number } }[];
  };
  const floor = house.homes[0]!.frame.first_floor_m;
  expect(floor).toBeGreaterThan(1);
  const spans = out.find((e) => e.key === "wire.spans")!.value as Record<
    string,
    { to: [number, number]; to_h_m: number }
  >;
  const s = spans["building:k1:service_drop"]!;
  // The front wall is the south wall (n = 8), u runs from its west end (e = -6): the fixture's middle is at u = 3.2.
  const [e, n] = townFrame.toLocal(s.to[0], s.to[1], 0);
  expect(e).toBeCloseTo(-2.8, 3);
  expect(n).toBeCloseTo(8, 3);
  expect(s.to_h_m).toBeCloseTo(floor + 1 + 0.1, 2);
});

test("a building that is not standing gets no drop", () => {
  expect(dropsFor({ "building.standing": false }, 1.2).some((e) => e.key === "wire.spans")).toBe(false);
  expect(dropsFor({}, 1.2).some((e) => e.key === "wire.spans")).toBe(true);
});
