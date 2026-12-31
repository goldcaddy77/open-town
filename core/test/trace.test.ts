import { expect, test } from "bun:test";
import { estimate } from "../src/estimators";
import { estimateRecipe, INPUTS_MARK, noteWithInputs } from "../src/trace";

const outline = { stable_key: "bldg-1", role: "footprint", geometry_claim_id: "g-1" };

test("a note names the facts and each outline by thing, role and claim", () => {
  const n = noteWithInputs("roof guessed", 2, [outline]);
  expect(n).toBe(
    "roof guessed; inputs: 2 facts (see claim_derivations); outline of bldg-1, role footprint, claim g-1",
  );
});

test("an estimate that used nothing about the building says exactly that", () => {
  expect(noteWithInputs("usual roof", 0, [])).toBe(
    "usual roof; inputs: nothing about this building, a usual value for the area",
  );
});

test("a note that already names its inputs is left alone", () => {
  const once = noteWithInputs("x", 1, []);
  expect(noteWithInputs(once, 0, [outline])).toBe(once);
  expect(once).toContain(INPUTS_MARK);
});

test("the recipe carries the method and the version", () => {
  expect(estimateRecipe("roof.form", "abc")).toBe("estimate:roof.form@abc");
});

test("a usual height names nothing, a measured one and an outline name exactly what they used", () => {
  const ring: [number, number][] = [
    [0, 0],
    [10, 0],
    [10, 6],
    [0, 6],
    [0, 0],
  ];
  const run = (values: Record<string, unknown>) =>
    estimate({
      settings: {},
      buildings: [{ entity_id: "b1", stable_key: "k1", ring, front_bearing_deg: null, values }],
    });
  const by = (rows: ReturnType<typeof run>, key: string) => rows.find((r) => r.key === key)!.inputs;
  const usual = run({});
  expect(by(usual, "height.top_elevation_m")).toEqual({ keys: [], outlines: [], things: [] });
  expect(by(usual, "roof.ridge_bearing_deg")).toEqual({ keys: [], outlines: ["b1"], things: [] });
  const stated = run({ stories: 2 });
  expect(by(stated, "height.top_elevation_m").keys).toEqual(["stories"]);
  // The eave and the roof form carry what the height they were worked out from carries.
  expect(by(stated, "height.eave_elevation_m").keys).toEqual(["stories"]);
  expect(by(stated, "roof.form").keys).toEqual(["stories"]);
});
