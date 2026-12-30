// Pascal's pinned part code, through its one entry point, on an invented house. No browser, no network.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildPascal, DRAWN_KINDS, type PascalNode, type PascalTriangles } from "../src/compiler/pascal";

const PINNED = join(import.meta.dir, "../pascal");
const paint = (...names: string[]) => Object.fromEntries(names.map((n) => [n, `scene:${n}`]));

const HOUSE: PascalNode[] = [
  { type: "building", id: "building_1", position: [10, 0.5, 0] },
  { type: "level", id: "level_1", parentId: "building_1", height: 2.7 },
  { type: "level", id: "level_2", parentId: "building_1", level: 1, height: 2.7 },
  {
    type: "wall",
    id: "wall_front",
    parentId: "level_1",
    start: [0, 0],
    end: [8, 0],
    thickness: 0.16,
    slots: { a: "scene:siding", b: "scene:plaster", edge: "scene:siding" },
  },
  { type: "wall", id: "wall_side", parentId: "level_1", start: [8, 0], end: [8, -6], thickness: 0.16 },
  {
    type: "window",
    id: "window_1",
    parentId: "wall_front",
    position: [2, 1.5, 0],
    width: 1.2,
    height: 1.4,
    slots: paint("frame", "glass"),
  },
  {
    type: "door",
    id: "door_1",
    parentId: "wall_front",
    position: [5, 1.05, 0],
    width: 0.9,
    height: 2.1,
    slots: paint("panel", "frame"),
  },
  { type: "roof", id: "roof_1", parentId: "level_2", position: [4, 0, -3] },
  {
    type: "roof-segment",
    id: "rseg_1",
    parentId: "roof_1",
    roofType: "gable",
    width: 8,
    depth: 6,
    pitch: 35,
  },
  {
    type: "fence",
    id: "fence_1",
    parentId: "level_1",
    start: [0, 4],
    end: [6, 4],
    height: 1.1,
    style: "picket",
    slots: paint("posts", "infill", "base", "rail"),
  },
  {
    type: "tree",
    id: "tree_1",
    parentId: "level_1",
    position: [-4, 0, 4],
    form: "round",
    heightM: 6,
    spreadM: 4,
    seed: 3,
    slots: { bark: "scene:trunk", foliage: "scene:leaf" },
  },
];

/** The box round one node's triangles, optionally one slot's: [x0, y0, z0, x1, y1, z1], and how many. */
function box(t: PascalTriangles, node: string, slot?: string) {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  let count = 0;
  t.part.forEach((id, i) => {
    const p = t.parts[id]!;
    if (p.node !== node || (slot && p.slot !== slot)) return;
    count++;
    for (let v = 0; v < 9; v++) {
      const n = t.pos[i * 9 + v]!;
      b[v % 3] = Math.min(b[v % 3]!, n);
      b[(v % 3) + 3] = Math.max(b[(v % 3) + 3]!, n);
    }
  });
  return { b, count };
}

const built = buildPascal(HOUSE);

test("a wall, a window, a door, a roof, a fence and a tree all come out", () => {
  const kinds = new Set(built.parts.map((p) => p.kind));
  for (const kind of ["wall", "window", "door", "roof", "fence", "tree"] as const)
    expect(kinds).toContain(kind);
  expect(built.pos.length).toBe(built.part.length * 9);
  expect(built.out.length).toBe(built.part.length * 3);
  expect(built.pos.every(Number.isFinite)).toBe(true);
  expect(Math.max(...new Set(built.part))).toBe(built.parts.length - 1);
});

test("they stand where the plan puts them", () => {
  const near = (got: number, want: number, by = 0.02) => expect(Math.abs(got - want)).toBeLessThan(by);
  const wall = box(built, "wall_front").b;
  // The building stands at x 10, half a metre up.
  near(wall[0]!, 10, 0.1);
  near(wall[3]!, 18, 0.1);
  near(wall[1]!, 0.5);
  near(wall[4]!, 3.2);
  const tree = box(built, "tree_1").b;
  near((tree[0]! + tree[3]!) / 2, 6, 0.6);
  near(tree[4]! - 0.5, 6, 0.6);
  const roof = box(built, "roof_1").b;
  expect(roof[4]!).toBeGreaterThan(3.2 + 3 * Math.tan((35 * Math.PI) / 180) - 0.1);
  near((roof[0]! + roof[3]!) / 2, 14);
  const fence = box(built, "fence_1").b;
  near(fence[2]!, 4, 0.1);
  near(fence[1]!, 0.5, 0.1);
});

