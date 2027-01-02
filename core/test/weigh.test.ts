// The whole of one town's facts weighed: era, doubt, one source for parts, and what follows a value.
import { expect, test } from "bun:test";
import { claimMethod } from "../src/ingest";
import { layerSeen } from "../src/resolve";
import { weighedMethod } from "../src/resolve/corrections";
import type { EntriesWinner } from "../src/resolve/entries";
import type { Winner } from "../src/resolve/pick";
import { type WeighRow, weighAll } from "../src/resolve/weigh";

let n = 0;
const row = (key: string, value: unknown, over: Partial<WeighRow> = {}): WeighRow => ({
  id: `c${++n}`,
  entity_id: "h1",
  key,
  value,
  method: "recorded",
  confidence: "medium",
  precedence: 10,
  as_of: null,
  source_key: "town",
  ...over,
});
const win = (rows: WeighRow[], rules = {}, pins = new Map<string, string>()) =>
  weighAll(rows, pins, new Set(), rules).get("h1")!;

test("a fact made before the house ranks below a later one only once the house is reviewed; alone it stays, flagged", () => {
  const rows = [
    row("built.year", 2005),
    row("wall.material", "wood", { method: "surveyed", as_of: "2000-01-01", source_key: "old" }),
    row("wall.material", "vinyl", { as_of: "2010-01-01", source_key: "new" }),
    row("roof.shape", "gable", { as_of: "2000-01-01", precision: "year" }),
    row("roof.pitch", 5, { as_of: "2005-06-01" }),
  ];
  const before = win(rows);
  expect(before.get("wall.material")!.value).toBe("wood");
  expect(before.get("wall.material")!.flags).toMatchObject({
    currency: "possibly_outdated",
    why: "before_built",
  });
  const after = win(rows, { reviewed: () => true });
  expect(after.get("wall.material")!.value).toBe("vinyl");
  // alone: stays, flagged, also once reviewed
  expect(after.get("roof.shape")!.value).toBe("gable");
  expect(after.get("roof.shape")!.flags).toMatchObject({ why: "before_built", built_year: 2005 });
  // made in the build year itself is not before it
  expect(after.get("roof.pitch")!.flags).toBeUndefined();
});

test("an outbuilding on the lot is never moved by the build year", () => {
  const rows = [
    row("built.year", 2005),
    row("structure.kind", "outbuilding"),
    row("wall.material", "wood", { method: "surveyed", as_of: "2000-01-01" }),
    row("wall.material", "vinyl", { as_of: "2010-01-01", source_key: "new" }),
  ];
  const w = win(rows, { reviewed: () => true });
  expect(w.get("wall.material")!.value).toBe("wood");
  expect(w.get("wall.material")!.flags?.why).not.toBe("before_built");
});

test("a newer weaker fact that disagrees flags the current one with the newer value", () => {
  const w = win([
    row("height.top_elevation_m", 9, { method: "measured", as_of: "2010-01-01" }),
    row("roof.colour", "red", { as_of: "2020-01-01" }),
  ]);
  expect(w.get("height.top_elevation_m")!.flags).toBeUndefined();
  const d = win([
    row("wall.height", 9, { method: "measured", as_of: "2010-01-01" }),
    row("wall.height", 12, { as_of: "2020-01-01", source_key: "town" }),
  ]).get("wall.height")!;
  expect(d.value).toBe(9);
  expect(d.flags).toEqual({
    currency: "possibly_outdated",
    why: "newer_weaker",
    newer_value: 12,
    newer_source: "town",
  });
});

