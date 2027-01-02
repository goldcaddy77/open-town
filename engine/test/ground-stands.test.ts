// On the invented hill every building, tree, pole, fence end and walk stands on the ground: none is more than
// 5 cm off it, and a house on a slope has no gap at its lowest corner.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ChunkFeature, nodesOf } from "@opentown/contracts";
import * as THREE from "three";
import { cutGround, readPackGrids } from "../../core/src/publish/ground";
import { hillFrame, writeHillPack } from "../../tests/support/hill";
import { FOOT_M } from "../src/adapters/frame";
import { heightfield } from "../src/heightfield";
import { barrier } from "../src/recipes/barrier";
import { building } from "../src/recipes/building";
import { entranceMeshes } from "../src/recipes/entrances";
import { footing } from "../src/recipes/footing";
import { pole } from "../src/recipes/prop";
import { ribbon } from "../src/recipes/ribbon";
import { tree } from "../src/recipes/tree";
import type { RecipeContext } from "../src/recipes/types";

const SIZE = 120;
const P = hillFrame();
const FIXTURE = join(import.meta.dir, "../../tests/fixtures/packs/zz-testville/data");
let dir: string;
let ground: (e: number, n: number) => number;
let ctx: RecipeContext;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "opentown-stand-"));
  writeHillPack(dir);
  const ids = [-2, -1, 0].flatMap((i) => [-1, 0, 1].map((j) => `${i}_${j}`));
  const out = cutGround({ chunkSize: SIZE, ids, P, originH: 0, grids: readPackGrids(dir) })!;
  ground = heightfield(
    [...out.chunks.values()].map((c) => nodesOf(c)),
    SIZE,
  );
  ctx = {
    frame: P,
    settings: { "estimate.foundation_m": 0.6 },
    materials: {},
    hash: (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7),
    lowPower: false,
    groundHeight: ground,
    baseHeight: ground,
  };
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const local = (lon: number, lat: number): [number, number] => {
  const l = P.toLocal(lon, lat, 0);
  return [l[0], l[1]];
};
const at = (e: number, n: number) => P.toLonLat(e, n, 0).slice(0, 2) as [number, number];

/** The invented town's buildings, each facing the street it stands beside. */
function buildings(): { f: ChunkFeature; ring: [number, number][]; bearing: number }[] {
  const data = JSON.parse(readFileSync(join(FIXTURE, "structures.geojson"), "utf8")) as {
    features: { geometry: { coordinates: number[][][] }; properties: Record<string, number | string> }[];
  };
  return data.features.map((s, i) => {
    const ring = s.geometry.coordinates[0]!.map(([lon, lat]) => local(lon!, lat!));
    const north = ring.reduce((a, p) => a + p[1], 0) / ring.length;
    const bearing = north > 0 ? 180 : 0;
    const f = {
      type: "Feature",
      geometry: s.geometry,
      properties: {
        _id: `b${i}`,
        _kind: "building",
        _p: {},
        "height.base_elevation_m": s.properties.ground_m,
        "height.eave_elevation_m": s.properties.eaves_m,
        "height.top_elevation_m": s.properties.peak_m,
        "roof.form": "flat",
        "frame.front_bearing_deg": bearing,
      },
    } as unknown as ChunkFeature;
    return { f, ring, bearing };
  });
}

/** Runs `fn` with the canvas the facade patterns draw on stubbed out, as there is none here. */
function headless<T>(fn: () => T): T {
  const canvas = globalThis.document;
  const blank = new Proxy(
    {},
    {
      get: (_t, k) =>
        typeof k === "string" && k.endsWith("Gradient")
          ? () => ({ addColorStop() {} })
          : k === "createImageData" || k === "getImageData"
            ? (...a: number[]) => ({
                data: new Uint8ClampedArray((a.length > 2 ? a[2]! * a[3]! : a[0]! * a[1]!) * 4),
              })
            : () => {},
      set: () => true,
    },
  );
  globalThis.document = { createElement: () => ({ getContext: () => blank }) } as unknown as Document;
  try {
    return fn();
  } finally {
    globalThis.document = canvas;
  }
}

