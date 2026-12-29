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
