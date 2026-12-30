// A house made from data at full detail: the invented two family house uses every part the plan can say, the
// finished model written from it keeps each of them, and a plan never loses a part or a finish without an error.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type PATTERNS, readModelClaim } from "@opentown/contracts";
import { assertDrawn, compileHouse } from "../src/compiler/compile";
import { compileModel } from "../src/compiler/model";
import { tierMesh } from "../src/compiler/pack";
import { readDescription, readPlan } from "../src/compiler/plan";
import { take } from "../src/compiler/vis";

setDefaultTimeout(120_000);

const dir = join(import.meta.dir, "../../tests/fixtures/houses");
const load = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8"));
const plan = () => load("plan-duplex.json");
const desc = () => load("desc-duplex.json");
const PLACE = {
  at: [174.7795, -41.2906] as [number, number],
  front_bearing_deg: 90,
  method: "derived" as const,
};

/** The kinds of part the duplex has one of each of: every item of the plan format's scope. */
const KINDS = [
  "wall.a",
  "roof.top",
  "cross_gable.top",
  "corner_trim.body",
  "eave_trim.body",
  "window.frame",
  "window.glass",
  "window.casing-a",
  "window.shutters",
  "door.panel",
  "door.casing-a",
  "light.body",
  "vent.body",
  "tread.body",
  "steps_railing.body",
  "garage_wall.a",
  "garage_door.panel",
  "drive.body",
  "retaining_wall.body",
  "walk.body",
  "fence.posts",
  "fence.rail",
  "gate.posts",
  "hedge.foliage",
  "shrub.foliage",
  "tree.foliage",
];

test("the two family house draws every kind of part the plan format has", () => {
  const { mesh } = compileHouse(plan(), desc());
  const kinds = new Set(Array.from(mesh.part, (p) => mesh.parts[p]!.kind));
  for (const k of KINDS) expect(kinds.has(k), k).toBe(true);
});

test("its close-up version holds each of them, as a finished model the page can draw", () => {
  const { mesh } = compileHouse(plan(), desc());
  const near = tierMesh(mesh, 0);
  const kinds = new Set(Array.from(near.part, (p) => near.parts[p]!.kind));
  // Walls and roofs may be mostly buried; what a walker looks at stays.
  for (const k of KINDS) expect(kinds.has(k), `${k} in the near version`).toBe(true);
  const claim = readModelClaim(compileModel(plan(), desc(), PLACE));
  const patterns = new Set(Object.values(claim.finishes).map((f) => f.pattern));
  for (const p of [
    "clapboard",
    "shake",
    "shingle",
    "louver",
    "fieldstone",
    "block",
    "paver",
    "asphalt",
    "glass",
    "leaf",
  ])
    expect(patterns.has(p as (typeof PATTERNS)[number]), p).toBe(true);
  expect(claim.drive).toMatchObject({ drop_m: 2.4, finish: "drive" });
  expect(claim.drive!.z[1]! - claim.drive!.z[0]!).toBeCloseTo(10);
  expect(claim.trees).toEqual([[-9, 7]]);
});

test("the same plan and description give the same finished file", () => {
  const a = compileModel(plan(), desc(), PLACE);
  const b = compileModel(plan(), desc(), PLACE);
  expect(b).toEqual(a);
});

test("changing only the door colour changes only the door", () => {
  const other = desc();
  other.finish.door = "#1f3d6b";
  const a = compileModel(plan(), desc(), PLACE);
  const b = compileModel(plan(), other, PLACE);
  expect(b.glb).toBe(a.glb);
  expect(b.finishes.door!.color).toBe("#1f3d6b");
  expect(a.finishes.door!.color).toBe("#7a2e2a");
  const { door: _a, ...restA } = a.finishes;
  const { door: _b, ...restB } = b.finishes;
  expect(restB).toEqual(restA);
  const { glb: _g, finishes: _f, ...placeA } = a;
  const { glb: _h, finishes: _i, ...placeB } = b;
  expect(placeB).toEqual(placeA);
});

test("a plan that names a part or finish the format does not have is refused", () => {
  const withKey = plan();
  withKey.openings[0].awning = true;
  expect(() => readPlan(withKey)).toThrow(/awning/);
  const topKey = plan();
  topKey.balconies = [];
  expect(() => readPlan(topKey)).toThrow(/balconies/);
  const finish = plan();
  finish.blocks[0].base = "marble";
  expect(() => readPlan(finish)).toThrow();
  const pattern = desc();
  pattern.pattern.wall = "herringbone";
  expect(() => readDescription(pattern)).toThrow();
  const colour = desc();
  colour.finish.awning = "#ffffff";
  expect(() => readDescription(colour)).toThrow(/awning/);
});

test("a part the mesh does not hold stops the build, naming it", () => {
  const p = readPlan(plan());
  const d = readDescription(desc());
  const { mesh } = compileHouse(p, d);
  const without = (kind: string) => {
    const keep: number[] = [];
    for (let t = 0; t < mesh.finish.length; t++) if (mesh.parts[mesh.part[t]!]!.kind !== kind) keep.push(t);
    return take(mesh, keep);
  };
  expect(() => assertDrawn(p, d, mesh)).not.toThrow();
  for (const [kind, said] of [
    ["window.shutters", /g-a: its panel shutters/],
    ["door.casing-a", /door-l: its casing/],
    ["vent.body", /vent-l/],
    ["retaining_wall.body", /retaining wall/],
    ["gate.posts", /gate/],
    ["hedge.foliage", /hedge-r/],
    ["steps_railing.body", /railing/],
    ["cross_gable.top", /cg-l/],
  ] as const)
    expect(() => assertDrawn(p, d, without(kind)), kind).toThrow(said);
});

test("a finish the plan asks for, or a pattern given to a finish nothing wears, stops the build", () => {
  const p = readPlan(plan());
  const d = readDescription(desc());
  expect(() => compileHouse(p, d)).not.toThrow();
  const cottage = load("desc-cottage.json");
  cottage.pattern = { stone: "fieldstone" };
  expect(() => compileHouse(load("plan-cottage.json"), cottage)).toThrow(/pattern is given to stone/);
  // A plan finish that no triangle wears: the walls of the wing are stone, so no stone anywhere is an error.
  const flat = plan();
  flat.garages = [];
  flat.blocks[1].base = "wall";
  const noStone = readPlan(flat);
  expect(() => compileHouse(noStone, d)).toThrow(/pattern is given to stone/);
});

test("a roof gable on a flat roof, a garage taller than its cut, or two garages are refused", () => {
  const flat = plan();
  flat.cross_gables[0].block = "wing";
  expect(() => readPlan(flat)).toThrow(/no gable roof/);
  const tall = plan();
  tall.garages[0].h = 2.7;
  expect(() => compileHouse(tall, desc())).toThrow(/taller than the cut/);
  const two = plan();
  two.garages.push({ ...two.garages[0], id: "garage-2", at: 0.8 });
  expect(() => compileModel(two, desc(), PLACE)).toThrow(/one drive/);
});

test("a garage on any side but the front is refused, and a cross gable too shallow to stand is too", () => {
  for (const side of ["back", "left", "right"]) {
    const p = plan();
    p.garages[0].side = side;
    expect(() => readPlan(p)).toThrow();
  }
  const thin = plan();
  thin.blocks[0].d = 0.8;
  thin.cross_gables[0].reach = 0.2;
  expect(() => compileHouse(readPlan(thin), desc())).toThrow(/./);
});
