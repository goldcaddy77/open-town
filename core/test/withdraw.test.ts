// What a load holds for a look, and how a source is set beside standing facts: the rules that need no database.
// The database side (revoke, remove-pack, detach, the hold itself) is in withdraw-db.test.ts.
import { expect, test } from "bun:test";
import { conflate, type ExistingEntity, type Incoming } from "../src/conflation";
import { reviewIdOf, reviewItems } from "../src/conflation/review";
import { type DriftRow, driftBreaches, formatDrift, toDrift } from "../src/drift";

const ring = (x: number, y: number, w: number, h: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];
const existing = (id: string, over: Partial<ExistingEntity>): ExistingEntity => ({
  id,
  kind: "tree",
  geom: { type: "point", x: 0, y: 0 },
  as_of: "2020-01-01",
  valid_to: null,
  origin: { source_namespace: "census", pack_version: "1" },
  precedence: 80,
  claims: [],
  ...over,
});
const incoming = (over: Partial<Incoming>): Incoming => ({
  source_namespace: "gis",
  pack_version: "2",
  external_id: "x",
  id_stability: "stable",
  kind: "tree",
  geom: { type: "point", x: 0, y: 0 },
  as_of: "2024-06-01",
  precedence: 50,
  ...over,
});

const house = existing("house", {
  kind: "building",
  geom: { type: "polygon", ring: ring(0, 0, 10, 8) },
  as_of: "2015-01-01",
});
const rebuilt = incoming({
  kind: "building",
  external_id: "P9",
  geom: { type: "polygon", ring: ring(-0.5, -0.5, 11, 9) },
  built_year: 2022,
});

test("a house that would be replaced is listed as closed, moved and replaced, and the same load gives the same name", () => {
  const verdict = () =>
    conflate([rebuilt], [house], [{ source_namespace: "gis", external_id: "P9", entity_id: "house" }]);
  const items = reviewItems(verdict());
  expect(items).toEqual([
    { entity: "house", action: "close" },
    // The id the house had goes to the new building: that is a move as well.
    { entity: "house", action: "move", to: "new:gis:P9", record: "gis/P9" },
    { entity: "house", action: "replace", to: "new:gis:P9" },
  ]);
  expect(reviewIdOf("homes", items)).toBe(reviewIdOf("homes", reviewItems(verdict())));
  expect(reviewIdOf("homes", items)).not.toBe(reviewIdOf("other", items));
  expect(reviewIdOf("homes", items)).toMatch(/^[0-9a-f]{12}$/);
});

test("a house split into two is listed as split", () => {
  const items = reviewItems(
    conflate(
      [
        incoming({ ...rebuilt, external_id: "A", geom: { type: "polygon", ring: ring(0, 0, 5, 8) } }),
        incoming({ ...rebuilt, external_id: "B", geom: { type: "polygon", ring: ring(5, 0, 5, 8) } }),
      ],
      [house],
    ),
  );
  expect(items.filter((i) => i.action === "split").map((i) => i.to)).toEqual(["new:gis:A", "new:gis:B"]);
});

test("an id that moves from one tree to another is listed with the record", () => {
  const trees = [
    existing("a", { geom: { type: "point", x: 0, y: 0 } }),
    existing("b", { geom: { type: "point", x: 5, y: 0 } }),
  ];
  const items = reviewItems(
    conflate([incoming({ external_id: "x", geom: { type: "point", x: 5.2, y: 0 } })], trees, [
      { source_namespace: "gis", external_id: "x", entity_id: "a" },
    ]),
  );
  expect(items).toEqual([{ entity: "a", action: "move", to: "b", record: "gis/x" }]);
});

test("a source whose row ids are renumbered every run has no id to move", () => {
  const trees = [
    existing("a", { geom: { type: "point", x: 0, y: 0 } }),
    existing("b", { geom: { type: "point", x: 5, y: 0 } }),
  ];
  const items = reviewItems(
    conflate(
      [incoming({ external_id: "x", id_stability: "none", geom: { type: "point", x: 5.2, y: 0 } })],
      trees,
      [{ source_namespace: "gis", external_id: "x", entity_id: "a" }],
    ),
  );
  expect(items).toEqual([]);
});

test("a record that fits two things almost equally well within the 1 m exclusion is listed, not given to the lower id", () => {
  const trees = [
    existing("a", { geom: { type: "point", x: 0, y: 0 } }),
    existing("b", { geom: { type: "point", x: 1.2, y: 0 } }),
  ];
  const r = conflate([incoming({ external_id: "x", geom: { type: "point", x: 0.6, y: 0 } })], trees);
  expect(r.ambiguous).toEqual([{ source_namespace: "gis", external_id: "x", candidates: ["a", "b"] }]);
  expect(r.matches).toEqual([]);
  expect(r.minted).toEqual([]);
  // A clear winner inside the exclusion still matches.
  const clear = conflate([incoming({ external_id: "y", geom: { type: "point", x: 0.2, y: 0 } })], trees);
  expect(clear.ambiguous).toEqual([]);
  expect(clear.matches.map((m) => m.entity_id)).toEqual(["a"]);
});

test("a load that only adds, matches or stacks parts lists nothing", () => {
  const trees = [existing("a", { geom: { type: "point", x: 0, y: 0 } })];
  expect(
    reviewItems(conflate([incoming({ external_id: "n", geom: { type: "point", x: 30, y: 0 } })], trees)),
  ).toEqual([]);
  expect(
    reviewItems(conflate([incoming({ external_id: "m", geom: { type: "point", x: 0.2, y: 0 } })], trees)),
  ).toEqual([]);
});

// ---- how a source stands against what the town holds ----
const row = (over: Partial<DriftRow>): DriftRow => ({
  key: "building.height_m",
  numbers: 0,
  median_diff: null,
  words: 0,
  words_differ: 0,
  ...over,
});

test("numbers are told by the middle difference and words by the share that disagree", () => {
  expect(toDrift(row({ numbers: 4, median_diff: 1.5 }))).toEqual({
    key: "building.height_m",
    compared: 4,
    medianDiff: 1.5,
    wordShare: null,
  });
  expect(toDrift(row({ key: "address.street", words: 8, words_differ: 2 }))).toEqual({
    key: "address.street",
    compared: 8,
    medianDiff: null,
    wordShare: 0.25,
  });
  expect(toDrift(row({ numbers: 0 })).compared).toBe(0);
});

test("a source is past the limit only for a key it has a limit for, and only above it", () => {
  const drift = [
    toDrift(row({ numbers: 10, median_diff: 3 })),
    toDrift(row({ key: "address.street", words: 10, words_differ: 6 })),
  ];
  expect(driftBreaches(drift, undefined)).toEqual([]);
  expect(driftBreaches(drift, { numbers: {}, word_share: undefined })).toEqual([]);
  expect(driftBreaches(drift, { numbers: { "building.height_m": 3 } })).toEqual([]);
  expect(driftBreaches(drift, { numbers: { "building.height_m": 2.9 } })).toHaveLength(1);
  expect(driftBreaches(drift, { numbers: {}, word_share: 0.5 })[0]).toContain(
    "address.street: 60% of values disagree",
  );
  expect(driftBreaches(drift, { numbers: {}, word_share: 0.6 })).toEqual([]);
});

test("the table names each key with what was compared", () => {
  const text = formatDrift("homes", [toDrift(row({ numbers: 4, median_diff: 1.5 }))]);
  expect(text).toBe("layer homes:\n  building.height_m: 4 compared, middle difference 1.5\n");
  expect(formatDrift("homes", [])).toContain("nothing to set beside standing facts");
});