test("heights and address parts come from one source together; a hand-set part overrides only itself", () => {
  const rows = [
    row("height.base_elevation_m", 1, { source_key: "A", as_of: "2025-01-01" }),
    row("height.eave_elevation_m", 8, { source_key: "A", as_of: "2025-01-01" }),
    row("height.base_elevation_m", 2, { source_key: "B", as_of: "2020-01-01" }),
    row("height.eave_elevation_m", 7, { source_key: "B", as_of: "2020-01-01" }),
    row("height.top_elevation_m", 12, { source_key: "B", as_of: "2020-01-01" }),
  ];
  const w = win(rows);
  // B has every part any source has
  expect([
    w.get("height.base_elevation_m")!.value,
    w.get("height.eave_elevation_m")!.value,
    w.get("height.top_elevation_m")!.value,
  ]).toEqual([2, 7, 12]);
  const hand = rows.find((r) => r.key === "height.eave_elevation_m" && r.source_key === "A")!;
  const pinned = win(rows, {}, new Map([["h1\u0000height.eave_elevation_m", hand.id]]));
  expect([
    pinned.get("height.base_elevation_m")!.value,
    pinned.get("height.eave_elevation_m")!.value,
  ]).toEqual([2, 8]);
  // the same for an address
  const a = win([
    row("address.number", 12, { source_key: "A", as_of: "2025-01-01" }),
    row("address.street", "Elm", { source_key: "B", as_of: "2020-01-01" }),
    row("address.number", 14, { source_key: "B", as_of: "2020-01-01" }),
  ]);
  expect([a.get("address.number")!.value, a.get("address.street")!.value]).toEqual([14, "Elm"]);
});

test("a colour word and a ridge direction follow their value's source; a roof below its eave is raised to it", () => {
  const w = win([
    row("wall.color", "#ffffff", { source_key: "A", as_of: "2025-01-01" }),
    row("wall.color", "#00ff00", { source_key: "B", as_of: "2020-01-01" }),
    row("wall.color_word", "GREEN", { source_key: "B", as_of: "2020-01-01" }),
    row("roof.form", "gable", { source_key: "A" }),
    row("roof.form", "hip", { source_key: "B" }),
    row("roof.ridge_bearing_deg", 90, { source_key: "B" }),
    row("height.eave_elevation_m", 8, { source_key: "A" }),
    row("height.top_elevation_m", 6, { source_key: "A" }),
  ]);
  expect(w.get("wall.color")!.value).toBe("#ffffff");
  expect(w.has("wall.color_word")).toBe(false);
  expect(w.has("roof.ridge_bearing_deg")).toBe(false);
  expect(w.get("height.top_elevation_m")).toMatchObject({ value: 8, method: "estimated" });
  expect(w.get("height.eave_elevation_m")!.value).toBe(8);
  // the winner's own source still gives its word
  const own = win([
    row("wall.color", "#00ff00", { source_key: "B" }),
    row("wall.color_word", "GREEN", { source_key: "B" }),
  ]);
  expect(own.get("wall.color_word")!.value).toBe("GREEN");
});

test("a correction the owner speaks is set by hand; anyone else's is weighed as seen", () => {
  const spoken = win([
    row("wall.material", "brick", { method: "seen", spoken: true, as_of: "2020-01-01" }),
    row("wall.material", "vinyl", { method: "measured", as_of: "2025-01-01", source_key: "survey" }),
  ]);
  expect(spoken.get("wall.material")!.value).toBe("brick");
  expect(weighedMethod("measured", "contribution", false)).toBe("seen");
  expect(weighedMethod("surveyed", "corrections", false)).toBe("seen");
  expect(weighedMethod("recorded", "corrections", false)).toBe("recorded");
  expect(weighedMethod("measured", "corrections", true)).toBe("measured");
  expect(weighedMethod("measured", "town", false)).toBe("measured");
});

test("a photo reading nobody checked is stored as an estimate", () => {
  expect(claimMethod({ method: "observed_photo", unchecked: true })).toBe("estimated");
  expect(claimMethod({ method: "observed_photo" })).toBe("observed_photo");
  expect(claimMethod({ method: "measured", unchecked: true })).toBe("measured");
});

test("a pack's heights that name no source are one source together, so three of them beat a town's three", () => {
  const h = (key: string, value: number, over: Partial<WeighRow>) => row(key, value, over);
  const pack = { pack: "extra", source_key: null, method: "surveyed" as const };
  const rows = [
    h("height.base_elevation_m", 1, { source_key: "town", method: "measured" }),
    h("height.eave_elevation_m", 9, { source_key: "town", method: "measured" }),
    h("height.top_elevation_m", 12, { source_key: "town", method: "measured" }),
    h("height.base_elevation_m", 10, pack),
    h("height.eave_elevation_m", 12.5, pack),
    h("height.top_elevation_m", 14, pack),
  ];
  const w = win(rows);
  expect(["base", "eave", "top"].map((p) => w.get(`height.${p}_elevation_m`)!.value)).toEqual([10, 12.5, 14]);
});

