// The door, step and walk meshes: batched per layer, one owner per triangle, no overlapping steps.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import { entranceMeshes } from "../src/recipes/entrances";

const P = projector({ lon: 174.78, lat: -41.29, h_m: 0 });
const at = (e: number, n: number) => P.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const house = (e: number, n: number, doors = 1): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "Point", coordinates: at(e, n) },
    properties: {
      "door.positions": Array.from({ length: doors }, (_, i) => ({
        position: at(e + i * 3, n),
        bearing_deg: 180,
        steps: 4,
        rise_m: 0.6,
      })),
      "front_walk.paths": [
        { path: [at(e, n), at(e, n - 2), at(e + 1, n - 5)], width_m: 1, color: "#c9c9c4" },
      ],
      "door.style": { color: "#7a5a3c", width_m: 1, height_m: 2.1 },
    },
  }) as unknown as ChunkFeature;

test("every house of a layer shares two meshes, with one owner for each triangle", () => {
  const feats = Array.from({ length: 20 }, (_, i) => ({ f: house(i * 20, 0, i % 2 ? 2 : 1), owner: i }));
  const meshes = entranceMeshes(feats, P, false);
  expect(meshes).toHaveLength(2);
  for (const { mesh, owners } of meshes) {
    expect(owners.length).toBe(mesh.geometry.getAttribute("position").count / 3);
    expect(new Set(owners).size).toBe(20);
  }
});

test("steps are separate slices of the stair, and cast no shadow on a low-power device", () => {
  const [, solids] = entranceMeshes([{ f: house(0, 0), owner: 0 }], P, false);
  expect(solids!.mesh.castShadow).toBe(true);
  expect(entranceMeshes([{ f: house(0, 0), owner: 0 }], P, true)[1]!.mesh.castShadow).toBe(false);
  // Four steps and a door, five faces of two triangles each; no step spans from the wall to its own tread.
  expect(solids!.owners.length).toBe((4 + 1) * 5 * 2);
});

test("a walk is a flat strip that faces up", () => {
  const [walks] = entranceMeshes([{ f: house(0, 0), owner: 0 }], P, false);
  const g = walks!.mesh.geometry;
  const n = g.getAttribute("normal");
  for (let i = 0; i < n.count; i++) expect(n.getY(i)).toBeGreaterThan(0.99);
});

// No door covers part of a window: the ground-floor bay a door stands in is drawn without windows.
import { BLANK, buildShells, WALL } from "../oc/building-geometry.mjs";

function groundWindowsAt(
  width: number,
  doors: number[],
): { window: number[]; door: number[]; south: number; blank: number } {
  // A box `width` feet along the east-west wall, 20 ft deep, 24 ft tall; its south wall faces the street.
  const d = 20;
  const h = 24;
  const v: number[] = [];
  for (const [x, y] of [
    [0, 0],
    [width, 0],
    [width, d],
    [0, d],
  ])
    v.push(x!, y!, 0);
  for (const [x, y] of [
    [0, 0],
    [width, 0],
    [width, d],
    [0, d],
  ])
    v.push(x!, y!, h);
  const quads = [
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
  ];
  const index = quads.flatMap(([a, b, c, e]) => [a!, b!, c!, a!, c!, e!]);
  const half = 1.6;
  const out = buildShells([
    {
      row: 0,
      model: { vertices: v, index, floor: 0 },
      building: true,
      stories: 2,
      modern: false,
      doors: doors.map((x) => ({ x, y: 0, half })),
    },
  ]);
  const win: number[] = [];
  const stride = 18;
  out.surfaces.forEach((s: number, t: number) => {
    if (s !== WALL) return;
    // A windowed triangle on the south wall (y = 0) whose lowest point is the ground floor.
    const xs = [0, 1, 2].map((j) => out.vertices[t * stride + j * 6]!);
    const ys = [0, 1, 2].map((j) => -out.vertices[t * stride + j * 6 + 2]!);
    const zs = [0, 1, 2].map((j) => out.vertices[t * stride + j * 6 + 1]!);
    if (ys.some((y) => Math.abs(y) > 0.01) || Math.min(...zs) > 1) return;
    win.push(Math.min(...xs), Math.max(...xs));
  });
  let south = 0;
  let blank = 0;
  out.surfaces.forEach((s: number, t: number) => {
    if (s !== WALL && s !== BLANK) return;
    const p = [0, 1, 2].map((j) => [
      out.vertices[t * stride + j * 6]!,
      -out.vertices[t * stride + j * 6 + 2]!,
      out.vertices[t * stride + j * 6 + 1]!,
    ]);
    if (p.some((q) => Math.abs(q[1]!) > 0.01)) return;
    const a =
      Math.abs(
        (p[1]![0]! - p[0]![0]!) * (p[2]![2]! - p[0]![2]!) - (p[2]![0]! - p[0]![0]!) * (p[1]![2]! - p[0]![2]!),
      ) / 2;
    south += a;
    if (s === BLANK) blank += a;
  });
  return { window: win, door: doors, south, blank };
}

for (const [name, width, doors] of [
  ["one door", 40, [20]],
  ["two doors", 20, [5, 15]],
  ["two doors with overlapping bays", 24, [6, 18]],
  ["two doors with touching bays", 30, [7.5, 22.5]],
] as const) {
  test(`${name} on a front: no ground-floor window is drawn where a door stands`, () => {
    const { window: spans } = groundWindowsAt(width, [...doors]);
    for (let i = 0; i < spans.length; i += 2)
      for (const x of doors) expect(spans[i]! < x + 1.6 && spans[i + 1]! > x - 1.6).toBe(false);
  });
}

for (const [width, doors] of [
  [40, [20]],
  [20, [5, 15]],
  [24, [6, 18]],
  [30, [7.5, 22.5]],
] as const) {
  test(`doors at ${doors.join(" and ")} on ${width} ft leave the whole front wall and its upper storey`, () => {
    const r = groundWindowsAt(width, [...doors]);
    expect(r.south).toBeCloseTo(width * 24, 3);
    // Only the ground-floor tile columns of each door are blanked.
    expect(r.blank).toBeLessThanOrEqual(doors.length * 2 * 8.3 * 13);
  });
}

test("a described house draws no door of its own, and still has its steps and walk", () => {
  const plain = house(0, 0);
  const described = {
    ...plain,
    properties: {
      ...plain.properties,
      "frame.front_bearing_deg": 180,
      house: { v: 1, homes: [{ home: "a", plan: null, mirror: false, fit: null }], parts: [], issues: [] },
    },
  } as unknown as ChunkFeature;
  const [walks, solids] = entranceMeshes([{ f: described, owner: 0 }], P, false);
  expect(walks).toBeDefined();
  // Four steps of five faces, and no door box.
  expect(solids!.owners.length).toBe(4 * 5 * 2);
});

test("a described house with its own steps gets no guessed ones drawn over them", () => {
  const plain = house(0, 0);
  const part = { kind: "steps", id: "front.s", side: "front", u: 1, v: 0, w: 1, h: 1, rise_m: 0.8 };
  const described = {
    ...plain,
    properties: {
      ...plain.properties,
      "frame.front_bearing_deg": 180,
      house: {
        v: 1,
        homes: [{ home: "a", plan: null, mirror: false, fit: null }],
        parts: [{ part, p: ["seen", "high", null, "own"] }],
        issues: [],
      },
    },
  } as unknown as ChunkFeature;
  const [, solids] = entranceMeshes([{ f: described, owner: 0 }], P, false);
  expect(solids).toBeUndefined();
});
