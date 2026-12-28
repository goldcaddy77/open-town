import { expect, test } from "bun:test";
import { joinLabels } from "../src/resolve/join";

test("two address points in one building read as the town writes a two-family", () => {
  expect(joinLabels(["45 BIRCH LANE", "43 BIRCH LANE"])).toBe("43-45 BIRCH LANE");
  expect(joinLabels(["22-24 BIRCH LANE"])).toBe("22-24 BIRCH LANE");
  expect(joinLabels(["4 ELM CT", "6 ELM CT", "5 ELM CT"])).toBe("4, 5, 6 ELM CT");
  expect(joinLabels(["8 ASH ST", "112 OAK ST"])).toBe("8 ASH ST & 112 OAK ST");
  expect(joinLabels(["9 BIRCH LANE", "9 BIRCH LANE"])).toBe("9 BIRCH LANE");
});
