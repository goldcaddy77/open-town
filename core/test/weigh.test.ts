// The whole of one town's facts weighed: era, doubt, one source for parts, and what follows a value.
import { expect, test } from "bun:test";
import { claimMethod } from "../src/ingest";
import { weighedMethod } from "../src/resolve/corrections";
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

test("a colour word and a ridge direction follow their value's source; a roof below its eave is dropped", () => {
  const w = win([
    row("wall.color", "#ffffff", { source_key: "A", as_of: "2025-01-01" }),
    row("wall.color", "#00ff00", { source_key: "B", as_of: "2020-01-01" }),
    row("wall.color_word", "GREEN", { source_key: "B", as_of: "2020-01-01" }),
    row("roof.shape", "gable", { source_key: "A" }),
    row("roof.ridge_bearing_deg", 90, { source_key: "B" }),
    row("height.eave_elevation_m", 8, { source_key: "A" }),
    row("height.top_elevation_m", 6, { source_key: "A" }),
  ]);
  expect(w.get("wall.color")!.value).toBe("#ffffff");
  expect(w.has("wall.color_word")).toBe(false);
  expect(w.has("roof.ridge_bearing_deg")).toBe(false);
  expect(w.has("height.top_elevation_m")).toBe(false);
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
