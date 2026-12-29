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
