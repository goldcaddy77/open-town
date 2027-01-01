import { expect, test } from "bun:test";
import { compareEvidence, METHODS, methodStrength, STRENGTH_TIERS, strengthSql } from "@opentown/contracts";
import { rankCmp } from "../src/conflation/dedupe";
import {
  doubtOn,
  lastDayOf,
  madeBeforeBuilt,
  pickTogether,
  roofAboveEave,
  weighByEra,
} from "../src/resolve/currency";
import { type Candidate, pick } from "../src/resolve/pick";

const c = (id: string, over: Partial<Candidate> = {}): Candidate => ({
  id,
  value: id,
  method: "recorded",
  confidence: "medium",
  precedence: 10,
  as_of: null,
  source_key: null,
  ...over,
});

const permutations = <T>(xs: T[]): T[][] =>
  xs.length <= 1
    ? [xs]
    : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));

test("the ladder: photo and seen are equals, everything else stands alone", () => {
  expect(STRENGTH_TIERS.flat().sort()).toEqual([...METHODS].sort());
  expect(methodStrength("seen")).toBe(methodStrength("observed_photo"));
  const order = ["surveyed", "measured", "observed_photo", "recorded", "reported", "derived", "estimated"];
  expect(order.map(methodStrength)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect(methodStrength("nonsense")).toBe(7);
});

test("every ordering of mixed facts gives the same winner, in the documented order", () => {
  const facts = [
    c("hand", { pinned: true, method: "estimated", as_of: null }),
    c("survey", { method: "surveyed", as_of: "2001-01-01" }),
    c("measured", { method: "measured", as_of: "2024-01-01" }),
    c("photo", { method: "observed_photo", as_of: "2020-01-01" }),
    c("seen", { method: "seen", as_of: "2020-01-01", precedence: 5 }),
    c("rec-new", { method: "recorded", as_of: "2025-01-01", precedence: 1 }),
    c("rec-old-high", { method: "recorded", as_of: "2010-01-01", precedence: 99 }),
    c("rec-undated", { method: "recorded", as_of: null, precedence: 99 }),
    c("est", { method: "estimated", as_of: "2026-01-01", precedence: 99 }),
  ];
  const winners = new Set(permutations(facts.slice(0, 7)).map((p) => pick(p)!.id));
  expect([...winners]).toEqual(["hand"]);
  const rest = facts.filter((f) => f.id !== "hand");
  const sorted = (l: Candidate[]) =>
    [...l]
      .sort((a, b) => compareEvidence({ ...a, valueKey: a.id }, { ...b, valueKey: b.id }))
      .map((x) => x.id);
  const want = ["survey", "measured", "photo", "seen", "rec-new", "rec-old-high", "rec-undated", "est"];
  const seen = new Set<string>();
  for (const p of permutations(rest.slice(0, 8)).filter((_, i) => i % 97 === 0)) seen.add(sorted(p).join());
  expect([...seen]).toEqual([want.join()]);
});

test("newest beats pack rank inside one strength, dated beats undated, then pack rank, then value", () => {
  const newLow = c("new-low", { as_of: "2025-06-01", precedence: 1 });
  const oldHigh = c("old-high", { as_of: "2020-06-01", precedence: 90 });
  expect(pick([oldHigh, newLow])!.id).toBe("new-low");
  expect(
    pick([c("undated", { precedence: 90 }), c("dated", { as_of: "1999-01-01", precedence: 1 })])!.id,
  ).toBe("dated");
  expect(
    pick([c("lo", { precedence: 1, as_of: "2020-01-01" }), c("hi", { precedence: 9, as_of: "2020-01-01" })])!
      .id,
  ).toBe("hi");
  expect(pick([c("b", { value: "b" }), c("a", { value: "a" })])!.id).toBe("a");
});

test("a checked photo beats a newer town record but not a measured fact", () => {
  const photo = c("photo", { method: "observed_photo", as_of: "2019-01-01" });
  expect(pick([photo, c("rec", { as_of: "2025-01-01", precedence: 99 })])!.id).toBe("photo");
  expect(pick([photo, c("m", { method: "measured", as_of: "2001-01-01", precedence: 1 })])!.id).toBe("m");
  expect(pick([c("est", { method: "estimated", as_of: "2026-01-01" }), c("rec", { as_of: null })])!.id).toBe(
    "rec",
  );
});

test("equally strong, equally dated, equally ranked claims that disagree are disputed", () => {
  const w = pick([c("a", { as_of: "2020-01-01", value: 1 }), c("b", { as_of: "2020-01-01", value: 2 })])!;
  expect(w.disputed).toBe(true);
  expect(
    pick([c("a", { as_of: "2021-01-01", value: 1 }), c("b", { as_of: "2020-01-01", value: 2 })])!.disputed,
  ).toBe(false);
});

test("the matcher's rank comparison follows the same order", () => {
  const f = (method: "recorded" | "seen" | "observed_photo", precedence: number, as_of: string | null) => ({
    method,
    precedence,
    as_of,
  });
  expect(rankCmp(f("recorded", 1, "2025-01-01"), f("recorded", 90, "2020-01-01"))).toBeLessThan(0);
  expect(rankCmp(f("seen", 5, "2020-01-01"), f("observed_photo", 5, "2020-01-01"))).toBe(0);
  expect(rankCmp(f("recorded", 1, null), f("recorded", 1, "2020-01-01"))).toBeGreaterThan(0);
});

test("the SQL ladder is built from the same tiers as the code", () => {
  const sql = strengthSql("m");
  for (const method of METHODS) {
    const tier = STRENGTH_TIERS.findIndex((t) => t.includes(method));
    expect(sql).toContain(`'${method}'`);
    expect(methodStrength(method)).toBe(tier);
    // the method's literal sits in the WHEN of its own tier
    expect(sql).toMatch(new RegExp(`WHEN m IN \\([^)]*'${method}'[^)]*\\) THEN ${tier}\\b`));
  }
  expect(sql).toEndWith(`ELSE ${STRENGTH_TIERS.length} END`);
});

test("a year or a season counts as its last day when judging a record against the build year", () => {
  expect(lastDayOf("2001-01-01", "year")).toBe("2001-12-31");
  expect(lastDayOf("2001-02-01", "month")).toBe("2001-02-28");
  expect(madeBeforeBuilt({ method: "recorded", as_of: "2001-01-01", precision: "year" }, 2002)).toBe(true);
  expect(madeBeforeBuilt({ method: "recorded", as_of: "2002-01-01", precision: "year" }, 2002)).toBe(false);
  expect(madeBeforeBuilt({ method: "derived", as_of: "1950-01-01" }, 2002)).toBe(false);
  expect(madeBeforeBuilt({ method: "recorded", as_of: null }, 2002)).toBe(false);
});

test("an observation from before the house ranks below what came after, and stays flagged when alone", () => {
  const before = c("before", { method: "surveyed", as_of: "1990-05-01" });
  const after = c("after", { as_of: "2005-01-01" });
  expect(weighByEra([before, after], 2000, true).winner!.id).toBe("after");
  expect(weighByEra([before, after], 2000, true).ranked_below).toEqual(["before"]);
  // not reviewed: the older, stronger fact stays, flagged
  expect(weighByEra([before, after], 2000, false)).toMatchObject({ flagged: true, ranked_below: [] });
  expect(weighByEra([before, after], 2000, false).winner!.id).toBe("before");
  // reviewed and alone: stays, flagged
  expect(weighByEra([before], 2000, true)).toMatchObject({ flagged: true });
  // a hand-set fact is never moved
  expect(weighByEra([c("hand", { pinned: true, as_of: "1990-01-01" }), after], 2000, true).winner!.id).toBe(
    "hand",
  );
});

test("a newer weaker fact that disagrees, or a changed source, flags the current one with the newer value", () => {
  const win = c("w", { method: "measured", as_of: "2010-01-01", value: 9 });
  expect(doubtOn(win, [c("n", { as_of: "2020-01-01", value: 12 })])).toEqual({
    newer_value: 12,
    newer_id: "n",
    why: "newer_weaker",
  });
  expect(doubtOn(win, [c("n", { as_of: "2020-01-01", value: 9 })])).toBeNull();
  expect(doubtOn(win, [c("o", { as_of: "2005-01-01", value: 12 })])).toBeNull();
  const undated = c("u", { method: "measured", value: 9, edited_on: "2015-01-01" });
  expect(doubtOn(undated, [c("n", { value: 12, edited_on: "2020-01-01" })])).toMatchObject({
    why: "source_changed",
    newer_value: 12,
  });
  expect(doubtOn(undated, [c("n", { value: 12, edited_on: "2010-01-01" })])).toBeNull();
});

test("heights come from one source together, and a part set by hand overrides only that part", () => {
  const p = (id: string, part: string, source: string, value: number, over: Partial<Candidate> = {}) => ({
    ...c(id, { value, source_key: source, ...over }),
    part,
  });
  const claims = [
    p("a-base", "base", "A", 1, { method: "measured" }),
    p("a-eave", "eave", "A", 4, { method: "measured" }),
    p("a-top", "top", "A", 7, { method: "measured" }),
    p("b-base", "base", "B", 2, { as_of: "2025-01-01" }),
    p("b-top", "top", "B", 8, { as_of: "2025-01-01" }),
  ];
  for (const perm of permutations(claims.slice(0, 5)).filter((_, i) => i % 7 === 0)) {
    const got = pickTogether(perm);
    expect([...got.values()].map((w) => w.source_key)).toEqual(["A", "A", "A"]);
  }
  const hand = p("hand", "top", "H", 6, { pinned: true });
  const got = pickTogether([...claims, hand]);
  expect(got.get("top")!.id).toBe("hand");
  expect(got.get("eave")!.id).toBe("a-eave");
});

test("a roof below its eave is never published", () => {
  expect(roofAboveEave(5, 4)).toBe(false);
  expect(roofAboveEave(5, 5)).toBe(true);
  expect(roofAboveEave(null, 4)).toBe(true);
});