test("the window and the door sit in holes cut through the wall", () => {
  /** Does a line straight through the wall at (x, y) meet the wall? */
  const solid = (x: number, y: number) => {
    for (let i = 0; i < built.part.length; i++) {
      if (built.parts[built.part[i]!]!.node !== "wall_front") continue;
      const c = [0, 3, 6].map((o) => [built.pos[i * 9 + o]! - x, built.pos[i * 9 + o + 1]! - y] as const);
      const s = c.map((p, j) => p[0] * c[(j + 1) % 3]![1] - p[1] * c[(j + 1) % 3]![0]);
      if (s.every((n) => n > 1e-9) || s.every((n) => n < -1e-9)) return true;
    }
    return false;
  };
  for (const [x, y] of [
    [12.03, 2.01],
    [11.45, 1.35],
    [12.55, 2.65],
    [15.03, 1.51],
    [14.6, 0.55],
    [15.4, 2.55],
  ] as const)
    expect({ x, y, solid: solid(x, y) }).toEqual({ x, y, solid: false });
  for (const [x, y] of [
    [13.51, 2.01],
    [12.03, 1.1],
    [12.03, 2.85],
    [15.03, 2.75],
    [11.3, 2.01],
  ] as const)
    expect({ x, y, solid: solid(x, y) }).toEqual({ x, y, solid: true });
  const glass = box(built, "window_1", "glass");
  expect(glass.count).toBeGreaterThan(0);
  expect(glass.b[0]!).toBeGreaterThan(11.4);
  expect(glass.b[3]!).toBeLessThan(12.6);
});

test("a finish is the name its slot was given, and an unpainted slot says so", () => {
  const finish = (node: string, slot: string) =>
    built.parts.find((p) => p.node === node && p.slot === slot)?.finish;
  expect(finish("wall_front", "a")).toBe("siding");
  expect(finish("wall_front", "edge")).toBe("siding");
  expect(finish("window_1", "glass")).toBe("glass");
  expect(finish("door_1", "panel")).toBe("panel");
  expect(finish("tree_1", "bark")).toBe("trunk");
  expect(finish("tree_1", "foliage")).toBe("leaf");
  expect(finish("wall_side", "a")).toBeNull();
});

test("each triangle faces the way it says", () => {
  for (let i = 0; i < built.part.length; i++) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = built.pos.subarray(i * 9, i * 9 + 9) as unknown as number[];
    const u = [bx! - ax!, by! - ay!, bz! - az!] as const;
    const v = [cx! - ax!, cy! - ay!, cz! - az!] as const;
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as const;
    const dot = n[0] * built.out[i * 3]! + n[1] * built.out[i * 3 + 1]! + n[2] * built.out[i * 3 + 2]!;
    if (dot < -1e-7) throw new Error(`triangle ${i} faces backwards`);
  }
  // Up is up: something on the roof looks at the sky.
  const roof = built.parts.findIndex((p) => p.kind === "roof");
  expect(built.part.some((p, i) => p === roof && built.out[i * 3 + 1]! > 0.5)).toBe(true);
});

test("the same nodes give the same triangles, and the caller's nodes are left alone", () => {
  const before = structuredClone(HOUSE);
  const again = buildPascal(HOUSE);
  expect(again).toEqual(built);
  expect(HOUSE).toEqual(before);
});

test("a far plant is lighter than a near one", () => {
  const far = buildPascal(HOUSE, { plants: "far" });
  expect(box(far, "tree_1").count).toBeLessThan(box(built, "tree_1").count / 2);
  expect(box(far, "tree_1").count).toBeGreaterThan(0);
  expect(box(far, "wall_front").count).toBe(box(built, "wall_front").count);
});

