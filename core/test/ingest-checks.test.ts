import { expect, test } from "bun:test";
import { LayerSpec } from "@opentown/contracts";
import { HeldSync } from "../src/conflation/store";
import { convertValue } from "../src/ingest";
import {
  checkLayerFile,
  checkRenumbered,
  type History,
  losesTooMuch,
  RefusedFile,
  tooManyBad,
} from "../src/ingest-checks";

const BOX = [-71.2, 42.4, -71.1, 42.5] as const;
const layer = LayerSpec.parse({
  key: "stripes",
  entity_kind: "crosswalk",
  geometry: "line",
  from: "src",
  id: "ID",
  method: "recorded",
  fields: { "crosswalk.width_m": { from: "W", type: "number", unit: "m" }, "crosswalk.style": { from: "S" } },
});
const line = (i: number, swap = false) => {
  const p = [-71.15 + (i % 100) * 0.0001, 42.45 + Math.floor(i / 100) * 0.0001];
  const q = [p[0]! + 0.00005, p[1]!];
  return {
    type: "LineString",
    coordinates: swap
      ? [
          [p[1], p[0]],
          [q[1], q[0]],
        ]
      : [p, q],
  };
};
const rec = (i: number, over: Record<string, unknown> = {}) => ({
  props: { ID: `a${i}`, W: 3, S: "zebra", ...over },
  geometry: line(i) as never,
});
const file = (n: number, history: History = [], make = rec) =>
  checkLayerFile({
    layer,
    records: Array.from({ length: n }, (_, i) => make(i)),
    bbox: BOX,
    attrTypes: new Map([
      ["crosswalk.width_m", "number"],
      ["crosswalk.style", "string"],
    ]),
    history,
    convert: convertValue,
  });
const full = (n: number): History => [file(n).counts];
const said = (c: { reasons: string[] }) => c.reasons.join("|");

test("a good file passes and keeps its counts", () => {
  const c = file(100);
  expect(c.reasons).toEqual([]);
  expect(c.counts.stripes_records).toBe(100);
  expect(c.counts["stripes_col_crosswalk.width_m"]).toBe(100);
});

test("a file cut from 3355 to 20 records is refused", () => {
  expect(said(file(20, full(3355)))).toContain("it holds 20 things where the town was given 3355");
});

test("several small losses add up: the fullest of the last five is the yardstick", () => {
  const h = [file(300).counts, file(280).counts, file(270).counts];
  expect(said(file(255, h))).toContain("where the town was given 300");
  expect(file(255, [file(280).counts]).reasons).toEqual([]);
});

test("the size limit: 20 lost of 200 passes the count test, one more is refused; a small layer loses at most a quarter", () => {
  expect(losesTooMuch(200, 181)).toBe(false); // 19 lost
  expect(losesTooMuch(200, 180)).toBe(false); // 20 lost is not more than 20
  expect(losesTooMuch(200, 179)).toBe(true);
  expect(losesTooMuch(1000, 905)).toBe(false); // 9.5%
  expect(losesTooMuch(20, 15)).toBe(false); // exactly a quarter
  expect(losesTooMuch(20, 14)).toBe(true);
  expect(tooManyBad(5, 20)).toBe(false);
  expect(tooManyBad(6, 20)).toBe(true);
});

test("a column that loses values is refused and named", () => {
  const h = [file(300).counts];
  const c = file(300, h, (i) => rec(i, i < 40 ? { W: "" } : {}));
  expect(said(c)).toContain("column stripes.crosswalk.width_m has 260 values where the town was given 300");
  expect(said(c)).not.toContain("crosswalk.style");
});