test("a tap on each exposed foundation opens its own building when several are built together", () => {
  const all = buildings();
  const sloped = all.filter(({ ring, bearing }) => {
    const fp = footing(ring, bearing, ground);
    return fp.y - Math.min(...ring.map((p) => ground(p[0], p[1]))) > 0.05;
  });
  expect(sloped.length).toBeGreaterThan(1);
  const built = headless(() =>
    building.build(
      sloped.map((b) => b.f),
      { recipe: "building" },
      ctx as never,
    ),
  );
  const made = [...built.pickables];
  while (built.deferred?.remaining()) made.push(...built.deferred.step(0, [0, 0]));
  const skirt = built.object.getObjectByName("foundation") as THREE.Mesh;
  const pick = made.find((q) => q.mesh === skirt)!;
  const owners = new Set<number>();
  const count =
    (skirt.geometry.index ? skirt.geometry.index.count : skirt.geometry.getAttribute("position").count) / 3;
  for (let face = 0; face < count; face++) owners.add(pick.owner(face));
  expect([...owners].sort((a, b) => a - b)).toEqual(sloped.map((_, i) => i));
});

test("every building's floor is at the ground under its front door, and a skirt reaches the ground at every corner", () => {
  let sloped = 0;
  for (const { f, ring, bearing } of buildings()) {
    const fp = footing(ring, bearing, ground);
    const built = headless(() => building.build([f], { recipe: "building" }, ctx as never));
    const made = [...built.pickables];
    while (built.deferred?.remaining()) made.push(...built.deferred.step(Infinity, [0, 0]));
    const shell = built.object.getObjectByName("building-chunk") as THREE.Mesh | undefined;
    expect(shell).toBeDefined();
    shell!.geometry.computeBoundingBox();
    // The shell is in engine units, drawn in a group scaled to metres.
    expect(Math.abs(shell!.geometry.boundingBox!.min.y * FOOT_M - fp.y)).toBeLessThan(0.05);
    const skirt = built.object.getObjectByName("foundation") as THREE.Mesh | undefined;
    const lowest = Math.min(...ring.map((p) => ground(p[0], p[1])));
    if (fp.y - lowest > 0.05) {
      sloped++;
      // A house on a slope: the foundation runs down to the ground at its lowest corner.
      expect(skirt).toBeDefined();
      // Tapping the exposed foundation opens its building.
      const pick = made.find((q) => q.mesh === skirt);
      expect(pick).toBeDefined();
      expect(pick!.owner(0)).toBe(0);
      const pos = skirt!.geometry.getAttribute("position") as THREE.BufferAttribute;
      for (const p of ring) {
        const g = ground(p[0], p[1]);
        if (fp.y - g < 0.05) continue;
        let best = Number.POSITIVE_INFINITY;
        for (let k = 0; k < pos.count; k++)
          if (Math.hypot(pos.getX(k) - p[0], pos.getZ(k) + p[1]) < 1e-3) best = Math.min(best, pos.getY(k));
        expect(Math.abs(best - g)).toBeLessThan(0.05);
      }
    }
  }
  // The invented hill does slope under some of the houses.
  expect(sloped).toBeGreaterThan(0);
});

test("each tree and pole stands on the ground", () => {
  const points = [-150, -90, -30, 40, 100].flatMap((e) => [-30, 25].map((n) => ({ e, n })));
  for (const { e, n } of points) {
    const feature = {
      type: "Feature",
      geometry: { type: "Point", coordinates: at(e, n) },
      properties: { _id: `t${e}_${n}`, "pole.height_m": 9 },
    } as unknown as ChunkFeature;
    for (const recipe of [tree, pole]) {
      const b = recipe.build([feature], { recipe: recipe.name } as never, ctx);
      const box = new THREE.Box3().setFromObject(b.object);
      expect(Math.abs(box.min.y - ground(e, n))).toBeLessThan(0.05);
    }
  }
});

