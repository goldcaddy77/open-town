// The town's own `building` recipe draws siding and roofs from the tiles of materials.ts, at their real size,
// tinted by the stated colours: the test scenes alone once let this go unseen.
import { expect, test } from "bun:test";
import { type ChunkFeature, type House, projector } from "@opentown/contracts";
import * as THREE from "three";
import { SPECS, type TilePattern } from "../src/materials";
import { building } from "../src/recipes/building";
import type { HouseLevels } from "../src/recipes/house-levels";
import { ShellLevels } from "../src/recipes/shell-levels";
import { surfaceMaterial, surfaceUVs, wallPattern } from "../src/surface";
import { drained } from "./drain";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const WIDTH = 12;
const DEPTH = 8;
const EAVE = 5;
const TOP = 7;

const house = {
  v: 1,
  homes: [{ home: "a", plan: null, mirror: false, fit: null, exposed: ["front", "back", "left", "right"] }],
  parts: [
    {
      part: {
        kind: "window",
        id: "w1",
        side: "front",
        u: 2,
        v: 0.9,
        w: 1,
        h: 1.3,
        type: "double_hung",
        units: 1,
        trim: true,
        sill: true,
        shutters: false,
        finish: "trim",
      },
      p: ["seen", "high", null, "own"],
    },
  ],
  issues: [],
} as unknown as House;

function feature(id: string, material: string, ridge: number, east = 0): ChunkFeature {
  const ring = [
    [east, 0],
    [east + WIDTH, 0],
    [east + WIDTH, DEPTH],
    [east, DEPTH],
    [east, 0],
  ].map(([e, n]) => frame.toLonLat(e!, n!).slice(0, 2));
  return {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [ring] },
    properties: {
      _id: id,
      _kind: "building",
      _p: {},
      "height.base_elevation_m": 0,
      "height.eave_elevation_m": EAVE,
      "height.top_elevation_m": TOP,
      "roof.form": "gable",
      "roof.ridge_bearing_deg": ridge,
      "wall.material": material,
      "wall.color": "#ffffff",
      "frame.front_bearing_deg": 180,
      "form.frame": {
        a: { u0_m: 0, width_m: WIDTH, first_floor_m: 0, exposed: ["front", "back", "left", "right"] },
      },
      house,
    },
  } as unknown as ChunkFeature;
}

const ctx = {
  frame,
  settings: { "estimate.foundation_m": 0 },
  materials: {},
  hash: () => 0,
  lowPower: true,
  groundHeight: () => 0,
};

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

const build = (features: ChunkFeature[]) =>
  headless(() => drained(building.build(features, { recipe: "building" }, ctx as never)));

const tileMeshes = (root: THREE.Object3D) => {
  const out = new Map<string, THREE.Mesh>();
  root.traverse((o) => {
    if (o instanceof THREE.Mesh && o.userData.pattern && !o.userData.far) out.set(o.userData.pattern, o);
  });
  return out;
};
const attr = (m: THREE.Mesh, name: string) => m.geometry.getAttribute(name) as THREE.BufferAttribute;
const mapOf = (m: THREE.Mesh) => (m.material as THREE.MeshLambertMaterial).map;

test("a clapboard, a wood shingle and a brick house each draw a different wall tile at its real size", () => {
  const seen = new Set<TilePattern>();
  for (const [material, pattern] of [
    ["clapboard", "clapboard"],
    ["wood shingle", "shingle"],
    ["brick", "brick"],
  ] as const) {
    const meshes = tileMeshes(build([feature("h", material, 90)]).object);
    const wall = meshes.get(pattern)!;
    expect(wall).toBeDefined();
    expect(mapOf(wall)).toBe((surfaceMaterial(true, pattern, false) as THREE.MeshLambertMaterial).map);
    const pos = attr(wall, "position").array as Float32Array;
    const spec = SPECS[pattern];
    expect(Array.from(attr(wall, "uv").array)).toEqual(
      Array.from(surfaceUVs(pos, spec.width_m, spec.height_m)),
    );
    seen.add(pattern);
  }
  expect(seen.size).toBe(3);
});

test("one function maps a wall material to its tile, and an unknown one gets clapboard", () => {
  for (const m of ["clapboard", "vinyl siding", "aluminum siding", "wood"])
    expect(wallPattern(m)).toBe("clapboard");
  for (const m of ["wood shingle", "asbestos siding"]) expect(wallPattern(m)).toBe("shingle");
  expect(wallPattern("brick")).toBe("brick");
  expect(wallPattern("stucco")).toBe("stucco");
  expect(wallPattern("moon rock")).toBe("clapboard");
  expect(wallPattern(undefined)).toBe("clapboard");
});

