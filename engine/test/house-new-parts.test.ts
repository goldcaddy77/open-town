// Chimney inside the roof, solar panels, deck stairs, the see-through chain link fence and the entry rule, on
// invented houses: 12 by 8 m, front on the north, a gable roof with its ridge east to west, eave 5 m, top 8 m.
import { expect, test } from "bun:test";
import { type ChunkFeature, type House, projector } from "@opentown/contracts";
import * as THREE from "three";
import { buildHouse } from "../src/house/build";
import { describesEntry } from "../src/house/described";
import type { V2 } from "../src/house/frame";
import { barrier } from "../src/recipes/barrier";
import type { RecipeContext } from "../src/recipes/types";

const RING: V2[] = [
  [0, 0],
  [12, 0],
  [12, 8],
  [0, 8],
];
const p = ["seen", "high", null, "own"] as const;
const frames = { a: { u0_m: 0, width_m: 12, first_floor_m: 0.5 } };
const house = (parts: unknown[]): House =>
  ({
    v: 1,
    homes: [{ home: "a", plan: null, mirror: false, fit: null, exposed: ["front", "right", "back", "left"] }],
    parts: parts.map((part) => ({ part, p, home: "a" })),
    issues: [],
  }) as unknown as House;
const build = (parts: unknown[], form: "gable" | "flat" = "gable") =>
  buildHouse({
    ring: RING,
    bearing_deg: 0,
    frames,
    wall_height_m: 5,
    top_m: form === "flat" ? 5 : 8,
    roof: { form, ridge_bearing_deg: 90 },
    house: house(parts),
  })!;
/** Vertices as (east, up, north). */
const verts = (b: { mesh: { pos: number[] } }) => {
  const out: [number, number, number][] = [];
  for (let i = 0; i < b.mesh.pos.length; i += 3)
    out.push([b.mesh.pos[i]!, b.mesh.pos[i + 1]!, -b.mesh.pos[i + 2]!]);
  return out;
};
const tris = (b: { mesh: { pos: number[] } }) => b.mesh.pos.length / 9;
const range = (vs: number[]) => [Math.min(...vs), Math.max(...vs)] as const;

const chimney = (o: Record<string, unknown> = {}) => ({
  kind: "chimney",
  id: "front.c",
  side: "front",
  u: 5,
  v: 0,
  w: 0.6,
  h: 1.2,
  ...o,
});
const solar = (o: Record<string, unknown> = {}) => ({
  kind: "solar",
  id: "front.s",
  side: "front",
  u: 3,
  w: 4,
  in_m: 0.5,
  depth_m: 2,
  ...o,
});
const deck = (o: Record<string, unknown> = {}) => ({
  kind: "deck",
  id: "back.k",
  side: "back",
  u: 4,
  v: 0,
  w: 3,
  h: 1,
  depth_m: 2,
  ...o,
});

test("a chimney with in_m stands inside the roof: under it at its own place, nothing on the wall", () => {
  const out = build([chimney({ in_m: 2 })]);
  expect(out.issues).toEqual([]);
  const vs = verts(out);
  // Centred 2 m behind the front wall (north 8), 0.6 m square.
  const [n0, n1] = range(vs.map((v) => v[2]));
  expect(n0).toBeCloseTo(5.7, 6);
  expect(n1).toBeCloseTo(6.3, 6);
  // The foot is 0.1 m under the roof at its lowest corner (1.7 m in: 5 + 0.75 * 1.7), above the eave: no wall, no rooms.
  const [y0, y1] = range(vs.map((v) => v[1]));
  expect(y0).toBeCloseTo(5 + 0.75 * 1.7 - 0.1, 6);
  expect(y1).toBeCloseTo(8 + 1.2, 6);
  // Four faces and a cap.
  expect(tris(out)).toBe(10);
  // Without in_m it stands on the wall from the ground, as before.
  const onWall = verts(build([chimney()]));
  expect(Math.min(...onWall.map((v) => v[1]))).toBe(0);
  expect(Math.max(...onWall.map((v) => v[2]))).toBeCloseTo(8.3, 6);
});

test("a solar panel is one sheet 6 cm over the roof along its slope, and is dropped where there is none", () => {
  const out = build([solar()]);
  expect(out.issues).toEqual([]);
  expect(tris(out)).toBe(2);
  const vs = verts(out);
  const [lo, hi] = range(vs.map((v) => v[1]));
  expect(lo).toBeCloseTo(5 + 0.75 * 0.5 + 0.06, 6);
  expect(hi).toBeCloseTo(5 + 0.75 * 2.5 + 0.06, 6);
  expect(range(vs.map((v) => v[0]))).toEqual([5, 9]);
  const issue = (parts: unknown[], form?: "gable" | "flat") => {
    const b = build(parts, form);
    return { tris: tris(b), codes: b.issues.map((i) => i.code) };
  };
  expect(issue([solar()], "flat")).toEqual({ tris: 0, codes: ["solar_no_slope"] });
  // The ridge (4 m in) lies under this one, so the roof bends beneath it.
  expect(issue([solar({ in_m: 3, depth_m: 2 })])).toEqual({ tris: 0, codes: ["solar_no_slope"] });
  // Wholly past the ridge the roof falls away from the wall: not the slope under that wall.
  expect(issue([solar({ in_m: 4.5, depth_m: 1 })]).codes).toEqual(["solar_no_slope"]);
});

