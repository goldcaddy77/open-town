// A recorded wall colour takes the light base; an estimated one keeps the per-building variety.
import { expect, test } from "bun:test";
import { facadeVariant } from "../src/recipes/building";

test("recorded colour uses the light variant, estimated colour keeps the hash variant", () => {
  expect(facadeVariant("brick", "#8899aa", "recorded", 6)).toBe(3);
  expect(facadeVariant("wood", "#8899aa", "recorded", 6)).toBe(0);
  expect(facadeVariant("brick", "#ffffff", "estimated", 6)).toBe(2);
  expect(facadeVariant("brick", undefined, undefined, 5)).toBe(1);
});