const H = { base: "height.base_elevation_m", eave: "height.eave_elevation_m", top: "height.top_elevation_m" };
const est = (key: string, value: number) =>
  row(key, value, { method: "estimated", source_key: null, pack: "estimates" });

test("estimated heights fill only the parts the measured source lacks, and never drop a measured one", () => {
  // base only measured, eave and top estimated
  const a = win([
    row(H.base, 20, { method: "measured", source_key: "town" }),
    est(H.eave, 25.04),
    est(H.top, 27),
  ]);
  expect([a.get(H.base)?.value, a.get(H.eave)?.value, a.get(H.top)?.value]).toEqual([20, 25.04, 27]);
  // base and top measured, eave estimated
  const b = win([
    row(H.base, 20, { method: "measured", source_key: "town" }),
    row(H.top, 29, { method: "measured", source_key: "town" }),
    est(H.eave, 26.48),
  ]);
  expect([b.get(H.base)?.value, b.get(H.eave)?.value, b.get(H.top)?.value]).toEqual([20, 26.48, 29]);
  // only estimates: they still show
  const c = win([est(H.eave, 8), est(H.top, 10)]);
  expect([c.get(H.eave)?.value, c.get(H.top)?.value]).toEqual([8, 10]);
});

test("a reviewed house's heights from before it was built rank below later ones; alone they stay", () => {
  const rows = [
    row("built.year", 2005),
    row(H.base, 1, { method: "measured", as_of: "2000-01-01", source_key: "old" }),
    row(H.eave, 5, { method: "measured", as_of: "2000-01-01", source_key: "old" }),
    row(H.top, 7, { method: "measured", as_of: "2000-01-01", source_key: "old" }),
    row(H.base, 1, { as_of: "2015-01-01", source_key: "new" }),
    row(H.eave, 8, { as_of: "2015-01-01", source_key: "new" }),
    row(H.top, 11, { as_of: "2015-01-01", source_key: "new" }),
  ];
  expect(win(rows).get(H.top)!.value).toBe(7);
  expect(win(rows, { reviewed: () => true }).get(H.top)!.value).toBe(11);
  const alone = win(rows.slice(0, 4), { reviewed: () => true });
  expect(alone.get(H.top)!.value).toBe(7);
  expect(alone.get(H.top)!.flags).toMatchObject({ why: "before_built" });
});

test("on a reviewed house the build year moves a source whole or not at all", () => {
  const A = (key: string, value: unknown) =>
    row(key, value, { method: "measured", as_of: "2000-01-01", source_key: "A" });
  const base = () => [row("built.year", 2005), A(H.base, 20), A(H.eave, 26), A(H.top, 29)];
  const N = (key: string, value: unknown, over: Partial<WeighRow> = {}) =>
    row(key, value, { method: "measured", as_of: "2015-01-01", source_key: "N", ...over });
  const heights = (extra: WeighRow[]) => {
    const w = win([...base(), ...extra], { reviewed: () => true });
    return [w.get(H.base)?.value, w.get(H.eave)?.value, w.get(H.top)?.value];
  };
  expect(heights([N(H.base, 15)])).toEqual([20, 26, 29]);
  expect(heights([N(H.top, 25)])).toEqual([20, 26, 29]);
  expect(heights([N(H.top, 33)])).toEqual([20, 26, 29]);
  expect(heights([row(H.top, 24, { method: "estimated", as_of: "2015-01-01", source_key: "P" })])).toEqual([
    20, 26, 29,
  ]);
  // a later source with every part wins whole
  expect(heights([N(H.base, 15), N(H.eave, 21), N(H.top, 24)])).toEqual([15, 21, 24]);
  // (c) address: a later number alone does not make "14 Elm"; and a later source with both parts wins whole
  const wholeAddr = win(
    [
      row("built.year", 2005),
      row("address.number", "12", { method: "recorded", as_of: "2000-01-01", source_key: "A" }),
      row("address.street", "Elm", { method: "recorded", as_of: "2000-01-01", source_key: "A" }),
      row("address.label", "12 Elm", { method: "recorded", as_of: "2000-01-01", source_key: "B" }),
      row("address.number", "14", { method: "recorded", as_of: "2015-01-01", source_key: "N" }),
      row("address.street", "Elm", { method: "recorded", as_of: "2015-01-01", source_key: "N" }),
    ],
    { reviewed: () => true },
  );
  expect([wholeAddr.get("address.number")?.value, wholeAddr.get("address.street")?.value]).toEqual([
    "14",
    "Elm",
  ]);
  const addr = win(
    [
      row("built.year", 2005),
      row("address.number", "12", { method: "measured", as_of: "2000-01-01", source_key: "A" }),
      row("address.street", "Elm", { method: "measured", as_of: "2000-01-01", source_key: "A" }),
      row("address.number", "14", { method: "measured", as_of: "2015-01-01", source_key: "N" }),
    ],
    { reviewed: () => true },
  );
  expect([addr.get("address.number")?.value, addr.get("address.street")?.value]).toEqual(["12", "Elm"]);
});

