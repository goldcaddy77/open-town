// A list's "gone" weighs by date against every observation of the thing, never by strength.
import { expect, test } from "bun:test";
import { type GoneRow, settleGone } from "../src/resolve/gone";

const row = (id: string, key: string, as_of: string | null, extra: Partial<GoneRow> = {}): GoneRow => ({
  id,
  entity_id: "E1",
  key,
  as_of,
  ...extra,
});
const gone = (id: string, as_of: string, key = "thing.present") => row(id, key, as_of, { gone: true });
const ids = (rows: GoneRow[]) => rows.map((r) => r.id);

test("a thing with no gone fact is read as it was", () => {
  const rows = [row("a", "thing.present", "2020-01-01"), row("b", "tree.species", null)];
  expect(settleGone(rows, new Map())).toEqual(rows);
});

test("a gone fact newer than every observation hides the thing, however strong the observations are", () => {
  const rows = [
    row("seen", "tree.species", "2023-05-01"),
    row("said", "thing.present", "2023-06-01"),
    gone("g", "2025-01-01"),
  ];
  // The strong claim on the same key is set aside; claims on other keys are untouched.
  expect(ids(settleGone(rows, new Map([["E1", "2024-01-01"]])))).toEqual(["seen", "g"]);
});

test("an observation as new as the gone fact, or newer, keeps the thing", () => {
  for (const seen of ["2025-01-01", "2025-06-01"])
    expect(ids(settleGone([row("o", "tree.species", seen), gone("g", "2025-01-01")], new Map()))).toEqual([
      "o",
    ]);
});

test("an outline seen after the gone day brings the thing back", () => {
  const rows = [row("said", "thing.present", "2020-01-01"), gone("g", "2025-01-01")];
  expect(ids(settleGone(rows, new Map([["E1", "2025-02-01"]])))).toEqual(["said"]);
  expect(ids(settleGone(rows, new Map([["E1", "2024-12-31"]])))).toEqual(["g"]);
});

test("an undated observation cannot hold a thing in place; the seeders' own values are not observations", () => {
  const rows = [
    row("u", "tree.species", null),
    row("d", "tree.height_m", "2030-01-01", { pack: "core-derived" }),
    gone("g", "2025-01-01"),
  ];
  expect(ids(settleGone(rows, new Map()))).toEqual(["u", "d", "g"]);
});

test("a pin on the key still wins over the gone fact", () => {
  const rows = [row("pin", "thing.present", "2020-01-01"), gone("g", "2025-01-01")];
  expect(ids(settleGone(rows, new Map(), new Set(["pin"])))).toEqual(["pin", "g"]);
});

test("a gone building is read on its own key and thing.present together; another thing is not touched", () => {
  const other = { ...row("o", "thing.present", "2030-01-01"), entity_id: "E2" };
  const rows = [
    row("s", "building.standing", "2020-01-01"),
    row("p", "thing.present", "2020-01-01"),
    gone("g1", "2025-01-01", "thing.present"),
    gone("g2", "2025-01-01", "building.standing"),
    other,
  ];
  expect(ids(settleGone(rows, new Map()))).toEqual(["g1", "g2", "o"]);
});

test("the newest of several gone facts decides, and one older than an observation is set aside", () => {
  const rows = [row("o", "tree.species", "2024-06-01"), gone("g1", "2024-01-01"), gone("g2", "2025-01-01")];
  expect(ids(settleGone(rows, new Map()))).toEqual(["o", "g2"]);
});