test("every other drawn kind builds too", () => {
  const seg = { parentId: "rseg_1", position: [1, 0, 1.5] as [number, number, number] };
  const more: PascalNode[] = [
    {
      type: "slab",
      id: "slab_1",
      parentId: "level_1",
      polygon: [
        [0, 0],
        [8, 0],
        [8, -6],
        [0, -6],
      ],
    },
    {
      type: "ceiling",
      id: "ceiling_1",
      parentId: "level_1",
      polygon: [
        [0, 0],
        [8, 0],
        [8, -6],
        [0, -6],
      ],
    },
    { type: "column", id: "column_1", parentId: "level_1", position: [2, 0, 2] },
    { type: "beam", id: "beam_1", parentId: "level_1", start: [0, 2], end: [4, 2] },
    { type: "stair", id: "stair_1", parentId: "level_1", position: [3, 0, 3] },
    { type: "stair-segment", id: "sseg_1", parentId: "stair_1" },
    {
      type: "hedge",
      id: "hedge_1",
      parentId: "level_1",
      path: [
        [0, 6],
        [3, 6],
      ],
      height: 1,
      width: 0.6,
    },
    {
      type: "rock",
      id: "rock_1",
      parentId: "level_1",
      polygon: [
        [-3, 6],
        [-2, 6],
        [-2, 7],
        [-3, 7],
      ],
    },
    { type: "block", id: "block_1", parentId: "level_1", position: [-2, 0, -2] },
    { type: "fence-gate", id: "fence-gate_1", parentId: "fence_1" },
    { type: "fence-opening", id: "fence-opening_1", parentId: "fence_1", center: 4 },
    { type: "chimney", id: "chimney_1", ...seg },
    { type: "cupola", id: "cupola_1", ...seg },
    { type: "skylight", id: "skylight_1", ...seg },
    { type: "solar-panel", id: "solarpanel_1", ...seg },
    { type: "dormer", id: "dormer_1", parentId: "rseg_1", position: [-1, 1.2, 1.8] },
    { type: "gutter", id: "gutter_1", ...seg, outlets: [{ id: "o1", offset: 0.5 }] },
    {
      type: "downspout",
      id: "downspout_1",
      parentId: "rseg_1",
      links: [{ port: "top", mode: "linked", target: "gutter_1", targetPort: "outlet:o1" }],
    },
  ];
  const all = buildPascal([...HOUSE, ...more]);
  // A stair draws its own segments, once.
  expect(more.filter((n) => box(all, n.id).count === 0).map((n) => n.id)).toEqual(["sseg_1"]);
  expect(all.parts.filter((p) => p.node === "stair_1").map((p) => p.slot)).toContain("sseg_1:body");
  // A roof at 35 degrees, its eave at 3.2 and its ridge 3 metres in: what sits on it sits on the slope.
  const slope = 3.2 + (3 - 1.5) * Math.tan((35 * Math.PI) / 180);
  for (const id of ["skylight_1", "solarpanel_1"]) {
    const { b } = box(all, id);
    expect(Math.abs((b[1]! + b[4]!) / 2 - slope)).toBeLessThan(0.8);
  }
  const [gutter, spout] = [box(all, "gutter_1").b, box(all, "downspout_1").b];
  expect(Math.abs(spout[4]! - gutter[1]!)).toBeLessThan(0.3);
  expect(spout[0]!).toBeGreaterThan(gutter[0]!);
  expect(spout[3]!).toBeLessThan(gutter[3]!);
  // The editor's click target over a gate is not a surface.
  expect(all.parts.filter((p) => p.slot.includes("pick"))).toEqual([]);
  // A kind added to the entry point has to be added here.
  const covered = new Set([...HOUSE, ...more].map((n) => n.type));
  expect(DRAWN_KINDS.filter((k) => !covered.has(k))).toEqual([]);
});

test("a node it cannot draw is refused by name, never dropped", () => {
  const refuse = (extra: Record<string, unknown>) => () =>
    buildPascal([...HOUSE, extra as unknown as PascalNode]);
  expect(refuse({ type: "cabinet", id: "cabinet_1" })).toThrow('no part code for kind "cabinet"');
  expect(refuse({ type: "wall", id: "wall_x", parentId: "level_1" })).toThrow("wall_x: start");
  expect(refuse({ type: "wall", id: "wall_x", start: [0, 0], end: [1, 0], hieght: 2 })).toThrow(
    "no field hieght",
  );
  expect(refuse({ type: "wall", id: "wall_x", parentId: "level_9", start: [0, 0], end: [1, 0] })).toThrow(
    "no node level_9",
  );
  expect(refuse({ type: "level", id: "level_1" })).toThrow("two nodes share this id");
});

