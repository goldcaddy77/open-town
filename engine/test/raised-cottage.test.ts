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

/** The span of a part's triangles along one axis (0 x, 1 y, 2 z). */
function span(mesh: ReturnType<typeof compileHouse>["mesh"], source: string, kind: string, axis: number) {
  const v: number[] = [];
  for (let t = 0; t < mesh.part.length; t++) {
    const p = mesh.parts[mesh.part[t]!]!;
    if (p.source === source && p.kind === kind)
      for (let k = 0; k < 3; k++) v.push(mesh.pos[t * 9 + k * 3 + axis]!);
  }
  return v;
}

test("a detail that would be left out without a word is refused", () => {
  const cases: [RegExp, (p: ReturnType<typeof plan>) => void][] = [
    [/garage: it lists its doors/, (p) => (p.garages[0].lights = 4)],
    [/garage: it lists its doors/, (p) => (p.garages[0].panels = 6)],
    [/w-left: a shutter's width and no shutters/, (p) => (p.openings[2].shutter_w = 0.3)],
    [/door-back: only a window has units or shutters/, (p) => (p.openings[4].shutters = "panel")],
    [/door-back: panes and no glass/, (p) => (p.openings[4].grid = { cols: 3, rows: 3 })],
    [/w-left: a window has no panels/, (p) => (p.openings[2].panels = 4)],
    [/mailbox: only a vent has a paint/, (p) => (p.fixtures[0].paint = "trim")],
    [/porch-front: a flat roof does not rise/, (p) => (p.porches[0].roof = "flat")],
  ];
  for (const [says, change] of cases) {
    const p = plan();
    change(p);
    expect(() => compileHouse(p, desc())).toThrow(says);
  }
});

test("the glass in a door is drawn with the panes it is given, over all of its panels", () => {
  const drawn = (door: object, kind: string) => {
    const p = plan();
    Object.assign(p.openings[0], door);
    return span(compileHouse(p, desc()).mesh, "door-front", kind, 0).length;
  };
  for (const glass of ["top", "half", "full"])
    expect(drawn({ glass, grid: { cols: 3, rows: 3 } }, "door.glass")).toBeGreaterThan(
      drawn({ glass, grid: { cols: 3, rows: 1 } }, "door.glass"),
    );
  for (const glass of ["top", "half"])
    expect(drawn({ glass, panels: 6 }, "door.panel")).toBeGreaterThan(
      drawn({ glass, panels: 2 }, "door.panel"),
    );
});

test("no post stands in a porch's entry, wherever the entry is", () => {
  const p = plan();
  Object.assign(p.porches[0], { from: 0, to: 1, posts: 5, entry: { edge: "out", at: 0.25, w: 1.2 } });
  p.pents = [];
  const x = span(compileHouse(p, desc()).mesh, "porch-front", "porch_post.body", 0);
  // The entry's middle stands a quarter of the way along the ten metre front.
  expect(x.filter((v) => v > -3.1 + 0.01 && v < -1.9 - 0.01)).toEqual([]);
  // A post stands on each side of it: the wall starts at -5, so the entry runs from -3.1 to -1.9.
  for (const side of [-3.17, -1.83]) expect(x.some((v) => Math.abs(v - side) < 0.02)).toBe(true);
  // Nothing frames the porch's middle, where there is no way in: one post stands there.
  expect(x.filter((v) => Math.abs(v) < 0.08).length).toBeGreaterThan(0);
});

test("a gutter stops at a cross gable, and what hangs between raised garage doors is not buried", () => {
  const p = plan();
  p.cross_gables = [{ id: "bay", block: "main", side: "left", at: 0.5, w: 3, reach: 0.4 }];
  p.fixtures.push({ id: "lamp", kind: "light", block: "main", side: "front", at: 0.7, y: 0.8 });
  const { mesh } = compileHouse(p, desc());
  for (let t = 0; t < mesh.part.length; t++) {
    if (mesh.parts[mesh.part[t]!]!.kind !== "gutter.body" || mesh.pos[t * 9]! > 0) continue;
    const z = [2, 5, 8].map((k) => mesh.pos[t * 9 + k]!);
    expect(Math.min(...z) >= 1.4 || Math.max(...z) <= -1.4).toBe(true);
  }
  const wall = Math.max(...span(mesh, "garage", "garage_wall.a", 2));
  expect(Math.max(...span(mesh, "lamp", "light.body", 2))).toBeGreaterThan(wall + 0.1);
  Object.assign(p.numbers[0], { at: 0.7, y: 0.7, out: 0 });
  expect(compileModel(p, desc(), PLACE).marks[0]!.at[2]).toBeGreaterThan(wall);
});
