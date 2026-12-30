// A house raised over its garage: two garage doors of their own paint on one drive, rising above the ground under a
// pent roof; porches with a gable or a slope for a roof and a lattice under them; steps that go down along the wall;
// a window in the gable and one in the foundation; a wall in the yard. The house is invented.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readModelClaim } from "@opentown/contracts";
import { compileHouse } from "../src/compiler/compile";
import { FINISHES } from "../src/compiler/mesh";
import { compileModel } from "../src/compiler/model";
import { NEAR_LIMIT, tierMesh } from "../src/compiler/pack";

setDefaultTimeout(120_000);
const load = (f: string) =>
  JSON.parse(readFileSync(join(import.meta.dir, "../../tests/fixtures/houses", f), "utf8"));
const plan = () => load("plan-raised-cottage.json");
const desc = () => load("desc-raised-cottage.json");
const PLACE = { at: [0, 0] as [number, number], front_bearing_deg: 180, method: "derived" as const };

test("every part is drawn, inside the near budget, and the model reads back", () => {
  const { mesh } = compileHouse(plan(), desc());
  const drawn = new Set(Array.from(mesh.part, (p) => `${mesh.parts[p]!.source} ${mesh.parts[p]!.kind}`));
  for (const k of [
    "g-left garage_door.panel",
    "g-right garage_door.panel",
    "g-left garage_light.body",
    "door-front door.glass",
    "bed walk.body",
    "pent pent.body",
    "porch-front porch_gable.body",
    "porch-front porch_rake.body",
    "porch-front lattice.body",
    "porch-back porch_roof.body",
    "steps-front tread.body",
    "attic wall_window_glass.body",
    "cellar wall_window_glass.body",
    "terrace yard_wall.body",
    "w-front window_post.body",
    "w-front window.shutters",
    "steps-front baluster.body",
    "main gutter.body",
    "mailbox mailbox.body",
    "meter meter.body",
    "cooler ac.body",
    "right fence_wire.body",
    "maple tree.foliage",
    "tuft shrub.body",
  ])
    expect(drawn.has(k), k).toBe(true);
  expect(tierMesh(mesh, 0).finish.length).toBeLessThan(NEAR_LIMIT);
  const model = readModelClaim(compileModel(plan(), desc(), PLACE));
  expect(model.finishes.garage!.color).toBe("#f0ede4");
  expect(model.finishes.garage2!.color).toBe("#6b7f5e");
  expect(model.finishes.bed!.title).toBe("Planting bed");
  // The number stands on the porch's post, out from the wall.
  expect(model.marks[0]!.at[2]).toBeCloseTo(3.5 + 0.03 + 1.55, 3);
  expect(model.finishes.leaf2!.color).toBe("#b4552d");
  expect(model.drive!.drop_m).toBe(1.1);
});

test("steps along the wall go down to the left of the porch", () => {
  const { mesh } = compileHouse(plan(), desc());
  let [lo, hi] = [Infinity, -Infinity];
  for (let t = 0; t < mesh.part.length; t++) {
    const p = mesh.parts[mesh.part[t]!]!;
    if (p.source !== "steps-front" || !p.kind.startsWith("tread")) continue;
    for (let k = 0; k < 3; k++) {
      lo = Math.min(lo, mesh.pos[t * 9 + k * 3]!);
      hi = Math.max(hi, mesh.pos[t * 9 + k * 3]!);
    }
  }
  expect(hi).toBeCloseTo(-4.8, 2);
  expect(lo).toBeCloseTo(-6.7, 2);
});

/** The lowest and highest y of a part's triangles. */
function heights(mesh: ReturnType<typeof compileHouse>["mesh"], source: string, kind: string) {
  const y: number[] = [];
  for (let t = 0; t < mesh.part.length; t++) {
    const p = mesh.parts[mesh.part[t]!]!;
    if (p.source === source && p.kind.startsWith(kind))
      for (let k = 0; k < 3; k++) y.push(mesh.pos[t * 9 + k * 3 + 1]!);
  }
  return [Math.min(...y), Math.max(...y)];
}

test("a yard wall steps down by courses, and goes on under the ground so it never floats", () => {
  const { mesh } = compileHouse(plan(), desc());
  const tops = new Set<number>();
  for (let t = 0; t < mesh.part.length; t++) {
    if (mesh.parts[mesh.part[t]!]!.kind !== "yard_wall.body") continue;
    const y = [1, 4, 7].map((k) => mesh.pos[t * 9 + k]!);
    // Every face is upright or level: no top slopes.
    if (y[0] === y[1] && y[1] === y[2] && y[0]! > 0) tops.add(Math.round(y[0]! * 100) / 100);
    else expect(new Set(y).size).toBeLessThanOrEqual(2);
  }
  expect([...tops].sort((a, b) => a - b)).toEqual([0.3, 0.5, 0.7, 0.9]);
  expect(heights(mesh, "terrace", "yard_wall")[0]).toBeLessThanOrEqual(-0.5);
  const level = plan();
  delete level.yard_walls[0].h_end;
  expect(heights(compileHouse(level, desc()).mesh, "terrace", "yard_wall")[1]).toBeCloseTo(0.9, 3);
});

test("a porch's gable is edged in trim boards, in front of the roof they cover", () => {
  const { mesh } = compileHouse(plan(), desc());
  const reach = (kind: string) => {
    let z = -Infinity;
    for (let t = 0; t < mesh.part.length; t++) {
      const p = mesh.parts[mesh.part[t]!]!;
      if (p.source !== "porch-front" || p.kind !== kind) continue;
      if (kind === "porch_rake.body") expect(FINISHES[mesh.finish[t]!]).toBe("trim");
      for (const k of [2, 5, 8]) z = Math.max(z, mesh.pos[t * 9 + k]!);
    }
    return z;
  };
  expect(reach("porch_rake.body")).toBeGreaterThan(reach("porch_roof.body") + 0.02);
});

test("siding runs down past the first floor, and to it when nothing says otherwise", () => {
  expect(heights(compileHouse(plan(), desc()).mesh, "main", "foundation")[1]).toBeCloseTo(0.6, 3);
  const { siding_from_m: _, ...plain } = desc();
  expect(heights(compileHouse(plan(), plain).mesh, "main", "foundation")[1]).toBeCloseTo(1.3, 3);
  expect(() => compileHouse(plan(), { ...desc(), siding_from_m: 1.5 })).toThrow(/above the first floor/);
});

test("what does not fit is refused", () => {
  const odd = plan();
  odd.openings[1].grid.cols = 3;
  expect(() => compileHouse(odd, desc())).toThrow(/do not share out over 2 windows/);
  const hung = plan();
  hung.fixtures[2].y = 2;
  expect(() => compileHouse(hung, desc())).toThrow(/cooler: an air conditioner stands on the ground/);
  const tall = plan();
  tall.garages[0].doors[0].h = 2.4;
  expect(() => compileHouse(tall, desc())).toThrow(/taller than the cut under the house and its first floor/);
  const crowded = plan();
  crowded.garages[0].doors[1].at = 0.5;
  expect(() => compileHouse(crowded, desc())).toThrow(/g-right: stands on g-left/);
  const lights = plan();
  lights.garages[0].doors[0].lights = 8;
  lights.garages[0].doors[0].w = 1.5;
  expect(() => compileHouse(lights, desc())).toThrow(/g-left: no room for its lights/);
  const attic = plan();
  attic.wall_windows[0].at = 0.1;
  expect(() => compileHouse(attic, desc())).toThrow(/attic: does not fit/);
  expect(() => compileHouse(plan(), { ...desc(), floor_m: 0.3 })).toThrow();
});
