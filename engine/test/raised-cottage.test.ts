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
import { mound } from "../src/compiler/plants";

// Each test compiles a whole house (several seconds apiece), so the file runs well over 5 s.
setDefaultTimeout(120_000);
const load = (f: string) =>
  JSON.parse(readFileSync(join(import.meta.dir, "../../tests/fixtures/houses", f), "utf8"));
const plan = () => load("plan-raised-cottage.json");
const desc = () => load("desc-raised-cottage.json");
const PLACE = {
  at: [0, 0] as [number, number],
  front_bearing_deg: 180,
  method: "derived" as const,
};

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
  Object.assign(p.porches[0], {
    from: 0,
    to: 1,
    posts: 5,
    entry: { edge: "out", at: 0.25, w: 1.2 },
  });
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
  p.fixtures.push({
    id: "lamp",
    kind: "light",
    block: "main",
    side: "front",
    at: 0.7,
    y: 0.8,
  });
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

/** Every triangle of a part, as three corners. */
function trianglesOf(mesh: ReturnType<typeof compileHouse>["mesh"], source: string, kind: string) {
  const out: [number, number, number][][] = [];
  for (let t = 0; t < mesh.part.length; t++) {
    const p = mesh.parts[mesh.part[t]!]!;
    if (p.source !== source || p.kind !== kind) continue;
    out.push(
      [0, 1, 2].map((k) => [0, 1, 2].map((a) => mesh.pos[t * 9 + k * 3 + a]!) as [number, number, number]),
    );
  }
  return out;
}

/** The share of the part's box, seen along an axis, that its triangles cover (the whole box, corners too). */
function cover(tris: [number, number, number][][], across: number, up: number) {
  const pts = tris.flat();
  const lo = [across, up].map((a) => Math.min(...pts.map((p) => p[a]!)));
  const hi = [across, up].map((a) => Math.max(...pts.map((p) => p[a]!)));
  const n = 40;
  let covered = 0;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const x = lo[0]! + ((i + 0.5) / n) * (hi[0]! - lo[0]!);
      const y = lo[1]! + ((j + 0.5) / n) * (hi[1]! - lo[1]!);
      const hit = tris.some(([a, b, c]) => {
        if (!a || !b || !c) return false;
        const s = (p: number[], q: number[]) =>
          (x - q[across]!) * (p[up]! - q[up]!) - (p[across]! - q[across]!) * (y - q[up]!);
        const d = [s(a, b), s(b, c), s(c, a)];
        return d.every((e) => e >= 0) || d.every((e) => e <= 0);
      });
      if (hit) covered++;
    }
  return covered / (n * n);
}

/** The outer radius of a part's points about (cx, cz), seen from above, the largest in each of `bins` angular sectors. */
function outline(pts: number[][], cx: number, cz: number, bins: number) {
  const r = new Array<number>(bins).fill(0);
  for (const q of pts) {
    const k = Math.floor(((Math.atan2(q[2]! - cz, q[0]! - cx) + Math.PI) / (2 * Math.PI)) * bins) % bins;
    r[k] = Math.max(r[k]!, Math.hypot(q[0]! - cx, q[2]! - cz));
  }
  return r;
}

test("a tree's crown is full: small triangles, and most of its box filled from the front and the side", () => {
  const { mesh } = compileHouse(plan(), desc());
  for (const [id, height] of [
    ["oak", 8],
    ["maple", 9],
  ] as const) {
    const tris = trianglesOf(mesh, id, "tree.foliage");
    expect(tris.length).toBeGreaterThan(0);
    for (const t of tris)
      for (let k = 0; k < 3; k++) {
        const a = t[k]!;
        const b = t[(k + 1) % 3]!;
        expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).toBeLessThanOrEqual(height / 10);
      }
    expect(cover(tris, 0, 1)).toBeGreaterThan(0.65);
    expect(cover(tris, 2, 1)).toBeGreaterThan(0.65);
    expect(Math.max(...tris.flat().map((p) => p[1]))).toBeCloseTo(height, 0);
  }
});

