import { expect, test } from "bun:test";
import type { Candidate } from "../src/resolve/pick";
import { formatRuleDiff, ruleDiff } from "../src/resolve/rule-diff";

const row = (id: string, entity: string, over: Partial<Candidate> = {}) => ({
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
