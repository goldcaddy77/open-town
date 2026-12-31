// The day a fact was true: read strictly, never an edit or load day, never invented. All of it runs without
// a database (the reopening of a fact with a newer date is in intervals-db.test.ts).
import { describe, expect, test } from "bun:test";
import { type LayerDate, layerDateOf, PackManifest, TrueDate } from "@opentown/contracts";
import { type Alias, conflate, type ExistingEntity, type Incoming } from "../src/conflation";
import { applyDerive } from "../src/resolve";
import { reviewCorrections } from "../src/resolve/corrections";
import type { Winner } from "../src/resolve/pick";
import { newestDate, readTrueDate, storedTrueDateText } from "../src/true-date";

const FETCH = "2026-12-31";
const col = (format: "iso" | "year" | "epoch_ms", precision: "day" | "month" | "year" | "range" = "day") =>
  ({ kind: "column", column: "when", format, precision }) satisfies LayerDate;

describe("readTrueDate", () => {
  const read = (raw: unknown, spec: LayerDate & { kind: "column" }) => readTrueDate(raw, spec, FETCH);

  test("reads a day, with or without a time of day", () => {
    expect(read("2021-03-04", col("iso"))).toEqual({ date: "2021-03-04" });
    expect(read("2021-03-04T10:20:30Z", col("iso"))).toEqual({ date: "2021-03-04" });
  });

  test("a bare number is refused unless the pack says year or milliseconds", () => {
    expect(read(2021, col("iso"))).toEqual({ unreadable: true });
    expect(read("2021", col("iso"))).toEqual({ unreadable: true });
    expect(read(1609459200000, col("iso"))).toEqual({ unreadable: true });
    expect(read(2021, col("year", "year"))).toEqual({ date: "2021-01-01" });
    expect(read(1609459200000, col("epoch_ms"))).toEqual({ date: "2021-01-01" });
  });

  test("a number is never read as the year 1970", () => {
    expect(read(2021, col("epoch_ms"))).toEqual({ date: "1970-01-01" }); // declared milliseconds: that is what it says
    expect(read(2021, col("iso"))).toEqual({ unreadable: true }); // undeclared: refused, not 1970
    expect(read(21, col("year", "year"))).toEqual({ unreadable: true });
    expect(read(2021.5, col("year", "year"))).toEqual({ unreadable: true });
  });

  test("a day that does not exist is unreadable", () => {
    expect(read("2021-02-30", col("iso"))).toEqual({ unreadable: true });
    expect(read("2021-13-01", col("iso"))).toEqual({ unreadable: true });
    expect(read("2023-02-29", col("iso"))).toEqual({ unreadable: true });
    expect(read("2024-02-29", col("iso"))).toEqual({ date: "2024-02-29" });
  });

  test("a day after the fetch day is unreadable, the fetch day itself is not", () => {
    expect(read("2027-01-01", col("iso"))).toEqual({ unreadable: true });
    expect(read(FETCH, col("iso"))).toEqual({ date: FETCH });
    expect(read(2999, col("year", "year"))).toEqual({ unreadable: true });
  });

  test("nothing there is missing, not unreadable", () => {
    expect(read(null, col("iso"))).toEqual({ missing: true });
    expect(read(undefined, col("iso"))).toEqual({ missing: true });
    expect(read("  ", col("iso"))).toEqual({ missing: true });
    expect(read("soon", col("iso"))).toEqual({ unreadable: true });
  });

  test("a month, a year and a range store the first day of their span", () => {
    expect(read("2021-07", col("iso", "month"))).toEqual({ date: "2021-07-01" });
    expect(read("2021-07-19", col("iso", "month"))).toEqual({ date: "2021-07-19" });
    expect(read("2021-13", col("iso", "month"))).toEqual({ unreadable: true });
    expect(read("2021", col("iso", "year"))).toEqual({ date: "2021-01-01" });
    expect(read("2018-03-04/2019-01-01", col("iso", "range"))).toEqual({ date: "2018-03-04" });
    expect(read("2018-03-04/2019-01-01", col("iso", "day"))).toEqual({ unreadable: true });
    expect(read("2018-03-04/2018-02-30", col("iso", "range"))).toEqual({ unreadable: true });
    expect(read("2018-03-04/2099-01-01", col("iso", "range"))).toEqual({ unreadable: true });
    expect(read("2018-03-04/garbage", col("iso", "range"))).toEqual({ unreadable: true });
    expect(read("2019-01-01/2018-03-04", col("iso", "range"))).toEqual({ unreadable: true });
    expect(read("2018-03-04", col("iso", "range"))).toEqual({ unreadable: true });
    expect(read("2018-03-04/2018-03-04", col("iso", "range"))).toEqual({ date: "2018-03-04" });
  });
});