test("a roof painted as the docs say has no unpainted surface", () => {
  const preset = {
    topMaterialPreset: "scene:shingle",
    edgeMaterialPreset: "scene:trim",
    wallMaterialPreset: "scene:siding",
  };
  const roofOf = (extra: object, wallPaint?: Record<string, string>) => {
    const corners = [[-4, 3], [4, 3], [4, -3], [-4, -3]] as const; // biome-ignore format: a square
    const nodes = [
      { type: "level", id: "level_1", height: 2.7 },
      ...corners.map((start, i) => ({
        type: "wall",
        id: `wall_${i}`,
        parentId: "level_1",
        start: [...start],
        end: [...corners[(i + 1) % 4]!],
        height: 2.7,
        slots: wallPaint,
      })),
      { type: "level", id: "level_2", level: 1 },
      { type: "roof", id: "roof_1", parentId: "level_2", ...preset, ...extra },
      { type: "roof-segment", id: "rseg_1", parentId: "roof_1", roofType: "gable", width: 8, depth: 6 },
    ];
    const got = buildPascal(nodes as unknown as PascalNode[]).parts.filter((p) => p.kind === "roof");
    return Object.fromEntries(got.map((p) => [p.slot, p.finish]));
  };
  expect(roofOf({ heelMaterialPreset: "scene:brick" })).toMatchObject({ top: "shingle", heel: "brick" });
  expect(Object.values(roofOf({ heelMaterialPreset: "scene:brick" }))).not.toContain(null);
  expect(roofOf({}, { a: "scene:stucco", b: "scene:stucco" }).heel).toBe("stucco");
  expect(roofOf({}).heel).toBeNull();
});

test("a roof segment with its own finish is drawn under its own id, not twice", () => {
  const own = HOUSE.map((n) =>
    n.id === "rseg_1" ? { ...n, fasciaMaterialPreset: "scene:trim" } : n,
  ) as PascalNode[];
  const t = buildPascal(own);
  expect(box(t, "roof_1").count).toBe(0);
  expect(box(t, "rseg_1", "fascia").count).toBeGreaterThan(0);
  expect(t.parts.find((p) => p.node === "rseg_1" && p.slot === "fascia")?.finish).toBe("trim");
});

test("a window with shutters builds, and a hidden roof segment is not drawn", () => {
  const shutters = HOUSE.map((n) =>
    n.id === "window_1" ? { ...n, shutters: "louvered" } : n,
  ) as PascalNode[];
  expect(box(buildPascal(shutters), "window_1", "shutters").count).toBeGreaterThan(0);
  // Hidden means gone: no hole is left where it was.
  const noPane = HOUSE.map((n) => (n.id === "window_1" ? { ...n, visible: false } : n)) as PascalNode[];
  const without = HOUSE.filter((n) => n.id !== "window_1");
  expect(box(buildPascal(noPane), "wall_front").count).toBe(box(buildPascal(without), "wall_front").count);
  // A hidden storey still holds up the one above it.
  const noGround = HOUSE.map((n) => (n.id === "level_1" ? { ...n, visible: false } : n)) as PascalNode[];
  expect(box(buildPascal(noGround), "wall_front").count).toBe(0);
  expect(box(buildPascal(noGround), "roof_1").b).toEqual(box(built, "roof_1").b);
  const bare = HOUSE.map((n) => (n.id === "rseg_1" ? { ...n, visible: false } : n)) as PascalNode[];
  expect(box(buildPascal(bare), "roof_1").count).toBe(0);
});