test("broken shapes, missing ids and a word where a number belongs are refused with the reason", () => {
  const shapes = file(100, [], (i) =>
    i < 25 ? { ...rec(i), geometry: { type: "LineString", coordinates: [[1]] } as never } : rec(i),
  );
  expect(said(shapes)).toContain("25 of 100 records have a missing or broken shape");
  const none = file(100, [], (i) => (i < 25 ? { ...rec(i), geometry: null as never } : rec(i)));
  expect(said(none)).toContain("broken shape");
  const ids = file(100, [], (i) => rec(i, i < 25 ? { ID: " " } : {}));
  expect(said(ids)).toContain("25 of 100 records have no id");
  const types = file(100, [], (i) => rec(i, i < 25 ? { W: "wide" } : {}));
  expect(said(types)).toContain("column stripes.crosswalk.width_m has 25 values of the wrong type");
  expect(file(100, [], (i) => rec(i, i < 2 ? { W: "wide" } : {})).reasons).toEqual([]);
});

test("a 20 record file with four kinds of damage passes on its own and is refused against a fuller town", () => {
  const c = file(20, [], (i) =>
    i === 0
      ? { ...rec(i), geometry: { type: "Point", coordinates: [] } as never }
      : i === 1
        ? rec(i, { ID: null })
        : i === 2
          ? rec(i, { W: null })
          : i === 3
            ? rec(i, { W: "wide" })
            : rec(i),
  );
  expect(c.reasons).toEqual([]); // 4 of 20 is under a quarter: the size against the town's history decides
  const damaged = (i: number) => (i === 0 ? { ...rec(i), geometry: null as never } : rec(i));
  expect(said(file(20, full(3355), damaged))).toContain("3355");
});

test("the share limit holds at every size: 20 of 21 broken is refused, 2 of 21 is not", () => {
  expect(tooManyBad(20, 21)).toBe(true);
  expect(tooManyBad(20, 25)).toBe(true);
  expect(tooManyBad(2, 21)).toBe(false);
  expect(tooManyBad(21, 200)).toBe(true);
  expect(tooManyBad(20, 200)).toBe(false);
  expect(said(file(25, [], (i) => (i < 20 ? { ...rec(i), geometry: null as never } : rec(i))))).toContain(
    "20 of 25 records have a missing or broken shape",
  );
});

test("the wrong kind of value in a word, yes/no or number column is refused", () => {
  const withCols = (fields: Record<string, unknown>, make: (i: number) => Record<string, unknown>) =>
    checkLayerFile({
      layer: LayerSpec.parse({ ...layer, fields }),
      records: Array.from({ length: 100 }, (_, i) => rec(i, make(i))),
      bbox: BOX,
      attrTypes: new Map(),
      history: [],
      convert: convertValue,
    });
  expect(said(withCols({ "crosswalk.style": { from: "S", type: "string" } }, () => ({ S: 42 })))).toContain(
    "column stripes.crosswalk.style has 100 values of the wrong type",
  );
  expect(
    said(withCols({ "crosswalk.lit": { from: "S", type: "boolean" } }, () => ({ S: "wide" }))),
  ).toContain("crosswalk.lit has 100 values of the wrong type");
  expect(
    said(
      withCols({ "crosswalk.lit": { from: "S", type: "boolean" } }, (i) => ({ S: i % 2 ? "yes" : false })),
    ),
  ).toBe("");
  expect(
    said(withCols({ "crosswalk.width_m": { from: "W", type: "number" } }, () => ({ W: true }))),
  ).toContain("crosswalk.width_m has 100 values of the wrong type");
});

test("the check and the converter accept the same yes/no spellings", () => {
  const col = (word: string) =>
    checkLayerFile({
      layer: LayerSpec.parse({ ...layer, fields: { "crosswalk.lit": { from: "S", type: "boolean" } } }),
      records: Array.from({ length: 20 }, (_, i) => rec(i, { S: word })),
      bbox: BOX,
      attrTypes: new Map(),
      history: [],
      convert: convertValue,
    }).reasons;
  const f = { from: "S", type: "boolean" } as never;
  for (const w of ["y", "yes", "true", "t", "1", "T", " Yes "]) {
    expect(col(w)).toEqual([]);
    expect(convertValue(w, f, "boolean")).toBe(true);
  }
  for (const w of ["n", "no", "false", "f", "0", "F"]) {
    expect(col(w)).toEqual([]);
    expect(convertValue(w, f, "boolean")).toBe(false);
  }
  expect(col("maybe").join()).toContain("wrong type");
});

