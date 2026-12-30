import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mergeEntries, publicEntries } from "../src/resolve/entries";
import type { Candidate } from "../src/resolve/pick";

const c = (id: string, value: unknown, over: Partial<Candidate> = {}): Candidate => ({
  id,
  value,
  method: "recorded",
  confidence: "medium",
  precedence: 10,
  as_of: null,
  source_key: id,
  ...over,
});

test("entries from two claims both survive, each with its own provenance", () => {
  const w = mergeEntries([
    c("a", { "h1/w1": { kind: "window" } }),
    c("b", { "h1/d1": { kind: "door" } }, { method: "seen" }),
  ])!;
  expect(Object.keys(w.value as object)).toEqual(["h1/d1", "h1/w1"]);
  expect(w.entries["h1/w1"]).toMatchObject({ claim_id: "a", method: "recorded", source_key: "a" });
  expect(w.entries["h1/d1"]).toMatchObject({ claim_id: "b", method: "seen" });
  // The claim that leads the key is the stronger one: the same ranking as a whole value.
  expect(w.id).toBe("b");
});

test("on one entry the stronger claim wins, and the order of input does not matter", () => {
  const a = c("a", { x: 1 }, { method: "estimated" });
  const b = c("b", { x: 2 }, { method: "measured" });
  expect(mergeEntries([a, b])!.value).toEqual({ x: 2 });
  expect(mergeEntries([b, a])).toEqual(mergeEntries([a, b]));
});

test("a null entry removes it from the value and says so in the provenance", () => {
  const w = mergeEntries([
    c("a", { x: 1, y: 2 }, { method: "estimated" }),
    c("b", { x: null }, { method: "seen" }),
  ])!;
  expect(w.value).toEqual({ y: 2 });
  expect(w.entries.x).toMatchObject({ claim_id: "b", removed: true });
});

test("equally strong claims that disagree on an entry dispute that entry and the key", () => {
  const w = mergeEntries([c("a", { x: 1 }), c("b", { x: 2 })])!;
  expect(w.entries.x!.confidence).toBe("disputed");
  expect(w.confidence).toBe("disputed");
});

test("a pinned claim wins its entries", () => {
  const w = mergeEntries([
    c("a", { x: 1 }, { method: "estimated", pinned: true }),
    c("b", { x: 2 }, { method: "seen" }),
  ])!;
  expect(w.value).toEqual({ x: 1 });
});

test("no map-valued claim leaves the key to whole resolution", () => {
  expect(mergeEntries([c("a", "text"), c("b", 3)])).toBeNull();
  expect(mergeEntries([c("a", "text"), c("b", { x: 1 })])!.value).toEqual({ x: 1 });
});

test("publish leaves out removed entries and entries from a source that forbids redistribution", () => {
  const w = mergeEntries([
    c("a", { x: 1, y: 2, z: 3 }, { method: "estimated" }),
    c("b", { y: null, z: 4 }, { method: "seen", source_key: "closed" }),
  ])!;
  const pub = publicEntries(w.value, w.entries, new Set(["closed"]));
  expect(pub.value).toEqual({ x: 1 });
  expect(pub.p).toEqual({ x: ["estimated", "medium", "a"] });
});

test("migration 0005 is in the journal and adds the merge and entries columns", () => {
  const dir = join(import.meta.dir, "../drizzle");
  const journal = JSON.parse(readFileSync(join(dir, "meta/_journal.json"), "utf8")) as {
    entries: { idx: number; tag: string }[];
  };
  const last = journal.entries.find((e) => e.tag === "0005_merge_entries")!;
  expect(last).toMatchObject({ idx: 5, tag: "0005_merge_entries" });
  const sql = readFileSync(join(dir, `${last.tag}.sql`), "utf8");
  expect(sql).toMatch(/ALTER TABLE "attribute_defs" ADD COLUMN "merge" text DEFAULT 'whole' NOT NULL/);
  expect(sql).toMatch(/ALTER TABLE "resolved" ADD COLUMN "entries" jsonb/);
  const snap = JSON.parse(readFileSync(join(dir, "meta/0005_snapshot.json"), "utf8"));
  expect(Object.keys(snap.tables["public.attribute_defs"].columns)).toContain("merge");
  expect(Object.keys(snap.tables["public.resolved"].columns)).toContain("entries");
  const schema = readFileSync(join(import.meta.dir, "../src/db/schema.ts"), "utf8");
  expect(schema).toContain('merge: text("merge")');
  expect(schema).toContain('entries: jsonb("entries")');
});

test("equal-rank claims with disjoint entries do not make the key disputed", () => {
  const w = mergeEntries([c("a", { "h1/w1": { kind: "window" } }), c("b", { "h1/d1": { kind: "door" } })])!;
  expect(w.disputed).toBe(false);
  expect(w.confidence).toBe("medium");
});

test("a seen entry keeps its date in the published tuple", () => {
  const w = mergeEntries([c("a", { x: 1 }, { method: "seen", as_of: "2026-01-02" })])!;
  expect(w.entries.x!.as_of).toBe("2026-01-02");
  expect(publicEntries(w.value, w.entries, new Set()).p.x).toEqual(["seen", "medium", "a", "2026-01-02"]);
});