test("a ridge direction stays beside another source's form unless its own source says another form", () => {
  const ridge = (method: WeighRow["method"], form?: string) =>
    win([
      row("roof.form", "gable", { source_key: "A", as_of: "2025-01-01" }),
      row("roof.ridge_bearing_deg", 90, { source_key: "B", as_of: "2020-01-01", method }),
      ...(form ? [row("roof.form", form, { source_key: "B", as_of: "2020-01-01" })] : []),
    ]);
  expect(ridge("measured").get("roof.ridge_bearing_deg")!.value).toBe(90);
  expect(ridge("estimated").get("roof.ridge_bearing_deg")!.value).toBe(90);
  expect(ridge("measured", "hip").has("roof.ridge_bearing_deg")).toBe(false);
  expect(ridge("measured", "Gable").get("roof.ridge_bearing_deg")!.value).toBe(90);
});

test("a colour word stays when its source gives the winner's colour and is dropped when it gives another", () => {
  const word = (color: string) =>
    win([
      row("wall.color", "#ffffff", { source_key: "A", as_of: "2025-01-01" }),
      row("wall.color", color, { source_key: "B", as_of: "2020-01-01" }),
      row("wall.color_word", "WHITE", { source_key: "B", as_of: "2020-01-01" }),
    ]);
  expect(word("#FFFFFF").get("wall.color_word")!.value).toBe("WHITE");
  expect(word("#00ff00").has("wall.color_word")).toBe(false);
});

test("a later follower is tried when the first is contradicted", () => {
  const w = win([
    row("roof.form", "gable", { source_key: "A", as_of: "2025-01-01" }),
    row("roof.form", "hip", { source_key: "B", as_of: "2020-01-01" }),
    row("roof.ridge_bearing_deg", 10, { source_key: "B", as_of: "2024-01-01" }),
    row("roof.ridge_bearing_deg", 20, { source_key: "C", as_of: "2019-01-01" }),
  ]);
  expect(w.get("roof.ridge_bearing_deg")!.value).toBe(20);
});

test("a correction of one height part replaces only that part when its stated method is as strong", () => {
  const set = (over: Partial<WeighRow>) => [
    row(H.base, 1, { method: "measured", source_key: "A" }),
    row(H.eave, 7, { method: "measured", source_key: "A" }),
    row(H.top, 12, { method: "measured", source_key: "A" }),
    row(H.eave, 8.3, {
      source_key: "fix",
      pack: "fixes",
      pack_kind: "corrections",
      stated_method: "measured",
      method: "seen",
      ...over,
    }),
  ];
  const heights = (rows: WeighRow[]) => {
    const w = win(rows);
    return [w.get(H.base)?.value, w.get(H.eave)?.value, w.get(H.top)?.value];
  };
  // the correction is weighed as seen, yet stated measured: it takes the eave, the rest stays
  expect(heights(set({}))).toEqual([1, 8.3, 12]);
  // stated estimated: the measured eave stays
  expect(heights(set({ stated_method: "estimated", method: "estimated" }))).toEqual([1, 7, 12]);
  // an eave set by hand still wins over the correction
  const rows = set({});
  const hand = win(rows, {}, new Map([["h1\u0000" + H.eave, rows[1]!.id]]));
  expect(hand.get(H.eave)!.value).toBe(7);
});