test("a fence's ends meet the ground, and a front walk lies on it", () => {
  for (const [a, b] of [
    [
      [-140, 14],
      [-96, 20],
    ],
    [
      [-60, -12],
      [-20, -30],
    ],
  ] as const) {
    const f = {
      type: "Feature",
      geometry: { type: "LineString", coordinates: [at(a[0], a[1]), at(b[0], b[1])] },
      properties: { _id: "fence", "barrier.kind": "board", "barrier.height_m": 1.8 },
    } as unknown as ChunkFeature;
    const built = barrier.build([f], { recipe: "barrier" } as never, ctx);
    const mesh = built.object.children.find((c): c is THREE.Mesh => (c as THREE.Mesh).isMesh)!;
    const pos = mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    for (const end of [a, b]) {
      let low = Number.POSITIVE_INFINITY;
      for (let k = 0; k < pos.count; k++)
        if (Math.hypot(pos.getX(k) - end[0], pos.getZ(k) + end[1]) < 0.2) low = Math.min(low, pos.getY(k));
      expect(Math.abs(low - ground(end[0], end[1]))).toBeLessThan(0.05);
    }
  }
  // A front walk: every corner within 5 cm of the ground (the paving's own lift is 4 cm).
  const [e, n] = [-70, 8];
  const house = {
    type: "Feature",
    geometry: {
      type: "Polygon",
      coordinates: [[at(e, n), at(e + 9, n), at(e + 9, n + 8), at(e, n + 8), at(e, n)]],
    },
    properties: {
      _id: "w",
      _kind: "building",
      _p: {},
      "height.base_elevation_m": 0,
      "height.eave_elevation_m": 5,
      "height.top_elevation_m": 6,
      "roof.form": "flat",
      "frame.front_bearing_deg": 180,
      "front_walk.paths": [{ path: [at(e + 4, n), at(e + 4, n - 6), at(e + 7, n - 12)], width_m: 1.2 }],
    },
  } as unknown as ChunkFeature;
  const built = headless(() => building.build([house], { recipe: "building" }, ctx as never));
  // The walk's paving is the root's mesh with the polygon offset. Every corner and every triangle's middle lies
  // within 5 cm of the ground (the paving's own lift is 4 cm).
  const walk = built.object
    .getObjectByName("building-root")!
    .children.find(
      (o) => (o as THREE.Mesh).isMesh && ((o as THREE.Mesh).material as THREE.Material).polygonOffset,
    );
  expect(walk).toBeDefined();
  const pos = (walk as THREE.Mesh).geometry.getAttribute("position") as THREE.BufferAttribute;
  // 6 m and 6.7 m legs in pieces of at most 2.5 m: at least 3 and 3 quads of two triangles.
  expect(pos.count / 6).toBeGreaterThanOrEqual(6);
  for (let k = 0; k < pos.count; k++)
    expect(Math.abs(pos.getY(k) - ground(pos.getX(k), -pos.getZ(k)))).toBeLessThan(0.05);
  for (let t = 0; t < pos.count; t += 3) {
    const mid = [0, 1, 2].reduce(
      (acc, q) => [
        acc[0]! + pos.getX(t + q) / 3,
        acc[1]! + pos.getY(t + q) / 3,
        acc[2]! + pos.getZ(t + q) / 3,
      ],
      [0, 0, 0],
    );
    expect(Math.abs(mid[1]! - ground(mid[0]!, -mid[2]!))).toBeLessThan(0.05);
  }
});

