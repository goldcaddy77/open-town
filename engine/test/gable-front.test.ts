// The details a two family house needs that one paint, one roof kind and one text a house could not say: a second
// door paint, glass in a door, dormers, a chimney, a hip roof, a landing, house numbers, and which finishes and
// which walls nobody saw. The house is invented.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readModelClaim } from "@opentown/contracts";
import { compileHouse } from "../src/compiler/compile";
import { compileModel } from "../src/compiler/model";
import { NEAR_LIMIT, tierMesh } from "../src/compiler/pack";

setDefaultTimeout(120_000);
const load = (f: string) =>
  JSON.parse(readFileSync(join(import.meta.dir, "../../tests/fixtures/houses", f), "utf8"));
const plan = () => load("plan-gable-front.json");
const desc = () => load("desc-gable-front.json");
const PLACE = { at: [0, 0] as [number, number], front_bearing_deg: 180, method: "derived" as const };

test("every part is drawn, and the model reads back with its numbers and what nobody saw", () => {
  const { mesh } = compileHouse(plan(), desc());
  const kinds = new Set(Array.from(mesh.part, (p) => mesh.parts[p]!.kind));
  for (const k of ["dormer.wall", "dormer_window_glass.body", "chimney.body", "landing.body", "door.glass"])
    expect(kinds.has(k), k).toBe(true);
  const model = readModelClaim(compileModel(plan(), desc(), PLACE));
  expect(model.marks.map((m) => m.text)).toEqual(["901A", "901B"]);
  expect(model.finishes.door!.color).toBe("#1fa3a8");
  expect(model.finishes.door2!.color).toBe("#e07b2f");
  expect(model.finishes.foundation!.method).toBe("estimated");
  expect(model.finishes.wall!.method).toBe("derived");
  expect(model.seen_from_z).toBe(-6);
  expect(JSON.stringify(compileModel(plan(), desc(), PLACE))).toBe(
    JSON.stringify(compileModel(plan(), desc(), PLACE)),
  );
});

test("the near version stays inside its budget", () => {
  const { mesh } = compileHouse(plan(), desc());
  expect(tierMesh(mesh, 0).finish.length).toBeLessThan(NEAR_LIMIT);
});

test("a detail that cannot be drawn is an error, never dropped", () => {
  const p = plan();
  p.dormers[0].side = "front";
  expect(() => compileHouse(p, desc())).toThrow(/dormer-l: the front of main is not a sloping side/);
  const d = desc();
  delete d.numbers["no-r"];
  expect(() => compileHouse(plan(), d)).toThrow(/no-r: no text for this house number/);
  expect(() => compileModel(plan(), { ...desc(), estimated: ["stone"] }, PLACE)).toThrow(
    /nothing wears: stone/,
  );
  const w = plan();
  w.openings.find((o: { id: string }) => o.id === "g-m").glass = "half";
  expect(() => compileHouse(w, desc())).toThrow(/only a door/);
});
