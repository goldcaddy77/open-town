import { expect, test } from "bun:test";
import { compactHomes, MAX_PUBLISHED_HOMES } from "../src/publish/homes";

const list = (n: number) => ({
  arrangement: "stacked",
  homes: Array.from({ length: n }, (_, i) => ({ number: "1", unit: String(i + 1), label: `1 A ST` })),
});

test("a building at the cap keeps its list as it is", () => {
  const v = list(MAX_PUBLISHED_HOMES);
  expect(compactHomes(v)).toBe(v);
});

test("a 200-unit building publishes a capped list and its whole count", () => {
  const v = compactHomes(list(200)) as { count: number; homes: unknown[] };
  expect(v.count).toBe(200);
  expect(v.homes).toHaveLength(MAX_PUBLISHED_HOMES);
  expect(JSON.stringify(v).length).toBeLessThan(2000);
});

test("one past the cap is cut and counted", () => {
  const v = compactHomes(list(MAX_PUBLISHED_HOMES + 1)) as { count: number; homes: unknown[] };
  expect(v.count).toBe(MAX_PUBLISHED_HOMES + 1);
  expect(v.homes).toHaveLength(MAX_PUBLISHED_HOMES);
});

test("a value that is not a homes list passes through", () => {
  expect(compactHomes(null)).toBeNull();
  expect(compactHomes({ homes: "x" })).toEqual({ homes: "x" });
});
