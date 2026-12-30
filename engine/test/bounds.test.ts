import { expect, test } from "bun:test";
import { confine } from "../src/bounds";

const area: [number, number][][] = [
  [
    [0, 0],
    [100, 0],
    [100, 60],
    [0, 60],
  ],
];

test("a visitor walking toward a street stretch past the edge stops at the edge", () => {
  // The street's stretch runs on north of the area's edge at n = 60; walk toward it in small steps.
  let p: [number, number] = [50, 50];
  for (let i = 0; i < 100; i++) p = confine(area, p, [p[0], p[1] + 0.5]);
  expect(p[1]).toBeLessThanOrEqual(60);
  expect(p[1]).toBeGreaterThan(59);
});

test("a diagonal step into the edge slides along it", () => {
  expect(confine(area, [50, 59.9], [51, 61])).toEqual([51, 59.9]);
  expect(confine(area, [99.9, 30], [101, 31])).toEqual([99.9, 31]);
});

test("a step inside, or from outside, is not held", () => {
  expect(confine(area, [10, 10], [11, 11])).toEqual([11, 11]);
  expect(confine(area, [-5, 10], [-6, 10])).toEqual([-6, 10]);
  expect(confine([], [10, 10], [500, 500])).toEqual([500, 500]);
});

test("a slide goes through the caller's own collision", () => {
  // A building holds the along-east slide: the visitor stays put rather than end inside it.
  const step = (de: number, dn: number): [number, number] => (de ? [50, 59.9] : [50 + de, 59.9 + dn]);
  expect(confine(area, [50, 59.9], [51, 61], step)).toEqual([50, 59.9]);
});