test("a shrub of half a metre or more is a loose mound with an uneven edge; a smaller one stays a tuft", () => {
  const p = plan();
  p.yard.shrubs = [
    { id: "round", x: 0, z: 8, size: 1.5 },
    { id: "edge", x: 3, z: 8, size: 0.5 },
    { id: "small", x: 6, z: 8, size: 0.49 },
  ];
  const { mesh } = compileHouse(p, desc());
  const tris = trianglesOf(mesh, "round", "shrub.foliage");
  expect(trianglesOf(mesh, "round", "shrub.body")).toEqual([]);
  expect(trianglesOf(mesh, "edge", "shrub.body")).toEqual([]);
  expect(trianglesOf(mesh, "edge", "shrub.foliage").length).toBeGreaterThan(0);
  expect(trianglesOf(mesh, "small", "shrub.foliage")).toEqual([]);
  expect(trianglesOf(mesh, "small", "shrub.body").length).toBeGreaterThan(0);
  const pts = tris.flat();
  expect(Math.max(...pts.map((q) => q[1]))).toBeLessThan(1.5 * 0.5);
  expect(Math.min(...pts.map((q) => q[1]))).toBeGreaterThanOrEqual(0);
  // The outer edge swings with the angle by about a twelfth of the width or more: not a circle, not a box.
  const edge = outline(pts, 0, 8, 12);
  expect(Math.min(...edge)).toBeGreaterThan(0);
  expect(Math.max(...edge) - Math.min(...edge)).toBeGreaterThan(0.1);
  // Seen from above it fills far less of its box than a block does.
  expect(cover(tris, 0, 2)).toBeLessThan(0.8);
});

test("a shrub's clumps are shut to the ground: every open edge lies on it", () => {
  // An edge shared by two facets is shut; one used once is open, and may only be where the ground cut the clump.
  const used = new Map<string, { n: number; y: number[] }>();
  const key = (p: readonly number[]) => p.map((v) => v.toFixed(6)).join(",");
  for (const f of mound(0, 0, 1.5, "round"))
    for (let k = 0; k < 3; k++) {
      const a = f.tri[k]!;
      const b = f.tri[(k + 1) % 3]!;
      const e = [key(a), key(b)].sort().join("|");
      const seen = used.get(e) ?? { n: 0, y: [a[1], b[1]] };
      seen.n++;
      used.set(e, seen);
    }
  const open = [...used.values()].filter((e) => e.n === 1);
  expect(open.length).toBeGreaterThan(0);
  for (const e of open) expect(e.y).toEqual([0, 0]);
});

test("a tree's crown has a bumpy outline, not a smooth ellipsoid", () => {
  const { mesh } = compileHouse(plan(), desc());
  const pts = trianglesOf(mesh, "oak", "tree.foliage").flat();
  const t = plan().yard.trees.find((q: { id: string }) => q.id === "oak");
  const edge = outline(pts, t.x, t.z, 24);
  expect(Math.min(...edge)).toBeGreaterThan(0);
  expect(Math.max(...edge) - Math.min(...edge)).toBeGreaterThan(0.02 * t.height);
});

test("a plan with no shrubs and no trees draws no leaves", () => {
  const p = plan();
  p.yard.shrubs = [];
  p.yard.trees = [];
  const { mesh } = compileHouse(p, desc());
  expect(Array.from(mesh.part).some((i) => /foliage/.test(mesh.parts[i]!.kind))).toBe(false);
});

test("a house with two trees and six shrubs stays inside the near budget, and the same plan draws the same bytes", () => {
  const p = plan();
  p.yard.shrubs = Array.from({ length: 6 }, (_, i) => ({
    id: `s${i}`,
    x: -8 + i * 2.5,
    z: 12,
    size: 1 + i * 0.4,
  }));
  const a = compileHouse(p, desc()).mesh;
  expect(tierMesh(a, 0).finish.length).toBeLessThan(NEAR_LIMIT);
  expect(Buffer.from(a.pos.buffer).equals(Buffer.from(compileHouse(p, desc()).mesh.pos.buffer))).toBe(true);
});