test("a walk over a bank that drops near its end follows it, where one flat quad would sink", () => {
  const bank = (e: number, n: number) => (n > -2 ? 0.5 : 0.5 - (-2 - n) * 0.25);
  const walkCtx = { ...ctx, groundHeight: bank, baseHeight: bank };
  const f = {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [[at(0, 5), at(9, 5), at(9, 13), at(0, 13), at(0, 5)]] },
    properties: {
      _id: "w2",
      _kind: "building",
      _p: {},
      "height.base_elevation_m": 0,
      "height.eave_elevation_m": 5,
      "height.top_elevation_m": 6,
      "roof.form": "flat",
      "frame.front_bearing_deg": 180,
      "front_walk.paths": [{ path: [at(4, 4), at(4, -4)], width_m: 1 }],
    },
  } as unknown as ChunkFeature;
  const built = headless(() => building.build([f], { recipe: "building" }, walkCtx as never));
  const walk = built.object
    .getObjectByName("building-root")!
    .children.find(
      (o) => (o as THREE.Mesh).isMesh && ((o as THREE.Mesh).material as THREE.Material).polygonOffset,
    )!;
  const pos = (walk as THREE.Mesh).geometry.getAttribute("position") as THREE.BufferAttribute;
  for (let k = 0; k < pos.count; k++)
    expect(Math.abs(pos.getY(k) - bank(pos.getX(k), -pos.getZ(k)))).toBeLessThan(0.05);
});

test("steps meet the floor the building stands at, and stop where the ground is already as high", () => {
  const door = (steps: number) =>
    ({
      type: "Feature",
      geometry: { type: "Point", coordinates: at(0, 0) },
      properties: {
        _id: "d",
        "door.positions": [{ position: at(0, 0), bearing_deg: 0, steps, rise_m: 0.6 }],
      },
    }) as unknown as ChunkFeature;
  const ys = (m: THREE.Mesh) => {
    const p = m.geometry.getAttribute("position") as THREE.BufferAttribute;
    return Array.from({ length: p.count }, (_, k) => p.getY(k));
  };
  const [stood] = entranceMeshes(
    [{ f: door(3), owner: 0 }],
    P,
    true,
    () => 2,
    () => 5,
  );
  // The top tread is level with the door's threshold, 0.6 above the floor; the bottom reaches the ground.
  expect(Math.max(...ys(stood!.mesh).filter((y) => y < 6))).toBeCloseTo(5.6, 4);
  expect(Math.min(...ys(stood!.mesh))).toBeCloseTo(2, 4);
  // Ground above every tread: only the door itself is left.
  const [high] = entranceMeshes(
    [{ f: door(3), owner: 0 }],
    P,
    true,
    () => 9,
    () => 5,
  );
  expect(high!.mesh.geometry.getAttribute("position").count).toBeLessThan(
    stood!.mesh.geometry.getAttribute("position").count,
  );
});

test("a road follows the slope in steps where it bends, and meets the ground at every corner", () => {
  const f = {
    type: "Feature",
    geometry: { type: "LineString", coordinates: [at(-200, 0), at(0, 0)] },
    properties: { _id: "road", "road.surface_width_m": 7, "road.sidewalk_left_m": 2 },
  } as unknown as ChunkFeature;
  const built = ribbon.build([f], {} as never, ctx);
  const road = built.object.children[0] as THREE.Mesh;
  const pos = road.geometry.getAttribute("position") as THREE.BufferAttribute;
  // 200 m of road cut only where the slope bends by more than 2 cm: a few steps, not one every 3 m (two triangles each).
  expect(pos.count / 6).toBeGreaterThanOrEqual(2);
  expect(pos.count / 6).toBeLessThan(66);
  for (let k = 0; k < pos.count; k++) {
    const off = pos.getY(k) - ground(pos.getX(k), -pos.getZ(k));
    expect(off).toBeGreaterThan(0);
    expect(off).toBeLessThan(0.05);
  }
});

test("on flat land nothing changes: no foundation, a road in one quad a segment, floors at zero", () => {
  const flat = { ...ctx, groundHeight: () => 0, baseHeight: () => 0 };
  const { f, ring, bearing } = buildings()[0]!;
  expect(footing(ring, bearing, () => 0)).toEqual({ y: 0, skirt: [], lowest: 0 });
  const built = headless(() => building.build([f], { recipe: "building" }, flat as never));
  expect(built.object.getObjectByName("foundation")).toBeUndefined();
  const road = {
    type: "Feature",
    geometry: { type: "LineString", coordinates: [at(-200, 0), at(0, 0)] },
    properties: { _id: "road", "road.surface_width_m": 7 },
  } as unknown as ChunkFeature;
  const mesh = ribbon.build([road], {} as never, flat).object.children[0] as THREE.Mesh;
  expect(mesh.geometry.getAttribute("position").count).toBe(6);
});