test("an unclosed polygon ring is a broken shape", () => {
  const ring = [
    [-71.15, 42.45],
    [-71.149, 42.45],
    [-71.149, 42.451],
    [-71.15, 42.451],
  ];
  const poly = (r: number[][]) => ({ ...rec(0), geometry: { type: "Polygon", coordinates: [r] } as never });
  const c = (r: number[][]) =>
    checkLayerFile({
      layer,
      records: [poly(r)],
      bbox: BOX,
      attrTypes: new Map(),
      history: [],
      convert: convertValue,
    });
  expect(c(ring).counts.stripes_broken_shapes).toBe(1);
  expect(c([...ring, ring[0]!]).counts.stripes_broken_shapes).toBeUndefined();
});

test("coordinates that are not longitude and latitude are refused", () => {
  const c = file(30, [], (i) => ({
    ...rec(i),
    geometry: { type: "Point", coordinates: [235000 + i, 900000] } as never,
  }));
  expect(said(c)).toContain("not longitude and latitude");
});

test("swapped coordinates are refused on a first load and the message says so", () => {
  const c = file(30, [], (i) => ({ ...rec(i), geometry: line(i, true) as never }));
  expect(said(c)).toContain("latitude and longitude swapped");
  const away = file(30, [], (i) => ({
    ...rec(i),
    geometry: { type: "Point", coordinates: [10 + i / 100, 10] } as never,
  }));
  expect(said(away)).toContain("30 of 30 records fall outside the town");
  expect(said(away)).not.toContain("swapped");
  // swapped is said on any load, not only the first
  expect(said(file(30, full(30), (i) => ({ ...rec(i), geometry: line(i, true) as never })))).toContain(
    "latitude and longitude swapped",
  );
  // and where the swapped latitude is beyond 90 degrees, so the pair is out of range as written
  const wide = checkLayerFile({
    layer,
    records: Array.from({ length: 30 }, (_, i) => ({
      ...rec(i),
      geometry: { type: "Point", coordinates: [-41.29, 174.78] } as never,
    })),
    bbox: [174.77, -41.3, 174.79, -41.28],
    attrTypes: new Map(),
    history: [],
    convert: convertValue,
  });
  expect(said(wide)).toContain("latitude and longitude swapped");
});

test("a tree of 30 m beside a median of 9 m is an impossible length", () => {
  const tree = LayerSpec.parse({
    ...layer,
    key: "trees",
    fields: { "tree.height_m": { from: "H", type: "number", unit: "m" } },
  });
  const records = Array.from({ length: 10 }, (_, i) => rec(i, { H: i === 0 ? 30 : 9 }));
  const c = checkLayerFile({
    layer: tree,
    records,
    bbox: BOX,
    attrTypes: new Map(),
    history: [],
    convert: convertValue,
  });
  expect(said(c)).toContain("a length of 30 m next to a median of 9 m");
  // the whole file in the wrong unit: the median jumps from the last load's
  const m = (v: number) => records.map((r) => ({ ...r, props: { ...r.props, H: v } }));
  const prior = checkLayerFile({
    layer: tree,
    records: m(9),
    bbox: BOX,
    attrTypes: new Map(),
    history: [],
    convert: convertValue,
  });
  const shifted = checkLayerFile({
    layer: tree,
    records: m(30),
    bbox: BOX,
    attrTypes: new Map(),
    history: [prior.counts],
    convert: convertValue,
  });
  expect(said(shifted)).toContain("the unit m cannot be right");
});

