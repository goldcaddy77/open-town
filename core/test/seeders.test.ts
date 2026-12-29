import { expect, test } from "bun:test";
import { isSeederPack, mergeSettings } from "../src/resolve/seeders";

test("only the two seeders are seeder output; other core-* packs keep their claims", () => {
  expect(isSeederPack("core-derived")).toBe(true);
  expect(isSeederPack("core-estimates")).toBe(true);
  expect(isSeederPack("core-street")).toBe(false);
  expect(isSeederPack("core-extras")).toBe(false);
  expect(isSeederPack("core")).toBe(false);
});

const pack = (kind: string, precedence: number, settings: Record<string, unknown>) => ({
  precedence,
  manifest: { kind, settings },
});

test("a key pack's setting is read for a town that never lists it", () => {
  const s = mergeSettings([
    pack("town", 100, { "walk.speed_mps": 2 }),
    pack("core", 10, { "tree.default_habit": "round" }),
  ]);
  expect(s["tree.default_habit"]).toBe("round");
});

test("the town's own setting wins over a key pack's", () => {
  const s = mergeSettings([
    pack("town", 100, { "tree.default_habit": "oval" }),
    pack("core", 10, { "tree.default_habit": "round" }),
  ]);
  expect(s["tree.default_habit"]).toBe("oval");
});
