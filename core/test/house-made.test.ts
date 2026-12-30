// The order a building's house is taken in: an approved made house, else a finished file, else the estimate.
// No database: the values are the ones publishing reads off a building.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ChunkFeature, houseSource } from "@opentown/contracts";
import { makeHouse } from "../src/publish/made";

setDefaultTimeout(60_000);

const dir = join(import.meta.dir, "../../tests/fixtures/houses");
const load = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8"));
const FINISHED = { v: 1, finished: "file" };

function building(opts: { model?: boolean; made?: "approved" | "waiting" | "no-plan" }) {
  const props: ChunkFeature["properties"] = { _id: "b1", _kind: "building", _p: {} };
  if (opts.model) {
    props["house.model"] = FINISHED;
    props._p["house.model"] = ["observed_photo", "high", "pack"];
  }
  if (opts.made) {
    if (opts.made !== "no-plan") props["house.plan"] = load("plan-cottage.json");
    props["house.description"] = {
      v: 1,
      at: [174.7795, -41.2906],
      front_bearing_deg: 0,
      approved: opts.made === "approved",
      description: load("desc-cottage.json"),
    };
    props._p["house.plan"] = ["derived", "medium", "pack"];
    props._p["house.description"] = ["derived", "medium", "pack"];
  }
  return props;
}

test("the order is the approved made house, the finished file, then the estimate", () => {
  expect(houseSource({ model: true, made: true, approved: true })).toBe("made");
  expect(houseSource({ model: false, made: true, approved: true })).toBe("made");
  expect(houseSource({ model: true, made: true, approved: false })).toBe("model");
  expect(houseSource({ model: true, made: false, approved: false })).toBe("model");
  expect(houseSource({ model: false, made: true, approved: false })).toBe("estimate");
  expect(houseSource({ model: false, made: false, approved: false })).toBe("estimate");
});

test("a finished file alone is left as it is", () => {
  const p = building({ model: true });
  expect(makeHouse(p)).toBe("model");
  expect(p["house.model"]).toBe(FINISHED);
});

test("a description that is not approved never replaces a finished file, and never reaches the release", () => {
  const p = building({ model: true, made: "waiting" });
  expect(makeHouse(p)).toBe("model");
  expect(p["house.model"]).toBe(FINISHED);
  expect(p["house.plan"]).toBeUndefined();
  expect(p["house.description"]).toBeUndefined();
  expect(Object.keys(p._p)).toEqual(["house.model"]);
});

test("a description that is not approved and has no finished file leaves the estimate", () => {
  const p = building({ made: "waiting" });
  expect(makeHouse(p)).toBe("estimate");
  expect(p["house.model"]).toBeUndefined();
});

test("an approved description replaces the finished file, with the description's own provenance", () => {
  const p = building({ model: true, made: "approved" });
  expect(makeHouse(p)).toBe("made");
  const model = p["house.model"] as { glb: string; finishes: Record<string, { method: string }> };
  expect(model).not.toBe(FINISHED);
  expect(model.glb.length).toBeGreaterThan(100);
  expect(model.finishes.wall!.method).toBe("derived");
  expect(p._p["house.model"]).toEqual(["derived", "medium", "pack"]);
  expect(p["house.description"]).toBeUndefined();
});

test("an approved description makes a model where there was none", () => {
  const p = building({ made: "approved" });
  expect(makeHouse(p)).toBe("made");
  expect(p["house.model"]).toBeDefined();
});

test("a description with no plan, or one the compiler cannot draw, stops the release naming the building", () => {
  expect(() => makeHouse(building({ model: true, made: "no-plan" }))).toThrow(
    /house.description of b1: .*no plan/,
  );
  const p = building({ made: "approved" });
  (p["house.plan"] as { openings: { w: number }[] }).openings[1]!.w = 20;
  expect(() => makeHouse(p)).toThrow(/house.description of b1: .*does not fit/);
  const q = building({ model: true, made: "waiting" });
  (q["house.plan"] as { openings: { w: number }[] }).openings[1]!.w = 20;
  // Not approved: checked when read, not drawn.
  expect(makeHouse(q)).toBe("model");
});