test("tree crowns have long tails: a crown of 20 m beside a median of 5 m passes, one of 40 m does not", () => {
  const crown = (key: string, widest: number) =>
    checkLayerFile({
      layer: LayerSpec.parse({
        ...layer,
        key: "trees",
        fields: { [key]: { from: "C", type: "number", unit: "m" } },
      }),
      records: Array.from({ length: 10 }, (_, i) => rec(i, { C: i === 0 ? widest : 5 })),
      bbox: BOX,
      attrTypes: new Map(),
      history: [],
      convert: convertValue,
    });
  expect(crown("tree.crown_spread_m", 20).reasons).toEqual([]);
  expect(crown("tree.crown_base_m", 22).reasons).toEqual([]);
  expect(said(crown("tree.crown_spread_m", 40))).toContain("a length of 40 m next to a median of 5 m");
});

test("a length column is judged by the attribute's unit when the mapping names none; elevations and wide roads pass", () => {
  const make = (
    key: string,
    over: (i: number) => number,
    units?: Map<string, string>,
    history: History = [],
  ) =>
    checkLayerFile({
      layer: LayerSpec.parse({ ...layer, fields: { [key]: { from: "H", type: "number" } } }),
      records: Array.from({ length: 10 }, (_, i) => rec(i, { H: over(i) })),
      bbox: BOX,
      attrTypes: new Map(),
      attrUnits: units,
      history,
      convert: convertValue,
    });
  const m = new Map([["tree.height_m", "m"]]);
  expect(said(make("tree.height_m", (i) => (i ? 9 : 30), m))).toContain("a length of 30 m");
  expect(make("tree.height_m", (i) => (i ? 9 : 30)).reasons).toEqual([]); // no unit known: not a length
  expect(
    make("height.base_elevation_m", (i) => (i ? 30 : 106), new Map([["height.base_elevation_m", "m"]]))
      .reasons,
  ).toEqual([]);
  expect(
    make("road.row_width_m", (i) => (i ? 12 : 40), new Map([["road.row_width_m", "m"]])).reasons,
  ).toEqual([]);
  expect(said(make("tree.height_m", (i) => (i ? 9 : -2), m))).toContain("below nothing");
  // Every value below nothing gives the one reason, not a second one about a ratio to a negative median.
  expect(make("tree.height_m", () => -2, m).reasons).toHaveLength(1);
  const prior = make("tree.height_m", () => 9, m);
  expect(said(make("tree.height_m", () => 30, m, [prior.counts]))).toContain("the unit m cannot be right");
});

test("renumbered ids are refused: moved more than 10%, or most values changed", () => {
  expect(checkRenumbered("a", { matched: 100, moved: 10, claims: 100, changed: 50 }).reasons).toEqual([]);
  expect(checkRenumbered("a", { matched: 100, moved: 11, claims: 0, changed: 0 }).reasons[0]).toContain(
    "moved more than 5 m",
  );
  expect(checkRenumbered("a", { matched: 100, moved: 0, claims: 100, changed: 51 }).reasons[0]).toContain(
    "values",
  );
  expect(checkRenumbered("a", { matched: 0, moved: 0, claims: 0, changed: 0 })).toEqual({
    counts: {},
    reasons: [],
  });
  expect(checkRenumbered("a", { matched: 10, moved: 1, claims: 4, changed: 0 }).counts.a_ids_moved).toBe(1);
  // one record corrected in a tiny layer is a correction, not a renumbering
  expect(checkRenumbered("a", { matched: 1, moved: 1, claims: 3, changed: 3 }).reasons).toEqual([]);
});

test("a refusal is held like a doubled sync, so the sync puts the version back", () => {
  const e = new RefusedFile("stripes", ["x"]);
  expect(e).toBeInstanceOf(HeldSync);
  expect(e.message).toBe("layer stripes: refused, nothing was changed: x");
});

test("an id column that holds a phone number or an email address stops the file, with the column and a count", () => {
  const c = file(100, [], (i) =>
    rec(i, { ID: i < 2 ? "555-010-0143" : i === 2 ? "zebulon@quillon.invalid" : `a${i}` }),
  );
  expect(c.reasons).toContain("column stripes.ID holds 2 values that read as a phone number");
  expect(c.reasons).toContain("column stripes.ID holds 1 value that reads as an email address");
  expect(said(c)).not.toContain("quillon.invalid");
});
