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
    { entity_id: "p1", key: "pole.heading_deg", value: 180, note: "toward the nearest road" },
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
import { DEFAULT_DROP, type DropBuilding, dropSettings, estimateDrops } from "../src/estimators/wires";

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