test("a part that would come out wrong is refused, not drawn wrong", () => {
  const add = (extra: Record<string, unknown>) => () =>
    buildPascal([...HOUSE, extra as unknown as PascalNode]);
  const pane = { type: "window", id: "window_x", position: [2, 1.5, 0] };
  expect(add(pane)).toThrow("window_x: a window needs a parentId that is a wall");
  expect(add({ ...pane, wallId: "wall_front" })).toThrow("needs a parentId");
  expect(add({ ...pane, parentId: "level_1" })).toThrow("needs a parentId");
  expect(add({ ...pane, parentId: "wall_front", wallId: "wall_side" })).toThrow("is not its parentId");
  expect(add({ ...pane, parentId: "wall_front", position: [20, 1.5, 0] })).toThrow(
    "past the end of wall_front",
  );
  expect(add({ type: "fence-gate", id: "fence-gate_x", parentId: "level_1" })).toThrow("is a fence");
  const wall = { type: "wall", id: "wall_x", parentId: "level_1", start: [0, 9], end: [4, 9] };
  expect(add({ ...wall, end: [0, 9] })).toThrow("wall_x: this wall has nothing to draw");
  expect(add({ ...wall, height: 0 })).toThrow("wall_x: this wall has nothing to draw");
  expect(add({ type: "roof", id: "roof_x", parentId: "level_2" })).toThrow("roof_x: this roof has nothing");
  expect(add({ ...wall, end: [1e39, 9] })).toThrow("wall_x: ");
  const segment = { type: "roof-segment", id: "rseg_x", parentId: "roof_1", slots: { top: "scene:a" } };
  expect(add(segment)).toThrow("paint its roof");
  const gutter = { type: "gutter", id: "gutter_x", parentId: "rseg_1", outlets: [{ id: "o1", ofset: 9 }] };
  expect(add(gutter)).toThrow("no field outlets.0.ofset");
  const nameless = buildPascal(
    [{ ...wall, slots: { a: "scene:" } } as unknown as PascalNode].map((n) => ({
      ...n,
      parentId: undefined,
    })) as PascalNode[],
  );
  expect(nameless.parts.map((p) => p.finish)).not.toContain("");
});

test("an opening has to be on its wall, give or take a hand's width", () => {
  const on = (wall: object, position: number[], size: object = {}) => {
    const nodes = [
      { type: "level", id: "level_1", height: 2.7 },
      { type: "wall", id: "wall_1", parentId: "level_1", start: [0, 0], end: [6, 0], ...wall },
      { type: "window", id: "window_1", parentId: "wall_1", position, width: 1.5, height: 1.5, ...size },
    ];
    return () => buildPascal(nodes as unknown as PascalNode[]);
  };
  expect(on({}, [2, 9, 0])).toThrow("above or below wall_1");
  expect(on({}, [2, -3, 0])).toThrow("above or below wall_1");
  expect(on({}, [5.9, 1.5, 0])).toThrow("past the end of wall_1");
  expect(on({}, [2, 1.5, 5])).toThrow("5 out from wall_1");
  expect(on({ curveOffset: 1 }, [50, 1.5, 0])).toThrow("past the end of wall_1");
  expect(on({ height: 5 }, [2, 4, 0])).not.toThrow();
  expect(on({ curveOffset: 1 }, [6.0 - 0.75, 1.5, 0])).not.toThrow();
  // On a sunken slab the wall is taller, on a raised one shorter; a gable is only as high as it is there.
  const slab = (elevation: number, position: number[], size: object, wall: object = {}, visible = true) => {
    const polygon = [[-1, -1], [7, -1], [7, 1], [-1, 1]]; // biome-ignore format: a rectangle
    const nodes = [
      { type: "level", id: "level_1", height: 2.7 },
      { type: "slab", id: "slab_1", parentId: "level_1", polygon, elevation, visible },
      { type: "wall", id: "wall_1", parentId: "level_1", start: [0, 0], end: [6, 0], ...wall },
      { type: "window", id: "window_1", parentId: "wall_1", position, width: 1, ...size },
    ];
    return () => buildPascal(nodes as unknown as PascalNode[]);
  };
  expect(slab(-0.6, [3, 1.525, 0], { height: 3.05 })).not.toThrow();
  expect(slab(0.9, [3, 2.3, 0], { height: 1 })).toThrow("above or below wall_1, which is 1.80 high");
  expect(slab(2.7, [3, 1.5, 0], { height: 1 })).toThrow("above or below wall_1");
  expect(on({ height: 3, endHeightOffset: -2.5 }, [5.2, 2.4, 0], { width: 1, height: 1 })).toThrow("above");
  expect(on({ height: 3, endHeightOffset: -2.5 }, [0.8, 1.5, 0], { width: 1, height: 1 })).not.toThrow();
  const gable = { topProfile: [{ t: 0, height: 2.7 }, { t: 0.5, height: 5.5 }, { t: 1, height: 2.7 }], end: [8, 0] }; // biome-ignore format: one line
  expect(on(gable, [4, 4.4, 0], { width: 3, height: 2 })).toThrow("above");
  expect(on(gable, [4, 3.9, 0], { width: 1, height: 1.5 })).not.toThrow();
  // A hidden slab lifts nothing.
  expect(box(slab(1, [3, 1.5, 0], { height: 1 }, {}, false)(), "wall_1").b[1]!).toBeCloseTo(0, 3);
  expect(on({ height: 0 }, [2, 0, 0], { height: 0.2 })).toThrow("wall_1: this wall has nothing to draw");
  // A wall that is all window has nothing left to draw, and the window still comes out.
  const all = on({ end: [2, 0] }, [1, 1.35, 0], { width: 2, height: 2.7 })();
  expect(box(all, "window_1").count).toBeGreaterThan(0);
});