test("a deck's stair runs from its floor to the ground on the edge named, and without it nothing changes", () => {
  const plain = build([deck()]);
  // First floor 0.5 m: three risers of 0.167 m, so two treads of 12 triangles.
  const [x0, x1] = range(verts(plain).map((v) => v[0]));
  expect([x0, x1]).toEqual([4, 7]);
  // Back wall: seen from the south side facing north, u grows east, and "right" is east.
  const right = build([deck({ steps: "right" })]);
  expect(tris(right) - tris(plain)).toBe(24);
  expect(range(verts(right).map((v) => v[0]))[1]).toBeCloseTo(7 + 2 * 0.28, 6);
  expect(range(verts(right).map((v) => v[0]))[0]).toBe(4);
  const left = build([deck({ steps: "left" })]);
  expect(range(verts(left).map((v) => v[0]))[0]).toBeCloseTo(4 - 2 * 0.28, 6);
  const front = build([deck({ steps: "front" })]);
  expect(range(verts(front).map((v) => v[2]))[0]).toBeCloseTo(-2 - 2 * 0.28, 6);
  // The lowest tread's top is one riser over the ground.
  expect(range(verts(front).map((v) => v[1]))[0]).toBe(0);
  // A deck under 0.1 m high has no stair to draw.
  const low = deck({ v: -0.45, steps: "front" });
  expect(tris(build([low]))).toBe(tris(build([deck({ v: -0.45 })])));
});

test("the railing leaves a gap where the stair is, and only there", () => {
  const rail = (steps?: string) =>
    verts(build([deck({ railing: true, ...(steps ? { steps } : {}) })])).filter(
      // High enough to be rail and balusters, not the floor or a tread; on the outer rail (2 m out, minus half a post).
      (v) => v[1] > 0.5 + 0.2 && Math.abs(v[2] + 1.93) < 0.05,
    );
  const inGap = (vs: [number, number, number][]) => vs.filter((v) => v[0] > 5.1 && v[0] < 5.9);
  expect(inGap(rail()).length).toBeGreaterThan(0);
  expect(inGap(rail("front"))).toEqual([]);
  // The rail is still there either side of the gap.
  expect(rail("front").some((v) => v[0] < 5)).toBe(true);
  expect(rail("front").some((v) => v[0] > 6)).toBe(true);
});

test("a deck with stairs and a door, two dormers, a chimney inside the roof and solar panels add under 400 triangles", () => {
  const dormer = (id: string, u: number) => ({
    kind: "dormer",
    id,
    side: "front",
    u,
    v: 4,
    w: 1.2,
    h: 1.2,
    form: "gable",
  });
  const door = {
    kind: "door",
    id: "back.d",
    side: "back",
    u: 5,
    v: 0,
    w: 1,
    h: 2.1,
    type: "panel",
    glass: true,
  };
  const parts = [
    deck({ steps: "front" }),
    door,
    dormer("front.d1", 2),
    dormer("front.d2", 8),
    chimney({ in_m: 2, u: 9 }),
    solar({ id: "front.s1", u: 1, w: 3 }),
    solar({ id: "front.s2", u: 5, w: 3 }),
  ];
  const withAll = build(parts);
  expect(withAll.issues).toEqual([]);
  const added = tris(withAll) - tris(build([]));
  expect(added).toBeGreaterThan(0);
  expect(added).toBeLessThan(400);
});

test("only a front deck is an entry: a back or side deck leaves the guessed front steps", () => {
  const wrap = (part: Record<string, unknown>) => house([part]);
  expect(describesEntry(wrap(deck({ side: "front" })))).toBe(true);
  for (const side of ["back", "left", "right"]) expect(describesEntry(wrap(deck({ side })))).toBe(false);
  expect(
    describesEntry(wrap({ kind: "steps", id: "s", side: "back", u: 1, v: 0, w: 1, h: 1, rise_m: 0.5 })),
  ).toBe(true);
  expect(
    describesEntry(wrap({ kind: "porch", id: "p", side: "front", u: 1, v: 0, w: 2, h: 2.5, depth_m: 2 })),
  ).toBe(true);
  expect(describesEntry(null)).toBe(false);
});

const P = projector({ lon: 174.78, lat: -41.29, h_m: 0 });
const at = (e: number, n: number) => P.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const ctx = {
  frame: P,
  settings: {},
  materials: {},
  hash: () => 0,
  lowPower: false,
  groundHeight: () => 0,
} as RecipeContext;
const fence = (kind: string): THREE.Mesh => {
  const f = {
    type: "Feature",
    geometry: { type: "LineString", coordinates: [at(0, 0), at(10, 0), at(10, 6), at(4, 9)] },
    properties: { _id: "fence-1", "barrier.kind": kind },
  } as unknown as ChunkFeature;
  const o = barrier.build([f], {} as never, ctx).object;
  return o.children.find(
    (c): c is THREE.Mesh => c instanceof THREE.Mesh && !(c instanceof THREE.InstancedMesh),
  )!;
};

test("a chain link fence is a top rail and a bottom wire, no panel, in no more triangles than the panel was", () => {
  const mesh = fence("chain_link");
  const pos = mesh.geometry.getAttribute("position");
  // Three runs, one panel box of 12 triangles each before; now two ribbons of 6.
  expect(pos.count / 3).toBeLessThanOrEqual(3 * 12);
  const ys = Array.from({ length: pos.count }, (_, i) => pos.getY(i));
  // Everything is within 5 cm under the top (1.2 m) or within 10 cm of the ground: nothing between.
  expect(ys.filter((y) => y > 0.11 && y < 1.14)).toEqual([]);
  expect(Math.max(...ys)).toBeCloseTo(1.2, 6);
  expect(ys.some((y) => y < 0.11)).toBe(true);
});