for (const [name, ridge] of [
  ["along the front", 90],
  ["across the front", 0],
] as const) {
  test(`roof rows run level along the eave with the ridge ${name}`, () => {
    const roof = tileMeshes(build([feature("h", "clapboard", ridge)]).object).get("asphalt_shingle")!;
    expect(roof).toBeDefined();
    expect(mapOf(roof)).toBe(
      (surfaceMaterial(true, "asphalt_shingle", false) as THREE.MeshLambertMaterial).map,
    );
    const pos = attr(roof, "position");
    const uv = attr(roof, "uv");
    let sloped = 0;
    for (let t = 0; t < pos.count; t += 3)
      for (let a = 0; a < 3; a++)
        for (let b = a + 1; b < 3; b++) {
          const [i, j] = [t + a, t + b];
          if (Math.abs(pos.getY(i) - pos.getY(j)) < 1e-4) {
            // Two corners at one height lie on one row: a row is level, so v is the same.
            expect(uv.getY(i)).toBeCloseTo(uv.getY(j), 4);
          } else sloped++;
        }
    expect(sloped).toBeGreaterThan(0);
  });
}

test("a wall is darker at its foot than halfway up", () => {
  const wall = tileMeshes(build([feature("h", "clapboard", 90)]).object).get("clapboard")!;
  const pos = attr(wall, "position");
  const col = attr(wall, "color");
  const ys = Array.from({ length: pos.count }, (_, i) => pos.getY(i));
  const foot = Math.min(...ys);
  const at = (pred: (y: number) => boolean) => {
    const found = ys.map((y, i) => (pred(y) ? col.getX(i) : null)).filter((x): x is number => x !== null);
    return Math.max(...found);
  };
  const low = at((y) => y < foot + 1e-4);
  // The walls are cut where the base shade ends and the eave shade begins: the span between is unshaded.
  const mid = at((y) => y > foot + 0.39 && y < EAVE - 0.59);
  expect(low).toBeLessThan(mid);
});

test("glass carries no stucco tile", () => {
  const built = build([feature("h", "clapboard", 90)]);
  const levels = built.object.getObjectByName("house-parts") as HouseLevels;
  levels.partition(null);
  const plain = (surfaceMaterial(true, "plain") as THREE.MeshLambertMaterial).map;
  const stucco = (surfaceMaterial(true, "stucco") as THREE.MeshLambertMaterial).map;
  let windowFaces = 0;
  for (const p of levels.pickables()) {
    const n = p.mesh.geometry.drawRange.count / 3;
    for (let face = 0; face < n; face++) {
      if (p.part(face)?.id !== "w1") continue;
      windowFaces++;
      const map = (p.mesh.material as THREE.MeshLambertMaterial).map;
      expect(map).toBe(plain);
      expect(map).not.toBe(stucco);
    }
  }
  expect(windowFaces).toBeGreaterThan(0);
});

test("two houses in one 50 m cell draw as many meshes as twenty, and a cell far away adds its own", () => {
  const count = (n: number, gap = 1) => {
    const built = build(Array.from({ length: n }, (_, i) => feature(`h${i}`, "clapboard", 90, i * gap)));
    let meshes = 0;
    built.object.traverse((o) => {
      if (o instanceof THREE.Mesh) meshes++;
    });
    return meshes;
  };
  expect(count(20)).toBe(count(2));
  expect(count(2, 500)).toBeGreaterThan(count(2));
});

test("a carded wood house takes the tile of the town's siding word, unless something seen outranks it", () => {
  for (const [word, pattern] of [
    ["Wood Shingle", "shingle"],
    ["Asbestos", "shingle"],
    ["Clapboard", "clapboard"],
  ] as const) {
    const f = feature("h", "wood", 90);
    f.properties["wall.siding_word"] = word;
    expect(tileMeshes(build([f]).object).has(pattern)).toBe(true);
  }
  const seen = feature("h", "wood", 90);
  seen.properties["wall.siding_word"] = "Asbestos";
  seen.properties._p = { "wall.material": ["seen", "high", null] } as never;
  expect(tileMeshes(build([seen]).object).has("shingle")).toBe(false);
});

test("the stated wall and roof colours tint the tiles' vertex colours", () => {
  const f = feature("h", "clapboard", 90);
  f.properties["wall.color"] = "#ff0000";
  f.properties["roof.color"] = "#0000ff";
  const meshes = tileMeshes(build([f]).object);
  const max = (m: THREE.Mesh, c: number) => {
    const a = attr(m, "color");
    let top = 0;
    for (let i = 0; i < a.count; i++) top = Math.max(top, a.getComponent(i, c));
    return top;
  };
  const wall = meshes.get("clapboard")!;
  expect(max(wall, 0)).toBeGreaterThan(0.1);
  expect(max(wall, 1)).toBeLessThan(0.01);
  const roof = meshes.get("asphalt_shingle")!;
  expect(max(roof, 2)).toBeGreaterThan(0.1);
  expect(max(roof, 0)).toBeLessThan(0.01);
});