test("a follower keeps its place, its flags and its era rank beside a form from another source", () => {
  const R = "roof.ridge_bearing_deg";
  const form = row("roof.form", "gable", { source_key: "A", as_of: "2015-01-01" });
  // reviewed: the later ridge wins over one measured before the house, as it does without the form
  const r1 = win(
    [
      row("built.year", 2005),
      form,
      row(R, 10, { method: "measured", as_of: "2000-01-01", source_key: "X" }),
      row(R, 90, { as_of: "2015-01-01", source_key: "Y" }),
    ],
    { reviewed: () => true },
  );
  expect([r1.get(R)!.value, r1.get(R)!.source_key]).toEqual([90, "Y"]);
  // not reviewed: the old ridge stays, flagged
  const r2 = win([
    row("built.year", 2005),
    form,
    row(R, 10, { method: "measured", as_of: "2000-01-01", source_key: "X" }),
  ]);
  expect(r2.get(R)!.flags).toEqual({ currency: "possibly_outdated", why: "before_built", built_year: 2005 });
  // two equal claims that disagree stay disputed
  const r3 = win([form, row(R, 10, { source_key: "X" }), row(R, 90, { source_key: "Y" })]);
  expect(r3.get(R)!.disputed).toBe(true);
  expect(r3.get(R)!.confidence).toBe("disputed");
});

test("a correction is applied to the source chosen on a reviewed house, and never is a source itself", () => {
  const fix = (eave: number, asOf: string, part = H.eave) =>
    row(part, eave, {
      source_key: "fix",
      pack: "fixes",
      pack_kind: "corrections",
      stated_method: "measured",
      method: "seen",
      as_of: asOf,
    });
  const a = (over: Partial<WeighRow>) => [
    row("built.year", 2005),
    row(H.base, 20, { method: "measured", as_of: "2000-01-01", source_key: "A", ...over }),
    row(H.eave, 26, { method: "measured", as_of: "2000-01-01", source_key: "A", ...over }),
    row(H.top, 29, { method: "measured", as_of: "2000-01-01", source_key: "A", ...over }),
  ];
  const n = (parts: string[]) =>
    parts.map((p, i) => row(p, [15, 21, 24][i]!, { as_of: "2015-01-01", source_key: "N" }));
  const heights = (rows: WeighRow[]) => {
    const w = win(rows, { reviewed: () => true });
    return [w.get(H.base)?.value, w.get(H.eave)?.value, w.get(H.top)?.value];
  };
  expect(heights([...a({}), ...n([H.base, H.eave, H.top]), fix(22.3, "2020-01-01")])).toEqual([15, 22.3, 24]);
  const nb = row(H.base, 15, { method: "measured", as_of: "2015-01-01", source_key: "N" });
  expect(heights([...a({}), nb, fix(20.5, "2001-01-01", H.base)])).toEqual([20.5, 26, 29]);
  // a correction made before the house was built never overrides the later source, with or without an older source
  const nAll = [row("built.year", 2005), ...n([H.base, H.eave, H.top])];
  expect(heights([...nAll, fix(25, "2001-01-01")])).toEqual([15, 21, 24]);
  expect(heights([...a({}), ...n([H.base, H.eave, H.top]), fix(25, "2001-01-01")])).toEqual([15, 21, 24]);
  // a pre-build correction that is the only claim for its part stays, flagged
  const only = win([row("built.year", 2005), fix(25, "2001-01-01")], { reviewed: () => true });
  expect(only.get(H.eave)).toMatchObject({ value: 25, flags: { why: "before_built" } });
  const addr = win(
    [
      row("built.year", 2005),
      row("address.street", "Elm", { as_of: "2015-01-01", source_key: "N" }),
      fix(12, "2001-01-01", "address.number"),
    ],
    { reviewed: () => true },
  );
  expect(addr.get("address.street")!.value).toBe("Elm");
  expect(addr.get("address.number")).toMatchObject({ value: 12, flags: { why: "before_built" } });
  // two estimates are equally strong: the newer one replaces; an undated correction does not replace a dated claim
  const est = win([
    row(H.eave, 5, { method: "estimated", as_of: "2010-01-01" }),
    { ...fix(6, "2020-01-01"), stated_method: "estimated" },
  ]);
  expect(est.get(H.eave)!.value).toBe(6);
  const undated = win([
    row(H.eave, 8, { as_of: "2024-01-01" }),
    { ...fix(7, "2010-01-01"), stated_method: "recorded", as_of: null },
  ]);
  expect(undated.get(H.eave)!.value).toBe(8);
  // between equal strengths an older correction does not replace a newer town eave
  const town = win([
    row(H.eave, 8, { as_of: "2024-01-01" }),
    { ...fix(7, "2010-01-01"), stated_method: "recorded" },
  ]);
  expect(town.get(H.eave)!.value).toBe(8);
  // a correction that lifts the eave above the top raises the top to an estimate
  const up = win([
    row(H.eave, 7, { method: "measured", source_key: "A" }),
    row(H.top, 27, { method: "measured", source_key: "A" }),
    fix(28, "2020-01-01"),
  ]);
  expect(up.get(H.top)).toMatchObject({ value: 28, method: "estimated" });
});

