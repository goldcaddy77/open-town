// The hard test town (tests/e2e/uneven-block.test.ts) holds the cases that broke, and every one of them must stay in
// it: a case dropped from the block would leave a change to how the town is drawn checked against less than before.
// The browser test itself needs a database and a browser; this reads its source, so the box without either still
// catches a case removed or a picture left out.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(join(import.meta.dir, "../e2e/uneven-block.test.ts"), "utf8");

/** Each case the town holds, with what in the test file shows it is still there. */
const CASES: Record<string, RegExp> = {
  "a pond on a slope": /recipe: "surface", level: true, look: "water"/,
  "a crowned road across the slope": /crown: 0\.15/,
  "a bridge over the pond": /bridge: true/,
  "a sunken garage and drive": /house\.plan", load\("plan-duplex\.json"\)/,
  "trees on the slope and the shore":
    /TREES: \[number, number, string, number, number\]\[\] = \[\n(?:\s+\[.*\],\n){8,}/,
  "a bank with curb drops": /drive\("D1".*drive\("D2"/,
};

/** The views Dan sees, as pictures of the whole town. */
const PICTURES = ["hard-test-town-three-quarter", "hard-test-town-walk-eye"];

test("the hard test town still holds every case that broke", () => {
  const missing = Object.entries(CASES)
    .filter(([, shows]) => !shows.test(source))
    .map(([name]) => name);
  expect(missing).toEqual([]);
});

test("the hard test town is drawn in a picture from each camera, in both lights", () => {
  for (const name of PICTURES) expect(source).toContain(`"${name}"`);
  // The picture loop draws each named view in both lights.
  expect(source).toMatch(/for \(const light of \["light", "dark"\] as const\)\s+pictureTest/);
});