test("a footing closes an open ring and leaves an opening bare", () => {
  const closed: [number, number][] = [
    [0, 0],
    [10, 0],
    [10, 8],
    [0, 8],
    [0, 0],
  ];
  const slope = (e: number) => -e * 0.1;
  const whole = footing(closed, 0, slope, 0);
  expect(footing(closed.slice(0, -1), 0, slope, 0).skirt).toEqual(whole.skirt);
  const open = footing(closed, 0, slope, 0, (e, n) => n < 1 && e > 4 && e < 6);
  // Triangles over the opening: some with none, none with it (the count alone changes as stretches are cut).
  const inside = (pos: number[]) => {
    let c = 0;
    for (let k = 0; k < pos.length; k += 9) {
      const e = (pos[k]! + pos[k + 3]! + pos[k + 6]!) / 3;
      const n = -(pos[k + 2]! + pos[k + 5]! + pos[k + 8]!) / 3;
      if (n < 1 && e > 4.01 && e < 5.99) c++;
    }
    return c;
  };
  expect(inside(whole.skirt)).toBeGreaterThan(0);
  expect(inside(open.skirt)).toBe(0);
});

test("a foundation stops at the edge of a garage opening, not a node short of it", () => {
  // A 10 m front wall on ground 1 m below the floor; the opening spans x in [-3.4, -0.4] along it.
  const ring: [number, number][] = [
    [-5, 0],
    [5, 0],
    [5, 8],
    [-5, 8],
    [-5, 0],
  ];
  const open = (e: number, n: number) => n < 0.5 && e >= -3.4 - 0.5 && e <= -0.4 + 0.5;
  const fp = footing(ring, undefined, (_e, n) => (n < 4 ? -1 : 0), 0, open);
  for (let k = 0; k < fp.skirt.length; k += 9) {
    const es = [fp.skirt[k]!, fp.skirt[k + 3]!, fp.skirt[k + 6]!];
    const ns = [-fp.skirt[k + 2]!, -fp.skirt[k + 5]!, -fp.skirt[k + 8]!];
    if (ns.every((n) => n < 0.01)) for (const e of es) expect(e < -3.9 + 1e-2 || e > 0.1 - 1e-2).toBe(true);
  }
  expect(fp.skirt.length).toBeGreaterThan(0);
});

test("a flyer is told of every building's roof and every tree's crown, at the height they stand to", () => {
  const all = buildings();
  const built = headless(() =>
    building.build(
      all.map((b) => b.f),
      { recipe: "building" },
      ctx as never,
    ),
  );
  expect(built.obstacles?.map((o) => o.id)).toEqual(all.map((b) => b.f.properties._id as string));
  for (const [i, o] of built.obstacles!.entries()) {
    const p = all[i]!.f.properties;
    const rise = (p["height.top_elevation_m"] as number) - (p["height.base_elevation_m"] as number);
    // The roof stands its own height above the floor it is built at, which is at or near the ground under the door.
    const floorY = Math.min(...all[i]!.ring.map(([e, n]) => ground(e, n)));
    expect(o.kind).toBe("building");
    expect(o.top).toBeGreaterThanOrEqual(floorY + rise - 1e-6);
    expect(o.top).toBeLessThan(floorY + rise + 6);
  }
  const [e, n] = all[0]!.ring[0]!;
  const grown = tree.build(
    [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: at(e + 30, n) },
        properties: { _id: "t0", "tree.height_m": 12, "tree.crown_spread_m": 6, "tree.habit": "oval" },
      } as unknown as ChunkFeature,
    ],
    { recipe: "tree" },
    ctx as never,
  );
  const crown = grown.obstacles!.find((o) => o.id === "t0")!;
  expect(crown.kind).toBe("tree");
  expect(crown.top).toBeCloseTo(ground(e + 30, n) + 12, 3);
});