test("a top below the eave comes out as an estimate at or above the eave, never missing", () => {
  const top = (w: ReturnType<typeof win>) => w.get(H.top)!;
  // measured eave, a measured top below it
  const a = win([
    row(H.base, 10, { method: "measured", source_key: "A" }),
    row(H.eave, 18, { method: "measured", source_key: "A" }),
    row(H.top, 17.5, { method: "measured", source_key: "A" }),
  ]);
  expect(top(a)).toMatchObject({ value: 18, method: "estimated" });
  // the estimator's own top below a measured eave
  const b = win([
    row(H.base, 10, { method: "measured", source_key: "A" }),
    row(H.eave, 18, { method: "measured", source_key: "A" }),
    row(H.top, 17, { method: "estimated", source_key: "est" }),
  ]);
  expect(top(b)).toMatchObject({ value: 18, method: "estimated" });
  // an eave set by hand above a measured top; an estimate that clears the eave is used as it stands
  const c = win([
    row(H.eave, 18.5, { spoken: true }),
    row(H.top, 18, { method: "measured", source_key: "A" }),
    row(H.top, 19, { method: "estimated", source_key: "est" }),
  ]);
  expect(top(c)).toMatchObject({ value: 19, method: "estimated" });
  // a top set by hand below the eave is replaced, and says so
  const e = win([row(H.eave, 26, { method: "measured", source_key: "A" }), row(H.top, 25, { spoken: true })]);
  expect(top(e)).toMatchObject({
    value: 26,
    method: "estimated",
    flags: { why: "below_eave", set_value: 25 },
  });
  // a top set by hand below the eave, and an estimate that clears the eave: the estimate stands and the flag stays
  const f = win([
    row(H.eave, 26, { method: "measured", source_key: "A" }),
    row(H.top, 25, { spoken: true }),
    row(H.top, 28, { method: "estimated", source_key: "est" }),
  ]);
  expect(top(f)).toMatchObject({
    value: 28,
    method: "estimated",
    flags: { why: "below_eave", set_value: 25 },
  });
  // a top not set by hand and replaced by an estimate leaves no flag
  expect(top(b).flags).toBeUndefined();
  // a top already above the eave is left alone
  const d = win([row(H.eave, 8), row(H.top, 9)]);
  expect(top(d)).toMatchObject({ value: 9, method: "recorded" });
});