test("the tile materials carry the era look, so the era levels differ on them", () => {
  const root = build([feature("h", "clapboard", 90)]).object;
  for (const m of tileMeshes(root).values()) {
    const sh = {
      uniforms: {},
      vertexShader: "",
      fragmentShader: "#include <common>\n#include <color_fragment>",
    };
    (m.material as THREE.Material).onBeforeCompile(sh as never, {} as never);
    expect(Object.keys(sh.uniforms)).toContain("uTileEra");
    expect(sh.fragmentShader).toContain("tileEra(");
  }
});

test("a brick house stated with the legacy white colour is drawn in brick clay, not bleached white", () => {
  const wall = tileMeshes(build([feature("h", "brick", 90)]).object).get("brick")!;
  const col = attr(wall, "color");
  let r = 0;
  let b = 0;
  for (let i = 0; i < col.count; i++) {
    r += col.getX(i);
    b += col.getZ(i);
  }
  expect(r).toBeGreaterThan(b * 1.2);
});

const meanOf = (wall: THREE.Mesh) => {
  const col = attr(wall, "color");
  const sum = [0, 0, 0];
  for (let i = 0; i < col.count; i++) {
    sum[0]! += col.getX(i);
    sum[1]! += col.getY(i);
    sum[2]! += col.getZ(i);
  }
  return sum.map((v) => v / col.count) as [number, number, number];
};

/** The house's estimated finish is a painted-wall guess; here a bright one that must not reach a brick wall. */
function unstated(
  id: string,
  material: string,
  p: unknown[] = ["estimated", "medium", null, "own"],
): ChunkFeature {
  const f = feature(id, material, 90);
  delete f.properties["wall.color"];
  f.properties["wall.color_word"] = "BRICK";
  f.properties.house = {
    ...house,
    parts: [
      ...house.parts,
      {
        part: { kind: "finish", id: "f1", side: "front", role: "wall", color: "#a4b19f", material },
        p,
      },
    ],
  } as never;
  return f;
}

test("brick houses with the colour word BRICK and no wall colour are all drawn in a clay tone", () => {
  const hashed = { ...ctx, hash: (s: string) => [...s].reduce((n, ch) => n * 31 + ch.charCodeAt(0), 7) };
  const ids = ["a", "bb", "ccc", "dddd", "eeeee", "ffffff", "g7", "h88"];
  const tones = new Set<string>();
  for (const id of ids) {
    const root = headless(() =>
      drained(building.build([unstated(id, "brick")], { recipe: "building" }, hashed as never)),
    ).object;
    const [r, g, b] = meanOf(tileMeshes(root).get("brick")!);
    // Clay is red-led: red clearly above green, green above blue.
    expect(r).toBeGreaterThan(g * 1.25);
    expect(g).toBeGreaterThan(b);
    tones.add(r.toFixed(3));
  }
  expect(tones.size).toBeGreaterThan(1);
});

test("a brick house with a stated colour keeps it, and a clapboard house is not turned to clay", () => {
  const stated = feature("h", "brick", 90);
  stated.properties["wall.color"] = "#2020ff";
  const [r, , b] = meanOf(tileMeshes(build([stated]).object).get("brick")!);
  expect(b).toBeGreaterThan(r * 2);
  const [cr, cg, cb] = meanOf(tileMeshes(build([unstated("c", "clapboard")]).object).get("clapboard")!);
  // The sage-green estimate stays green on clapboard: green leads red.
  expect(cg).toBeGreaterThan(cr);
  expect(cg).toBeGreaterThan(cb);
});

test("an unstated brick house draws its wall-coloured parts in the shell's clay, not the painted estimate", () => {
  const f = unstated("p1", "brick");
  (f.properties.house as any).parts.push({
    part: { kind: "bay", id: "b1", side: "front", u: 4, v: 0.5, w: 2, h: 2.5, depth_m: 0.6, form: "square" },
    p: ["observed_photo", "high", null, "own"],
  });
  const root = headless(() => drained(building.build([f], { recipe: "building" }, ctx as never))).object;
  const [sr, sg] = meanOf(tileMeshes(root).get("brick")!);
  expect(sr).toBeGreaterThan(sg * 1.25);
  const sage = [0.371, 0.439, 0.347];
  let parts = 0;
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !String(m.name).startsWith("house-parts")) return;
    const col = m.geometry.getAttribute("color");
    if (!col) return;
    for (let i = 0; i < col.count; i++) {
      parts++;
      // Never the sage-green estimate: red leads green on every part vertex that carries the wall colour.
      expect(Math.abs(col.getY(i) - sage[1]!) < 0.01 && Math.abs(col.getX(i) - sage[0]!) < 0.01).toBe(false);
    }
  });
  expect(parts).toBeGreaterThan(0);
});