describe("a layer's date in the manifest", () => {
  test("says a column, a fixed day or unknown, with its precision; a layer that says nothing is unknown", () => {
    expect(layerDateOf({})).toEqual({ kind: "unknown" });
    expect(layerDateOf({ true_date: { unknown: true } })).toEqual({ kind: "unknown" });
    expect(layerDateOf({ true_date: { fixed: "2001-06-30", precision: "day" } })).toEqual({
      kind: "fixed",
      date: "2001-06-30",
      precision: "day",
    });
    expect(layerDateOf({ true_date: { column: "d", format: "year", precision: "year" } })).toEqual({
      kind: "column",
      column: "d",
      format: "year",
      precision: "year",
    });
  });

  test("the source's edit day is read as unknown; an older fixed day still reads", () => {
    expect(layerDateOf({ geometry_as_of: "source_edit_date" })).toEqual({ kind: "unknown" });
    expect(layerDateOf({ geometry_as_of: "2024-01-01" })).toMatchObject({
      kind: "fixed",
      date: "2024-01-01",
    });
  });

  test("a fixed date must exist and match its precision", () => {
    expect(TrueDate.safeParse({ fixed: "2021-02-30" }).success).toBe(false);
    expect(TrueDate.safeParse({ fixed: "2021-05-02", precision: "month" }).success).toBe(false);
    expect(TrueDate.safeParse({ fixed: "2021-05-01", precision: "month" }).success).toBe(true);
    expect(TrueDate.safeParse({ fixed: "2021-05-01", precision: "year" }).success).toBe(false);
    expect(TrueDate.safeParse({ fixed: "2021-01-01", precision: "year" }).success).toBe(true);
    expect(TrueDate.safeParse({ unknown: true, column: "d" }).success).toBe(false);
  });

  test("a layer cannot name both the new date and the retired one", () => {
    const layer = {
      key: "things",
      entity_kind: "thing",
      geometry: "point",
      from: "s",
      id: "id",
      method: "measured",
      true_date: { unknown: true },
      geometry_as_of: "2024-01-01",
    };
    const m = {
      name: "x",
      version: "1.0.0",
      kind: "layer",
      title: "X",
      sources: [
        { key: "s", connector: "geojson-file", title: "S", publisher: "P", license: "l", path: "a.geojson" },
      ],
      layers: [layer],
    };
    expect(PackManifest.safeParse(m).success).toBe(false);
  });
});

describe("storedTrueDateText", () => {
  test("keeps a stored date only for a layer that declares one, a pack's own claim or a derived value", () => {
    const sqlText = storedTrueDateText("c", "v");
    expect(sqlText).toContain("'manifest/%'");
    expect(sqlText).toContain("'resolve'");
    expect(sqlText).toContain("true_date");
    expect(sqlText).toContain("geometry_as_of");
    // The aliases are the caller's: the same text works for outlines and claims.
    expect(storedTrueDateText("g", "gv")).toContain("g.as_of");
  });
});

describe("newestDate", () => {
  test("takes the newest known date and ignores unknown ones", () => {
    expect(newestDate(["2020-01-01", null, "2022-05-05", undefined])).toBe("2022-05-05");
    expect(newestDate([null, undefined])).toBeNull();
    expect(newestDate([])).toBeNull();
  });
});

