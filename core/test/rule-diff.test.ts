import { expect, test } from "bun:test";
import type { Candidate } from "../src/resolve/pick";
import { formatRuleDiff, outlineSwitches, ruleDiff } from "../src/resolve/rule-diff";

const row = (id: string, entity: string, over: Partial<Candidate & { key: string }> = {}) => ({
  id,
  entity_id: entity,
  key: "wall.material",
  value: id,
  method: "recorded" as const,
  confidence: "medium" as const,
  precedence: 10,
  as_of: null,
  source_key: "town",
  ...over,
});

test("a fact that switches is listed by key and pair of sources; one that does not is not", () => {
  const rows = [
    // a newer record from a lower-ranked pack now beats an older one from a higher-ranked pack
    row("a1", "h1", { precedence: 90, as_of: "2010-01-01", source_key: "old" }),
    row("a2", "h1", { precedence: 10, as_of: "2024-01-01", source_key: "new" }),
    row("b1", "h2", { precedence: 90, as_of: "2010-01-01", source_key: "old" }),
    row("b2", "h2", { precedence: 10, as_of: "2024-01-01", source_key: "new" }),
    // unchanged: the stronger method wins under both
    row("c1", "h3", { method: "measured", source_key: "survey" }),
    row("c2", "h3", { as_of: "2024-01-01" }),
  ];
  const out = ruleDiff(rows, new Map(), (id) => `house-${id}`);
  expect(out).toEqual([
    { key: "wall.material", from: "old", to: "new", count: 2, examples: ["house-h1", "house-h2"] },
  ]);
  expect(formatRuleDiff("t", out)).toBe(
    "t: 2 facts change under the new order\n  wall.material: old -> new: 2 (house-h1, house-h2)\n",
  );
  expect(formatRuleDiff("t", [])).toBe("t: no fact changes under the new order\n");
});

test("a photo and a sighting no longer differ by method alone: the newer one now wins", () => {
  const out = ruleDiff(
    [
      row("p", "h1", { method: "observed_photo", as_of: "2020-01-01", source_key: "photo" }),
      row("s", "h1", { method: "seen", as_of: "2025-01-01", source_key: "visit" }),
    ],
    new Map(),
    (id) => id,
  );
  expect(out).toMatchObject([{ from: "photo", to: "visit", count: 1 }]);
});

test("a switch of heights as a set, and a dropped colour word all show", () => {
  const k = (key: string, id: string, source_key: string, as_of: string | null, over = {}) =>
    row(id, "h1", { key, source_key, as_of, ...over });
  const out = ruleDiff(
    [
      // A has a newer base and eave; B has all three: the set moves from A to B
      k("height.base_elevation_m", "a-base", "A", "2025-01-01"),
      k("height.eave_elevation_m", "a-eave", "A", "2025-01-01"),
      k("height.base_elevation_m", "b-base", "B", "2020-01-01"),
      k("height.eave_elevation_m", "b-eave", "B", "2020-01-01"),
      k("height.top_elevation_m", "b-top", "B", "2020-01-01"),
      k("wall.color", "c1", "A", "2025-01-01"),
      k("wall.color", "c2", "B", "2020-01-01", { value: "#00ff00" }),
      k("wall.color_word", "w1", "B", "2020-01-01"),
    ],
    new Map(),
    (id) => id,
  );
  const has = (key: string, from: string, to: string) =>
    out.some((s) => s.key === key && s.from === from && s.to === to);
  expect(has("height.base_elevation_m", "A", "B")).toBe(true);
  expect(has("height.eave_elevation_m", "A", "B")).toBe(true);
  expect(has("wall.color_word", "B", "(none)")).toBe(true);
});

test("a top raised to its eave keeps its claim but is listed once, from its source to an estimate", () => {
  const k = (key: string, id: string, value: number) =>
    row(id, "h1", { key, value, source_key: "A", method: "measured" });
  const out = ruleDiff(
    [
      k("height.base_elevation_m", "b", 10),
      k("height.eave_elevation_m", "e", 18),
      k("height.top_elevation_m", "t", 17.5),
    ],
    new Map(),
    (id) => id,
  );
  expect(out).toEqual([
    { key: "height.top_elevation_m", from: "A", to: "A (estimated)", count: 1, examples: ["h1"] },
  ]);
});

test("an outline that switches is listed under its role", () => {
  const o = (id: string, precedence: number, as_of: string, source_key: string) => ({
    ...row(id, "h1", { precedence, as_of, source_key }),
    role: "footprint",
  });
  const out = outlineSwitches(
    [o("g1", 90, "2010-01-01", "old"), o("g2", 10, "2024-01-01", "new")],
    (id) => id,
  );
  expect(out).toEqual([{ key: "outline.footprint", from: "old", to: "new", count: 1, examples: ["h1"] }]);
});

test("an outline a finished house keeps is never listed as a switch", () => {
  const o = (id: string, precedence: number, as_of: string, source_key: string) => ({
    ...row(id, "h1", { precedence, as_of, source_key }),
    role: "footprint",
  });
  const rows = [o("g1", 90, "2010-01-01", "old"), o("g2", 10, "2024-01-01", "new")];
  expect(outlineSwitches(rows, (id) => id, new Set(["h1"]))).toEqual([]);
  expect(outlineSwitches(rows, (id) => id, new Set(["h2"]))).toHaveLength(1);
});

test("a reviewed house's outline that the build-year rule replaces is listed; an unreviewed one is not", () => {
  const o = (id: string, method: "measured" | "recorded", as_of: string, source_key: string) => ({
    ...row(id, "h1", { method, as_of, source_key }),
    role: "footprint",
    precision: "day" as const,
  });
  const rows = [o("A", "measured", "2000-01-01", "old"), o("N", "recorded", "2015-01-01", "new")];
  const era = (reviewed: boolean) => ({ builtYear: () => 2005, reviewed: () => reviewed });
  expect(outlineSwitches(rows, (id) => id, undefined, era(true))).toEqual([
    { key: "outline.footprint", from: "old", to: "new", count: 1, examples: ["h1"] },
  ]);
  expect(outlineSwitches(rows, (id) => id, undefined, era(false))).toEqual([]);
  expect(outlineSwitches(rows, (id) => id, new Set(["h1"]), era(true))).toEqual([]);
});