// Drive walls that step down with caps, and a fence that runs past its side: an invented house of its own.
const driveHouse = () => ({ plan: load("plan-drive-walls.json"), desc: load("desc-drive-walls.json") });

/** The extent [min, max] of x, y and z over a part's triangles, and the triangles themselves as their lowest and highest y per start in z. */
function extent(mesh: ReturnType<typeof compileHouse>["mesh"], source: string, kind: string) {
  const r = [
    [Infinity, -Infinity],
    [Infinity, -Infinity],
    [Infinity, -Infinity],
  ] as [number, number][];
  const tris: { z0: number; z1: number; y0: number; y1: number }[] = [];
  for (let t = 0; t < mesh.part.length; t++) {
    const p = mesh.parts[mesh.part[t]!]!;
    if (p.source !== source || p.kind !== kind) continue;
    const z = [2, 5, 8].map((k) => mesh.pos[t * 9 + k]!);
    const y = [1, 4, 7].map((k) => mesh.pos[t * 9 + k]!);
    tris.push({ z0: Math.min(...z), z1: Math.max(...z), y0: Math.min(...y), y1: Math.max(...y) });
    for (let a = 0; a < 3; a++)
      for (let v = 0; v < 3; v++) {
        const x = mesh.pos[t * 9 + v * 3 + a]!;
        r[a]![0] = Math.min(r[a]![0], x);
        r[a]![1] = Math.max(r[a]![1], x);
      }
  }
  return { r, tris };
}

test("drive walls step down in courses with caps, run on past the slope, and leave no gap under any step", () => {
  const { plan: p, desc: d } = driveHouse();
  const { mesh } = compileHouse(p, d);
  const wall = extent(mesh, "garage", "retaining_wall.body");
  const cap = extent(mesh, "garage", "retaining_wall_cap.body");
  const front = 7;
  const [drop, drive] = [p.garages[0].drop_m, p.garages[0].drive_m];
  // From the house to the end of the slope and then 3 m on.
  expect(wall.r[2]![0]).toBeCloseTo(front, 3);
  expect(wall.r[2]![1]).toBeCloseTo(front + drive + 3, 3);
  // The tops step from 1.0 down to 0.3 m, a cap of 0.06 m on each in its own finish.
  const tops = (e: typeof wall) =>
    [...new Set(e.tris.filter((t) => t.y0 === t.y1).map((t) => Math.round(t.y0 * 100) / 100))].sort(
      (a, b) => b - a,
    );
  const runTops = tops(wall).filter((y) => y > 0);
  expect(runTops[0]).toBeCloseTo(1, 2);
  expect(runTops.at(-1)).toBeCloseTo(0.3, 2);
  expect(runTops.length).toBeGreaterThan(3);
  // Each cap's own top is 0.06 m over the step it lies on.
  const capTops = tops(cap).filter((y) => !runTops.includes(y));
  expect(capTops.map((y) => Math.round((y - 0.06) * 100) / 100)).toEqual(runTops);
  const finishes = new Set<string>();
  for (let t = 0; t < mesh.part.length; t++)
    if (mesh.parts[mesh.part[t]!]!.kind === "retaining_wall_cap.body")
      finishes.add(FINISHES[mesh.finish[t]!]!);
  expect([...finishes]).toEqual(["trim"]);
  // The run-on carries a cap too.
  expect(cap.r[2]![1]).toBeCloseTo(front + drive + 3, 3);
  // No gap: every step's stones go 0.2 m below the drive at the step's low end, or under the ground past the slope.
  const driveAt = (z: number) => -drop + (drop * Math.min(z - front, drive)) / drive;
  const bottoms = new Map<number, number>();
  for (const t of wall.tris)
    if (t.z1 > t.z0) bottoms.set(t.z0, Math.min(bottoms.get(t.z0) ?? Infinity, t.y0));
  for (const [z, y] of bottoms) {
    if (z >= front + drive - 1e-6) expect(y).toBeLessThanOrEqual(-0.5);
    else expect(y).toBeLessThanOrEqual(driveAt(z) - 0.2 + 1e-4);
  }
});