describe("a fact joined from several others", () => {
  test("takes the newest of their dates, and unknown only when none is known", () => {
    const w = (
      id: string,
      value: unknown,
      as_of: string | null,
      edited_on: string | null = null,
    ): Winner => ({
      id,
      value,
      method: "recorded",
      confidence: "medium",
      precedence: 10,
      as_of,
      edited_on,
      source_key: null,
      disputed: false,
    });
    const run = (a: string | null, b: string | null) =>
      applyDerive(
        [
          {
            entity_kind: "building",
            key: "k",
            via: "contains",
            from_key: "k",
            rule: "join_distinct",
            strength: "derived",
          },
        ],
        new Map([
          ["b", "building"],
          ["p1", "address"],
          ["p2", "address"],
        ]),
        [
          { from: "b", to: "p1", rel: "contains" },
          { from: "b", to: "p2", rel: "contains" },
        ],
        new Map([
          ["p1", new Map([["k", w("c1", "A", a, "2025-02-02")]])],
          ["p2", new Map([["k", w("c2", "B", b, "2025-03-03")]])],
        ]),
      );
    expect(run("2020-01-01", "2022-02-02")[0]).toMatchObject({
      as_of: "2022-02-02",
      edited_on: "2025-03-03",
    });
    expect(run(null, "2022-02-02")[0]!.as_of).toBe("2022-02-02");
    expect(run(null, null)[0]!.as_of).toBeNull();
  });
});

describe("the correction review keeps hearing the source's edit day", () => {
  const seen = {
    id: "s",
    entity_id: "e",
    key: "k",
    value: "new",
    method: "seen",
    as_of: "2025-01-01",
    pack: "fixes",
  };
  const record = (over: object) => ({
    id: "r",
    entity_id: "e",
    key: "k",
    value: "other",
    method: "recorded",
    as_of: null,
    pack: "town",
    ...over,
  });

  test("a record with no date of its own, edited after the visit, is a conflict", () => {
    const r = reviewCorrections([seen, record({ edited_on: "2025-06-01" })]);
    expect(r.conflicts).toMatchObject([{ correction_id: "s", record_as_of: "2025-06-01" }]);
  });

  test("the same value edited after the visit retires the correction", () => {
    const r = reviewCorrections([seen, record({ value: "new", edited_on: "2025-06-01" })]);
    expect(r.retired).toMatchObject([{ correction_id: "s", record_as_of: "2025-06-01" }]);
  });

  test("a record with neither a date nor an edit day, or edited before the visit, decides nothing", () => {
    expect(reviewCorrections([seen, record({})])).toEqual({ retired: [], conflicts: [] });
    expect(reviewCorrections([seen, record({ edited_on: "2024-12-31" })])).toEqual({
      retired: [],
      conflicts: [],
    });
  });
});

describe("the matcher with a missing date", () => {
  const sq = (x: number, y: number, w: number, h: number) => [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
  const house = (as_of: string | null): ExistingEntity => ({
    id: "house",
    kind: "building",
    geom: { type: "polygon", ring: sq(0, 0, 10, 8) },
    as_of,
    valid_to: null,
    origin: { source_namespace: "gis", pack_version: "1" },
    precedence: 50,
    claims: [],
  });
  const aliases: Alias[] = [
    { source_namespace: "gis", external_id: "B1", entity_id: "house", pack_version: "1" },
  ];
  const rebuilt = (as_of: string | null): Incoming => ({
    source_namespace: "permits",
    pack_version: "1",
    external_id: "P9",
    id_stability: "stable",
    kind: "building",
    geom: { type: "polygon", ring: sq(-0.5, -0.5, 11, 9) },
    as_of,
    precedence: 60,
    built_year: 2022,
  });

  test("with both outlines dated, a house built after the held outline was torn down", () => {
    const r = conflate([rebuilt("2023-05-01")], [house("2015-01-01")], aliases);
    expect(r.closed).toEqual([{ entity_id: "house", valid_to: "2023-05-01" }]);
  });

  test("with no date for the held outline, no house is decided torn down", () => {
    const r = conflate([rebuilt("2023-05-01")], [house(null)], aliases);
    expect(r.closed).toEqual([]);
    expect(r.lineage.filter((l) => l.kind === "replaced_by")).toEqual([]);
  });

  test("with no date for the new record, no house is decided torn down and nothing closes on a made-up day", () => {
    const r = conflate([rebuilt(null)], [house("2015-01-01")], aliases);
    expect(r.closed).toEqual([]);
    expect(r.minted.every((m) => m.valid_from === null)).toBe(true);
  });
});
