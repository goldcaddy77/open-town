import { expect, test } from "bun:test";
import { type ReviewClaim, reviewCorrections, sameValue } from "../src/resolve/corrections";

const claim = (over: Partial<ReviewClaim> & { id: string }): ReviewClaim => ({
  entity_id: "b1",
  key: "address.label",
  value: "7 Elm Way",
  method: "recorded",
  as_of: "2026-12-01",
  pack: "town",
  ...over,
});
const seen = (over: Partial<ReviewClaim> = {}) =>
  claim({ id: "s1", method: "seen", as_of: "2026-11-20", pack: "visits", ...over });

test("values are the same despite case, spacing and numbers written as text", () => {
  expect(sameValue("7 ELM  WAY", " 7 Elm Way ")).toBe(true);
  expect(sameValue("3", 3)).toBe(true);
  expect(sameValue(2, 2)).toBe(true);
  expect(sameValue("7 Elm Way", "9 Elm Way")).toBe(false);
  expect(sameValue(true, false)).toBe(false);
});

test("a newer town record that agrees retires the correction, with a note", () => {
  const r = reviewCorrections([seen(), claim({ id: "t1", value: "7 ELM WAY" })]);
  expect(r.conflicts).toEqual([]);
  expect(r.retired).toHaveLength(1);
  expect(r.retired[0]).toMatchObject({ correction_id: "s1", record_id: "t1", record_as_of: "2026-12-01" });
  expect(r.retired[0]!.note).toContain("2026-12-01");
  expect(r.retired[0]!.note).toContain("2026-11-20");
});

test("a newer town record that disagrees keeps the correction and lists it", () => {
  const r = reviewCorrections([seen(), claim({ id: "t1", value: "9 Elm Way" })]);
  expect(r.retired).toEqual([]);
  expect(r.conflicts).toHaveLength(1);
  expect(r.conflicts[0]).toMatchObject({
    correction_id: "s1",
    value: "7 Elm Way",
    record_value: "9 Elm Way",
    record_as_of: "2026-12-01",
  });
});

test("a town record older than the sighting, or without a date, changes nothing", () => {
  const r = reviewCorrections([
    seen(),
    claim({ id: "t1", value: "9 Elm Way", as_of: "2026-10-01" }),
    claim({ id: "t2", value: "7 Elm Way", as_of: null }),
    claim({ id: "t3", value: "7 Elm Way", as_of: "2026-11-20" }),
  ]);
  expect(r).toEqual({ retired: [], conflicts: [] });
});

test("only the newest town record counts, and an estimate is never a record", () => {
  const r = reviewCorrections([
    seen(),
    claim({ id: "t1", value: "7 Elm Way", as_of: "2026-12-01" }),
    claim({ id: "t2", value: "9 Elm Way", as_of: "2026-12-15" }),
    claim({ id: "t3", value: "7 Elm Way", as_of: "2027-01-01", method: "estimated" }),
    claim({ id: "t4", value: "7 Elm Way", as_of: "2027-01-01", pack: "core-estimates" }),
  ]);
  expect(r.retired).toEqual([]);
  expect(r.conflicts.map((c) => c.record_id)).toEqual(["t2"]);
});

test("a record on another key or another house is not about the correction", () => {
  const r = reviewCorrections([
    seen(),
    claim({ id: "t1", key: "stories", value: 2 }),
    claim({ id: "t2", entity_id: "b2" }),
  ]);
  expect(r).toEqual({ retired: [], conflicts: [] });
});

test("a newer weaker record does not retire a correction when an older stronger one would come back", () => {
  const r = reviewCorrections([
    seen(),
    claim({ id: "t0", value: "5 Elm Way", as_of: "2026-01-01", method: "recorded", precedence: 100 }),
    claim({ id: "t1", value: "7 Elm Way", as_of: "2026-12-01", method: "reported", precedence: 100 }),
  ]);
  expect(r.retired).toEqual([]);
});

test("a photo observation or a corrections pack is not the town's record", () => {
  const r = reviewCorrections([
    seen(),
    claim({ id: "t1", value: "9 Elm Way", method: "observed_photo" }),
    claim({ id: "t2", value: "9 Elm Way", pack_kind: "corrections" }),
  ]);
  expect(r).toEqual({ retired: [], conflicts: [] });
});

test("a correction from a source the town names as the owner's own word is never retired or contested", () => {
  const spoken = seen({ source_key: "owner" });
  const record = claim({ id: "t1", value: "9 Elm Way" });
  const opts = { spoken_sources: new Set(["owner"]) };
  expect(reviewCorrections([spoken, record], opts)).toEqual({ retired: [], conflicts: [] });
  // the same claim from anyone else is contested as before
  expect(reviewCorrections([seen({ source_key: "visitor" }), record], opts).conflicts).toHaveLength(1);
  expect(reviewCorrections([spoken, claim({ id: "t2", value: "7 Elm Way" })], opts).retired).toEqual([]);
});