test("a plan without the new drive wall values keeps its one level wall that ends with the drive", () => {
  const { plan: p, desc: d } = driveHouse();
  for (const k of ["wall_h_m", "wall_h_end_m", "wall_cap", "wall_run_m"]) delete p.garages[0][k];
  const { mesh } = compileHouse(p, d);
  const wall = extent(mesh, "garage", "retaining_wall.body");
  expect(wall.r[2]).toEqual([7, 13]);
  expect(wall.r[1]![1]).toBeCloseTo(0.1, 3);
  expect(extent(mesh, "garage", "retaining_wall_cap.body").tris.length).toBe(0);
});

test("a fence runs on past each end of its side, and a gate stands open off the fence line only when it says so", () => {
  const { plan: p, desc: d } = driveHouse();
  // The side is 7 m long, from z = 0 to 7: 2.5 m on past the front and 4 m past the back.
  const mesh = compileHouse(p, d).mesh;
  const post = (pl: typeof p) => extent(compileHouse(pl, d).mesh, "right", "fence.posts").r;
  const [x, , z] = extent(mesh, "right", "fence.posts").r;
  expect(z![0]).toBeCloseTo(-4.05, 2);
  expect(z![1]).toBeCloseTo(7 + 2.5 + 0.05, 2);
  const plain = driveHouse().plan;
  delete plain.yard.fence.run_start_m;
  delete plain.yard.fence.run_end_m;
  const [, , zPlain] = post(plain);
  expect(zPlain![0]).toBeCloseTo(-0.05, 2);
  expect(zPlain![1]).toBeCloseTo(7.05, 2);
  // An open gate swings off the line of the fence (x = 11); a shut one stays on it.
  const gate = (m: typeof mesh) => extent(m, "right.gate0", "gate.infill").r[0]!;
  expect(x![1]).toBeCloseTo(11.05, 2);
  const open = gate(mesh);
  expect(Math.max(11 - open[0], open[1] - 11)).toBeGreaterThan(0.5);
  p.yard.fence.gates[0].open = false;
  const shut = gate(compileHouse(p, d).mesh);
  expect(Math.max(11 - shut[0], shut[1] - 11)).toBeLessThan(0.1);
});

test("a wrong drive wall or fence value is refused with the part named", () => {
  const bad = (edit: (p: ReturnType<typeof driveHouse>["plan"]) => void) => {
    const { plan: p, desc: d } = driveHouse();
    edit(p);
    return () => compileHouse(p, d);
  };
  expect(bad((p) => (p.garages[0].wall_h_m = 0))).toThrow(
    /garage: wall_h_m and wall_h_end_m are between 0.1 and 3 m/,
  );
  expect(bad((p) => (p.garages[0].wall_h_end_m = 4))).toThrow(
    /garage: wall_h_m and wall_h_end_m are between/,
  );
  expect(bad((p) => (p.garages[0].wall_run_m = -1))).toThrow(/garage: wall_run_m is between 0 and 20 m/);
  expect(bad((p) => (p.garages[0].wall_cap = "gold"))).toThrow(/wall_cap/);
  expect(bad((p) => (p.yard.fence.run_end_m = -2))).toThrow(
    /the fence: run_start_m and run_end_m are between 0 and 30 m/,
  );
});

// The small things on a house: downspouts, a vent pipe, the electric service, path lights and a drain, on an invented plan.
const small = () => load("plan-small-parts.json");
const smallDesc = () => load("desc-small-parts.json");