test("on a reviewed house an old source's set stays together against a later source with fewer or other parts", () => {
  const A = (key: string, value: unknown, as_of = "2000-01-01") =>
    row(key, value, { method: "measured", as_of, source_key: "A" });
  const N = (key: string, value: unknown) =>
    row(key, value, { method: "measured", as_of: "2015-01-01", source_key: "N" });
  const heights = (rows: WeighRow[]) => {
    const w = win([row("built.year", 2005), ...rows], { reviewed: () => true });
    return [w.get(H.base)?.value, w.get(H.eave)?.value, w.get(H.top)?.value];
  };
  // the same number of parts, but not the same parts: the newer source's own set wins, never a mix
  expect(heights([A(H.base, 20), A(H.eave, 26), N(H.base, 15), N(H.top, 25)])).toEqual([15, undefined, 25]);
  // (a) a weak old source (one part) never pushes a later two-part source out
  expect(
    heights([
      N(H.base, 15),
      N(H.eave, 21),
      row(H.top, 29, { method: "recorded", as_of: "2000-01-01", source_key: "O" }),
    ]),
  ).toEqual([15, 21, undefined]);
  // (b) two old sources, one later source covering the strongest old one: the later source's parts stay
  expect(
    heights([
      A(H.base, 20),
      A(H.eave, 26),
      row(H.top, 29, { method: "measured", as_of: "2000-01-01", source_key: "B" }),
      N(H.base, 15),
      N(H.eave, 21),
    ]),
  ).toEqual([15, 21, undefined]);
  // (d) two sources each half old, half later: one source's base and eave stay together
  const half = (key: string, value: unknown, src: string, as_of: string) =>
    row(key, value, { method: "measured", as_of, source_key: src });
  const d = heights([
    half(H.base, 20, "A", "2012-01-01"),
    half(H.eave, 26, "A", "2000-01-01"),
    half(H.base, 15, "B", "2000-01-01"),
    half(H.eave, 21, "B", "2012-01-01"),
  ]);
  expect(d[0] !== undefined && d[1] !== undefined).toBe(true);
  expect([d[0], d[1]]).toSatisfy(
    (v: unknown) => JSON.stringify(v) === "[20,26]" || JSON.stringify(v) === "[15,21]",
  );
  // one source with mixed dates moves whole or not at all
  expect(
    heights([A(H.base, 20, "2012-01-01"), A(H.eave, 26), A(H.top, 29), N(H.eave, 21), N(H.top, 24)]),
  ).toEqual([20, 26, 29]);
});

/** What the estimates read for the home `h1`: the town-only base, with the kept rows and derived copies laid over. */
function estimatesRead(all: WeighRow[], derived: WeighRow[] = []) {
  const base = weighAll(
    all.filter((r) => r.method !== "seen"),
    new Map(),
  ) as Map<string, Map<string, Winner | EntriesWinner>>;
  layerSeen(base, all, derived, new Map(), new Set(), {});
  return base.get("h1")!;
}
/** Both directions: the same keys, each with the same value. */
const sameAsFinal = (read: Map<string, Winner | EntriesWinner>, all: WeighRow[]) => {
  const settled = win(all);
  expect([...read.keys()].sort()).toEqual([...settled.keys()].sort());
  for (const [key, w] of settled) expect(read.get(key)!.value).toEqual(w.value);
};
const correction = (key: string, value: unknown, stated: "measured" | "estimated"): WeighRow =>
  row(key, value, {
    source_key: "fix",
    pack: "fixes",
    pack_kind: "corrections",
    stated_method: stated,
    method: "seen",
  });

test("the value the estimates read for a corrected key is the one the final pass settles on", () => {
  for (const [stated, eave] of [
    ["measured", 8.3],
    ["estimated", 7],
  ] as const) {
    const all = [
      row(H.base, 1, { method: "measured", source_key: "A" }),
      row(H.eave, 7, { method: "measured", source_key: "A" }),
      row(H.top, 12, { method: "measured", source_key: "A" }),
      correction(H.eave, 8.3, stated),
    ];
    const read = estimatesRead(all);
    sameAsFinal(read, all);
    expect(read.get(H.eave)!.value).toBe(eave);
  }
});

test("a key the weighing drops is not left in what the estimates read", () => {
  const same = { source_key: "A", as_of: "2001-01-01" };
  const all = [
    row("roof.form", "gable", same),
    row("roof.ridge_bearing_deg", 90, same),
    correction("roof.form", "hip", "measured"),
  ];
  sameAsFinal(estimatesRead(all), all);
});

test("a corrected eave above a scanned top is clamped in what the estimates read, derived copies included", () => {
  const all = [row(H.base, 1, { source_key: "A" }), correction(H.eave, 10, "measured")];
  const derived = [
    row(H.eave, 7, { source_key: "A", pack: "derived", pack_kind: "core", precedence: 0 }),
    row(H.top, 9, { source_key: "A", pack: "derived", pack_kind: "core", precedence: 0 }),
  ];
  const read = estimatesRead(all, derived);
  sameAsFinal(read, [...all, ...derived]);
  expect(read.get(H.eave)!.value).toBe(10);
});
