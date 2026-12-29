import { expect, test } from "bun:test";
import { finish, resolveFinishes, rgb } from "../src/house/materials";

test("rgb gives linear channels", () => {
  expect(rgb("#ffffff")).toEqual([1, 1, 1]);
  expect(rgb("#000000")).toEqual([0, 0, 0]);
  expect(rgb("#808080")[0]).toBeCloseTo(0.2158, 3);
});

test("a bad colour falls back by role", () => {
  expect(finish("wall", null, "nope").color).toBe("#e8e4da");
  expect(finish("trim", null, "#ABCDEF").color).toBe("#abcdef");
});

test("missing finishes are filled from the building's colours", () => {
  const f = resolveFinishes([{ role: "door", color: "#112233" }], { wall: "#807060", trim: "#ffffff" });
  expect(f.wall.color).toBe("#807060");
  expect(f.garage.color).toBe("#807060");
  expect(f.railing.color).toBe("#ffffff");
  expect(f.door.color).toBe("#112233");
  expect(f.roof.color).toBe("#4b4d52");
});