/** The highest surface of a part over (x, z) seen from above, by the plan of each triangle. */
function topAt(tris: [number, number, number][][], x: number, z: number) {
  let top = -Infinity;
  for (const [a, b, c] of tris) {
    const det = (b![2]! - c![2]!) * (a![0]! - c![0]!) + (c![0]! - b![0]!) * (a![2]! - c![2]!);
    if (Math.abs(det) < 1e-9) continue;
    const l1 = ((b![2]! - c![2]!) * (x - c![0]!) + (c![0]! - b![0]!) * (z - c![2]!)) / det;
    const l2 = ((c![2]! - a![2]!) * (x - c![0]!) + (a![0]! - c![0]!) * (z - c![2]!)) / det;
    const l3 = 1 - l1 - l2;
    if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
    top = Math.max(top, l1 * a![1]! + l2 * b![1]! + l3 * c![1]!);
  }
  return top;
}
const range = (tris: [number, number, number][][], axis: number) => {
  const v = tris.flat().map((p) => p[axis]!);
  return [Math.min(...v), Math.max(...v)] as const;
};

test("each small part is drawn where the plan says: on the wall, through the roof, on the ground", () => {
  const { mesh } = compileHouse(small(), smallDesc());
  // The corner downspout: on the front wall (z 3.5) by the right corner (x 5), ground to gutter, and a length on the ground.
  const spout = trianglesOf(mesh, "spout-corner", "downspout.body");
  const [x0, x1] = range(spout, 0);
  const [y0, y1] = range(spout, 1);
  const [z0, z1] = range(spout, 2);
  expect(x1).toBeLessThanOrEqual(5);
  expect(x1).toBeGreaterThan(4.7);
  expect(z0).toBeGreaterThanOrEqual(3.5);
  expect(z1).toBeCloseTo(3.5 + 0.02 + 0.04 + 1.2, 1);
  expect(y0).toBeLessThan(0.05);
  expect(y1).toBeGreaterThan(2.6);
  expect(y1).toBeLessThan(3.0);
  expect(x0).toBeLessThan(4.9);
  // The run lies on the ground, not above it.
  const run = spout.filter((t) => t.some((p) => p[2] > 3.6) && t.every((p) => p[1] < 0.5));
  expect(range(run, 1)[0]).toBe(0);
  expect(range(run, 1)[1]).toBeCloseTo(0.08, 3);
  // Without a run it ends at the ground by its own wall: the back one, on z -3.5, facing -z.
  const back = trianglesOf(mesh, "spout-back", "downspout.body");
  expect(range(back, 2)[1]).toBeLessThanOrEqual(-3.5);
  expect(range(back, 2)[0]).toBeLessThan(-3.5);
  expect(range(back, 2)[0]).toBeGreaterThan(-4.0);
  expect(range(back, 1)[0]).toBeLessThan(0.05);
  // The vent pipe starts below the roof where it stands, and rises 0.5 m above it.
  const roof = trianglesOf(mesh, "main", "roof.top");
  const deck = topAt(roof, 1.5, 1.2);
  expect(deck).toBeGreaterThan(3);
  const stack = trianglesOf(mesh, "stack", "roof_vent.body");
  expect(range(stack, 1)[0]).toBeLessThan(deck);
  expect(range(stack, 1)[1]).toBeCloseTo(deck + 0.5, 1);
  expect(range(stack, 0)[0]).toBeGreaterThan(1.4);
  expect(range(stack, 0)[1]).toBeLessThan(1.6);
  // The service stands on the right wall (x 5), from 1.2 m up past the eave (3.0 m).
  const wire = trianglesOf(mesh, "service", "service.body");
  expect(range(wire, 0)[0]).toBeGreaterThanOrEqual(5);
  expect(range(wire, 0)[1]).toBeLessThan(5.2);
  expect(range(wire, 1)[0]).toBeCloseTo(1.2, 2);
  expect(range(wire, 1)[1]).toBeGreaterThan(3.2);
  // A path light is low, in the yard, on the ground.
  const lamp = trianglesOf(mesh, "lamp-b", "path_light.body");
  expect(range(lamp, 1)[0]).toBeCloseTo(0, 3);
  expect(range(lamp, 1)[1]).toBeCloseTo(0.84, 2);
  expect(range(lamp, 0)[0]).toBeGreaterThan(3.3);
  expect(range(lamp, 2)[1]).toBeLessThan(7.2);
  // The drain lies on the drive: its top is a hand above the drive's surface, over the same spot.
  const grate = trianglesOf(mesh, "grate", "drain.body");
  const drive = trianglesOf(mesh, "garage", "drive.body");
  const spot = [-2, 3.5 + 1.5] as const;
  const surface = topAt(drive, spot[0], spot[1]);
  expect(surface).toBeCloseTo(-2.3 + (2.3 * 1.5) / 6, 2);
  expect(topAt(grate, spot[0], spot[1])).toBeGreaterThan(surface);
  expect(topAt(grate, spot[0], spot[1])).toBeLessThan(surface + 0.05);
  expect(range(grate, 0)[1] - range(grate, 0)[0]).toBeCloseTo(0.6, 1);
});

