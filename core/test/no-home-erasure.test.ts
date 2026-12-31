// Replacing a home only marks its older facts as history. Intake and matching hold no DELETE of a home or
// of any fact about it; the only other deleting code is the named list below (resolving's is its own
// estimates' guesses), each with why it may. A new file that deletes a fact fails here until it is added with its reason.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(import.meta.dir, "../src");
const FACTS =
  /(?:DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+(?:"?public"?\.)?"?(?:claims|geometry_claims|entity_links|entities|entity_aliases|entity_lineage)(?:"|\b)/i;

/** Files that may delete a fact, and why. Replacing a home is not one of the reasons. */
const MAY_DELETE: Record<string, string> = {
  "privacy/erase.ts": "an operator's privacy or licence erasure, run by name, never by replacement",
  "resolve/index.ts": "drops the estimates pack's own replaced guesses; no sourced fact is touched",
  "estimate-cleanup.ts": "collapses stale guesses of the estimates pack",
  "backfill.ts": "one-off maintenance that folds duplicate rows of one fact into one interval",
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
  );
}

test("no code outside the named list deletes a home or a fact about one", () => {
  const found = files(SRC)
    .filter((f) => FACTS.test(readFileSync(f, "utf8")))
    .map((f) => relative(SRC, f))
    .sort();
  expect(found.filter((f) => !(f in MAY_DELETE))).toEqual([]);
});

test("the replacement paths delete nothing about a home", () => {
  for (const f of ["conflation/store.ts", "conflation/algorithm.ts", "ingest.ts"])
    expect(FACTS.test(readFileSync(join(SRC, f), "utf8"))).toBe(false);
});