test("an unpainted surface is null even where Pascal has a colour of its own", () => {
  const polygon = [[0, 0], [4, 0], [4, 4], [0, 4]]; // biome-ignore format: a square
  const nodes = [
    { type: "level", id: "level_1" },
    { type: "slab", id: "slab_1", parentId: "level_1", polygon },
    { type: "ceiling", id: "ceiling_1", parentId: "level_1", polygon },
  ];
  const { parts } = buildPascal(nodes as unknown as PascalNode[]);
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.filter((p) => p.finish !== null)).toEqual([]);
});

test("two nodes that disagree about who stands where are refused", () => {
  const change =
    (id: string, to: object, ...more: object[]) =>
    () =>
      buildPascal([...HOUSE.map((n) => (n.id === id ? { ...n, ...to } : n)), ...more] as PascalNode[]);
  expect(change("wall_side", { children: ["window_1"] })).toThrow("wall_side: it lists window_1");
  const stair = { type: "stair", id: "stair_1", parentId: "level_1", stairType: "curved" };
  const flight = { type: "stair-segment", id: "sseg_1", parentId: "stair_1" };
  expect(change("", {}, stair, flight)).toThrow("a curved stair has no segments");
  const other = { type: "roof-segment", id: "rseg_2", parentId: "roof_1", position: [20, 0, 0] };
  const gutter = { type: "gutter", id: "gutter_1", parentId: "rseg_1", outlets: [{ id: "o1", offset: 0 }] };
  const links = [{ port: "top", mode: "linked", target: "gutter_1", targetPort: "outlet:o1" }];
  const spout = { type: "downspout", id: "downspout_1", parentId: "rseg_2", links };
  expect(change("", {}, other, gutter, spout)).toThrow("its gutter gutter_1 is not on rseg_2");
  // A segment with a finish of its own is drawn apart, so its slots count.
  const own = { fasciaMaterialPreset: "scene:trim", slots: { top: "scene:tile" } };
  const t = change("rseg_1", own)();
  expect(t.parts.find((p) => p.node === "rseg_1" && p.slot === "top")?.finish).toBe("tile");
  expect(change("rseg_1", { ...own, topMaterialPreset: "scene:slate" })).toThrow("slot top does nothing");
  expect(change("rseg_1", { ...own, slots: { tpo: "scene:tile" } })).toThrow("slot tpo does nothing");
  expect(change("", {}, stair, { ...flight, visible: false })).not.toThrow();
  expect(change("rseg_1", { slots: { "glazing-glass": "scene:glass" } })).toThrow("does nothing here");
});

test("the copy holds no React, no editor store, no pictures and no models", () => {
  const files = readdirSync(PINNED, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  expect(files.length).toBeGreaterThan(100);
  for (const f of files) {
    expect(f.name).toMatch(/\.(tsx?|md)$|^LICENSE$|^PINNED\.json$/);
    if (!/\.tsx?$/.test(f.name)) continue;
    const from = [...readFileSync(join(f.parentPath, f.name), "utf8").matchAll(/ from '([^.'][^']*)'/g)];
    for (const [, name] of from)
      expect(name).toMatch(/^(zod|dedent|three|three-bvh-csg|three-mesh-bvh|three\/.*)$/);
  }
  const { commit } = JSON.parse(readFileSync(join(PINNED, "PINNED.json"), "utf8"));
  expect(commit).toMatch(/^[0-9a-f]{40}$/);
  expect(readFileSync(join(PINNED, "LICENSE"), "utf8")).toContain("MIT License");
  expect(DRAWN_KINDS).toContain("wall");
});