test("the small parts are in the near version only, and the house stays inside the near budget", () => {
  const { mesh } = compileHouse(small(), smallDesc());
  expect(tierMesh(mesh, 0).finish.length).toBeLessThan(NEAR_LIMIT);
  const kinds = new Set(["downspout", "roof_vent", "service", "path_light", "drain"]);
  const names = (tier: number) => {
    const t = tierMesh(mesh, tier);
    return new Set(Array.from(t.part, (p) => t.parts[p]!.kind.split(".")[0]!));
  };
  for (const k of kinds) expect(names(0).has(k), k).toBe(true);
  for (const k of kinds) expect(names(1).has(k), k).toBe(false);
});

test("a plan that names none of the small parts compiles to the same bytes", () => {
  const bare = small();
  for (const k of ["downspouts", "roof_vents", "services", "path_lights", "drains"]) delete bare[k];
  const empty = { ...bare, downspouts: [], roof_vents: [], services: [], path_lights: [], drains: [] };
  const a = compileHouse(bare, smallDesc()).mesh;
  const b = compileHouse(empty, smallDesc()).mesh;
  expect(Buffer.from(a.pos.buffer).equals(Buffer.from(b.pos.buffer))).toBe(true);
  expect(a.part.length).toBe(b.part.length);
  expect(a.part.length).toBeLessThan(compileHouse(small(), smallDesc()).mesh.part.length);
});

test("a small part that cannot stand where it is put is refused, naming it", () => {
  const cases: [RegExp, (p: ReturnType<typeof small>) => void][] = [
    [/stack: a vent pipe has to stand through a sloping roof/, (p) => (p.roof_vents[0].x = 20)],
    [
      /stack: a vent pipe has to stand through a sloping roof/,
      (p) => {
        p.blocks[0].gutter = false;
        p.blocks[0].roof = { kind: "flat", overhang: 0.2 };
      },
    ],
    [/grate: no sunken drive: there is no garage garage/, (p) => (p.garages = [])],
    [/grate: the drain does not fit in the drive of garage/, (p) => (p.drains[0].out_m = 6)],
    [/grate: the drain does not fit in the drive of garage/, (p) => (p.drains[0].at = 0)],
    [/service: no block nowhere/, (p) => (p.services[0].block = "nowhere")],
    [/lamp-a: duplicate id|duplicate id lamp-a/, (p) => (p.path_lights[1].id = "lamp-a")],
  ];
  for (const [says, change] of cases) {
    const p = small();
    change(p);
    expect(() => compileHouse(p, smallDesc())).toThrow(says);
  }
});