test("a confirmed wall finish on a brick house outranks clay", () => {
  for (const method of ["seen", "observed_photo"]) {
    const f = unstated("c1", "brick", [method, "high", null, "own"]);
    const parts = (f.properties.house as any).parts;
    parts[parts.length - 1].part.color = "#2020ff";
    const [r, , b] = meanOf(tileMeshes(build([f]).object).get("brick")!);
    expect(b).toBeGreaterThan(r * 2);
  }
});

test("a confirmed white wall finish on a brick house stays white on the shell and is not turned to clay", () => {
  for (const method of ["seen", "observed_photo"]) {
    const f = unstated("w1", "brick", [method, "high", null, "own"]);
    const parts = (f.properties.house as any).parts;
    parts[parts.length - 1].part.color = "#ffffff";
    const [r, g, b] = meanOf(tileMeshes(build([f]).object).get("brick")!);
    expect(Math.abs(r - g)).toBeLessThan(0.02);
    expect(Math.abs(g - b)).toBeLessThan(0.02);
  }
});

/** The triangles of a mesh. */
const trianglesOf = (m: THREE.Mesh) => attr(m, "position").count / 3;

test("the farthest level of a house is under 200 triangles: walls are one face beyond 150 m, with no part drawn", () => {
  const built = build([feature("h", "clapboard", 90)]);
  const levels = built.object.getObjectByName("house-parts") as HouseLevels;
  const [near, middle, far] = levels.worstHome();
  // The phone's worst home was 500 a level out; the shell alone, cut at each shaded band, is most of it.
  expect(far).toBeLessThan(200);
  expect(far).toBeLessThan(near);
  expect(middle).toBeGreaterThan(far);
  // The count is what the far meshes hold: the walls flat, the roof as it was.
  let farOnly = 0;
  let nearOnly = 0;
  built.object.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.userData.pattern)
      m.userData.far ? (farOnly += trianglesOf(m)) : (nearOnly += trianglesOf(m));
  });
  expect(farOnly).toBeGreaterThan(0);
  const roof = trianglesOf(tileMeshes(built.object).get("asphalt_shingle")!);
  expect(far).toBe(farOnly + roof);
  expect(nearOnly).toBeGreaterThan(farOnly + roof);
});

test("a cell is drawn with flat walls only once all of it is beyond 150 m, and is not changed within 60 m", () => {
  const built = build([feature("h", "clapboard", 90), feature("g", "clapboard", 90, 300)]);
  const shells: ShellLevels[] = [];
  built.object.traverse((o) => o instanceof ShellLevels && shells.push(o));
  const [s] = shells;
  expect(s).toBeDefined();
  const drawnFar = (x: number) => (s!.partition([x, 4]), s!.drawnFar());
  // Two cells, 0 to 50 m and 300 to 350 m, a wall each.
  expect(drawnFar(0)).toEqual([false, true]);
  expect(drawnFar(325)).toEqual([true, false]);
  // Hysteresis as for a house: out at 155 m from the cell's edge, back in at 145 m.
  expect(drawnFar(-100)).toEqual([false, true]);
  expect(drawnFar(-154)).toEqual([false, true]);
  expect(drawnFar(-156)).toEqual([true, true]);
  expect(drawnFar(-146)).toEqual([true, true]);
  expect(drawnFar(-144)).toEqual([false, true]);
  // Near, exactly one of each pair draws, the near mesh at the near cell.
  s!.partition(null);
  expect(s!.drawnFar()).toEqual([false, false]);
  // After a reset the next choice has no hysteresis: a cell 152 m off is flat at once, as a house of that distance is.
  s!.partition([-100, 4]);
  s!.reset();
  s!.partition([-152, 4]);
  expect(s!.drawnFar()).toEqual([true, true]);
});

test("colours and normals of the tile meshes are bytes, and the shell keeps its shape", () => {
  const wall = tileMeshes(build([feature("h", "clapboard", 90)]).object).get("clapboard")!;
  expect(attr(wall, "color").array).toBeInstanceOf(Uint8Array);
  expect(attr(wall, "normal").array).toBeInstanceOf(Int8Array);
  expect(attr(wall, "position").array).toBeInstanceOf(Float32Array);
  expect(attr(wall, "uv").array).toBeInstanceOf(Float32Array);
});
