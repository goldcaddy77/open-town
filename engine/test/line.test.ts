// The `line` recipe (paint) and paint on the road: strips, bends, a crowned road on a slope, color and width from
// the data, an unknown color refused, the cost of a thousand lines, and shapes that ask to lie on the road.
import { expect, test } from "bun:test";
import { type ChunkFeature, PAINT_COLORS, projector, type RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { line, lineTriangles, PAINT_HEX, PAINT_LIFT_M, paintCullM, paintName } from "../src/recipes/line";
import { pavingsOf, surface, surfaceTriangles } from "../src/recipes/surface";
import type { RecipeContext } from "../src/recipes/types";
import { Way } from "../src/way";

const P = projector({ lon: 174.78, lat: -41.29, h_m: 0 });
const at = (e: number, n: number) => P.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const lineFeature = (pts: [number, number][], props: Record<string, unknown> = {}): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "LineString", coordinates: pts.map(([e, n]) => at(e, n)) },
    properties: { _id: "mark-1", ...props },
  }) as unknown as ChunkFeature;
const shapeFeature = (pts: [number, number][], props: Record<string, unknown> = {}): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [[...pts, pts[0]!].map(([e, n]) => at(e, n))] },
    properties: { _id: "shape-1", ...props },
  }) as unknown as ChunkFeature;
const flat = (extra: Partial<RecipeContext> = {}) =>
  ({
    frame: P,
    settings: {},
    materials: {},
    hash: () => 0,
    lowPower: false,
    groundHeight: () => 0,
    ...extra,
  }) as RecipeContext;
const spec = (more: Record<string, unknown> = {}) => ({ recipe: "line", ...more }) as RenderSpec;
const triangles = (pos: ArrayLike<number>) => pos.length / 9;
const meshesOf = (o: THREE.Object3D) => {
  const out: THREE.Mesh[] = [];
  o.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) out.push(c as THREE.Mesh);
  });
  return out;
};
const positionsOf = (m: THREE.Mesh) => Array.from(m.geometry.getAttribute("position").array);
const vertices = (pos: ArrayLike<number>) =>
  Array.from({ length: pos.length / 3 }, (_, i) => [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!] as const);

// A road along the east axis, 7 m wide, 6 cm crown, on ground that climbs 5 cm per metre east and 2 cm per metre north.
const slope = (e: number, n: number) => 0.05 * e + 0.02 * n;
const road = new Way(
  {
    line: [
      [-30, 0],
      [0, 3],
      [30, 0],
    ],
    half: 3.5,
    left: 3.5,
    right: 3.5,
    crown_m: 0.06,
  },
  slope,
);
const onRoad = flat({ groundHeight: slope, ways: new Map([["road#0", road]]) });

test("a straight line is a flat strip of two triangles, 0.10 m wide, 3 cm above flat ground", () => {
  const pos = lineTriangles(
    [
      [0, 0],
      [3, 0],
    ],
    0.1,
    () => 0,
  );
  expect(triangles(pos)).toBe(2);
  const v = vertices(pos);
  expect(new Set(v.map((p) => p[1]))).toEqual(new Set([PAINT_LIFT_M]));
  expect(Math.max(...v.map((p) => p[2])) - Math.min(...v.map((p) => p[2]))).toBeCloseTo(0.1, 9);
  expect(Math.max(...v.map((p) => p[0])) - Math.min(...v.map((p) => p[0]))).toBeCloseTo(3, 9);
});

test("a bent line shares its corner points across the bend, so no gap shows", () => {
  const pos = lineTriangles(
    [
      [0, 0],
      [3, 0],
      [3, 3],
    ],
    0.1,
    () => 0,
  );
  expect(triangles(pos)).toBe(4);
  // Three rows of two points: the bend's row is used by both segments.
  const keys = vertices(pos).map((p) => p.map((x) => x.toFixed(9)).join());
  expect(new Set(keys).size).toBe(6);
  // The corner keeps the strip's width: at a right angle the miter's two points are 0.1 * sqrt(2) apart.
  const bend = vertices(pos).filter((p) => Math.abs(p[0] - 3) < 0.2 && Math.abs(p[2]) < 0.2);
  const spread = Math.hypot(bend[0]![0] - bend[1]![0], bend[0]![2] - bend[1]![2]);
  expect(spread).toBeCloseTo(0.1 * Math.SQRT2, 6);
});

test("a very sharp turn does not spike", () => {
  const pos = lineTriangles(
    [
      [0, 0],
      [5, 0],
      [0, 0.05],
    ],
    0.1,
    () => 0,
  );
  for (const p of vertices(pos)) expect(p[0]).toBeLessThan(5.5);
});

test("a line over a crowned road on a slope stays 1 to 4 cm above the road along its whole length", () => {
  // Along the road, across it (over the crown), and along its bend.
  const lines: [number, number][][] = [
    [
      [-28, 1.2],
      [-1, 3.5],
      [28, 1.2],
    ],
    [
      [0, -3.4],
      [0, 6.4],
    ],
    [
      [-25, -2],
      [25, -2],
    ],
  ];
  for (const l of lines) {
    const built = line.build([lineFeature(l)], spec(), onRoad);
    const pos = positionsOf(meshesOf(built.object)[0]!);
    expect(pos.length).toBeGreaterThan(0);
    // Every corner, and the middle of every triangle (a flat piece may dip below a crown between corners).
    for (let t = 0; t < triangles(pos); t++) {
      const tri = vertices(pos.slice(9 * t, 9 * t + 9));
      const mid: [number, number, number] = [
        (tri[0]![0] + tri[1]![0] + tri[2]![0]) / 3,
        (tri[0]![1] + tri[1]![1] + tri[2]![1]) / 3,
        (tri[0]![2] + tri[1]![2] + tri[2]![2]) / 3,
      ];
      for (const p of [...tri, mid]) {
        const top = road.faceAt(p[0], -p[2]);
        // Beside the road (the north end of the cross line) the ground is the surface.
        const base = top ?? slope(p[0], -p[2]);
        expect(p[1] - base).toBeGreaterThanOrEqual(0.01);
        expect(p[1] - base).toBeLessThanOrEqual(0.04);
      }
    }
  }
});

test("a line that crosses the crown is cut to follow it, a flat one is not", () => {
  const across = positionsOf(
    meshesOf(
      line.build(
        [
          lineFeature([
            [0, -3.4],
            [0, 3.4],
          ]),
        ],
        spec(),
        onRoad,
      ).object,
    )[0]!,
  );
  const flatRoad = new Way(
    {
      line: [
        [-30, 0],
        [30, 0],
      ],
      half: 3.5,
      left: 3.5,
      right: 3.5,
      crown_m: 0,
    },
    () => 0,
  );
  const level = flat({ ways: new Map([["r#0", flatRoad]]) });
  const along = positionsOf(
    meshesOf(
      line.build(
        [
          lineFeature([
            [-20, 1],
            [20, 1],
          ]),
        ],
        spec(),
        level,
      ).object,
    )[0]!,
  );
  expect(triangles(along)).toBe(2);
  expect(triangles(across)).toBeGreaterThan(2);
});

test("width and color come from the feature when the layer names the attribute, else from the layer", () => {
  const s = spec({ width: "paint.w", color_from: "paint.c", default_width_m: 0.2, color: "green" });
  const features = [
    lineFeature(
      [
        [0, 0],
        [3, 0],
      ],
      { "paint.w": 0.3, "paint.c": "yellow" },
    ),
    lineFeature([
      [0, 5],
      [3, 5],
    ]),
  ];
  const built = line.build(features, s, flat());
  const byColor = new Map(
    meshesOf(built.object).map((m) => [(m.material as THREE.MeshLambertMaterial).color.getHexString(), m]),
  );
  const yellow = byColor.get(PAINT_HEX.yellow.slice(1))!;
  const zs = vertices(positionsOf(yellow)).map((p) => p[2]);
  expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(0.3, 5);
  // The feature with no value takes the layer's green and default_width_m.
  const green = byColor.get(PAINT_HEX.green.slice(1))!;
  const gz = vertices(positionsOf(green)).map((p) => p[2]);
  expect(Math.max(...gz) - Math.min(...gz)).toBeCloseTo(0.2, 5);
});

test("with nothing named, a line is off-white and 0.10 m wide; an absurd width is capped", () => {
  const built = line.build(
    [
      lineFeature([
        [0, 0],
        [3, 0],
      ]),
    ],
    spec(),
    flat(),
  );
  const m = meshesOf(built.object)[0]!;
  expect((m.material as THREE.MeshLambertMaterial).color.getHexString()).toBe(PAINT_HEX.white.slice(1));
  const wide = lineTriangles(
    [
      [0, 0],
      [3, 0],
    ],
    50,
    () => 0,
  );
  expect(wide.length).toBeGreaterThan(0);
  const capped = line.build(
    [
      lineFeature(
        [
          [0, 0],
          [3, 0],
        ],
        { w: 50 },
      ),
    ],
    spec({ width: "w" }),
    flat(),
  );
  const zs = vertices(positionsOf(meshesOf(capped.object)[0]!)).map((p) => p[2]);
  expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(1, 5);
});

test("an unknown color is refused, and the error lists the colors there are", () => {
  const bad = lineFeature(
    [
      [0, 0],
      [3, 0],
    ],
    { c: "magenta" },
  );
  const attempt = () => line.build([bad], spec({ color_from: "c" }), flat());
  expect(attempt).toThrow('unknown paint color "magenta"');
  expect(attempt).toThrow(`allowed: ${PAINT_COLORS.join(", ")}`);
  expect(() =>
    line.build(
      [
        lineFeature([
          [0, 0],
          [3, 0],
        ]),
      ],
      spec({ color: "#ff00ff" }),
      flat(),
    ),
  ).toThrow("allowed:");
  expect(() => paintName(7, "x")).toThrow("allowed:");
  expect(paintName(" Yellow ", "x")).toBe("yellow");
});

test("a surface layer with no color setting draws exactly as before", () => {
  const ring: [number, number][] = [
    [0, 0],
    [4, 0],
    [4, 2],
    [0, 2],
  ];
  const s = { recipe: "surface", color: "#123456" } as RenderSpec;
  const built = surface.build([shapeFeature(ring, { c: "red" })], s, flat({ groundHeight: slope }));
  const meshes = meshesOf(built.object);
  expect(meshes).toHaveLength(1);
  expect((meshes[0]!.material as THREE.MeshLambertMaterial).color.getHexString()).toBe("123456");
  const local = ring.map(([e, n]) => P.toLocal(...at(e, n), 0).slice(0, 2) as [number, number]);
  expect(positionsOf(meshes[0]!)).toEqual(Array.from(new Float32Array(surfaceTriangles(local, slope))));
});

test("a surface layer that names color_from draws each paint as its own mesh", () => {
  const ring = (e: number): [number, number][] => [
    [e, 0],
    [e + 2, 0],
    [e + 2, 2],
    [e, 2],
  ];
  const s = { recipe: "surface", color: "#123456", color_from: "c" } as RenderSpec;
  const built = surface.build(
    [shapeFeature(ring(0), { c: "red" }), shapeFeature(ring(5), { c: "red" }), shapeFeature(ring(10), {})],
    s,
    flat(),
  );
  const colors = meshesOf(built.object).map((m) =>
    (m.material as THREE.MeshLambertMaterial).color.getHexString(),
  );
  expect(colors.sort()).toEqual(["123456", PAINT_HEX.red.slice(1)].sort());
  expect(() => surface.build([shapeFeature(ring(0), { c: "pink" })], s, flat())).toThrow("allowed:");
});

test("a crosswalk stripe and a letter on a crowned road on a slope stay 1 to 4 cm above the road", () => {
  const stripe: [number, number][] = [
    [-1, -3.4],
    [-0.5, -3.4],
    [-0.5, 3.4],
    [-1, 3.4],
  ];
  const letter: [number, number][] = [
    [8, 1],
    [8.3, 1],
    [8.3, 1.6],
    [8.15, 1.6],
    [8.15, 1.1],
    [8, 1.1],
  ];
  const s = { recipe: "surface", on_road: true, color: "#ffffff" } as RenderSpec;
  // `groundPaves` is on, as on real ground: shapes that lie on the road are still drawn by the recipe.
  const built = surface.build([shapeFeature(stripe), shapeFeature(letter)], s, {
    ...onRoad,
    groundPaves: true,
  });
  const pos = positionsOf(meshesOf(built.object)[0]!);
  expect(triangles(pos)).toBeGreaterThan(4);
  let checked = 0;
  for (let t = 0; t < triangles(pos); t++) {
    const tri = vertices(pos.slice(9 * t, 9 * t + 9));
    const mid: [number, number, number] = [
      (tri[0]![0] + tri[1]![0] + tri[2]![0]) / 3,
      (tri[0]![1] + tri[1]![1] + tri[2]![1]) / 3,
      (tri[0]![2] + tri[1]![2] + tri[2]![2]) / 3,
    ];
    for (const p of [...tri, mid]) {
      const top = road.faceAt(p[0], -p[2]);
      if (top === null) continue;
      checked++;
      expect(p[1] - top).toBeGreaterThanOrEqual(0.01);
      expect(p[1] - top).toBeLessThanOrEqual(0.04);
    }
  }
  expect(checked).toBeGreaterThan(20);
});

test("a surface that does not say it lies on the road draws as before, on the ground", () => {
  const ring: [number, number][] = [
    [-1, -3.4],
    [-0.5, -3.4],
    [-0.5, 3.4],
    [-1, 3.4],
  ];
  const built = surface.build([shapeFeature(ring)], { recipe: "surface" } as RenderSpec, onRoad);
  const pos = positionsOf(meshesOf(built.object)[0]!);
  for (const p of vertices(pos)) expect(p[1]).toBeCloseTo(slope(p[0], -p[2]) + 0.02, 5);
});

test("1,000 straight 3 m lines on flat ground are at most 2,000 triangles and one draw call for each color", () => {
  const colors = ["white", "yellow"];
  const features = Array.from({ length: 1000 }, (_, i) =>
    lineFeature(
      [
        [10 + (i % 50) * 3.5, 10 + Math.floor(i / 50) * 2],
        [13 + (i % 50) * 3.5, 10 + Math.floor(i / 50) * 2],
      ],
      { _id: `m${i}`, c: colors[i % 2] },
    ),
  );
  const built = line.build(features, spec({ color_from: "c" }), flat());
  const meshes = meshesOf(built.object);
  expect(meshes).toHaveLength(2);
  expect(meshes.reduce((n, m) => n + triangles(positionsOf(m)), 0)).toBeLessThanOrEqual(2000);
  expect(built.object.children).toHaveLength(2);
});

test("paint is not a tap target and blocks no walker", () => {
  const built = line.build(
    [
      lineFeature([
        [0, 0],
        [3, 0],
      ]),
    ],
    spec(),
    flat(),
  );
  expect(built.pickables).toEqual([]);
  expect(built.solids).toBeUndefined();
  expect(built.walkways).toBeUndefined();
});

test("paint too far to be half a pixel wide on a phone is hidden, per chunk cell, on every render", () => {
  expect(paintCullM(0.1)).toBeGreaterThan(100);
  expect(paintCullM(0.1)).toBeLessThan(200);
  expect(paintCullM(0.3)).toBeCloseTo(3 * paintCullM(0.1), 6);
  // Two lines in different 200 m cells: two meshes of one paint, each hidden on its own.
  const built = line.build(
    [
      lineFeature([
        [0, 0],
        [3, 0],
      ]),
      lineFeature([
        [500, 0],
        [503, 0],
      ]),
    ],
    spec(),
    flat(),
  );
  expect(meshesOf(built.object)).toHaveLength(2);
  const camera = new THREE.PerspectiveCamera(60);
  const [near, far] = meshesOf(built.object);
  const render = (z: number, x = 1) => {
    camera.position.set(x, 1.6, z);
    camera.updateMatrixWorld(true);
    built.object.updateMatrixWorld(true);
    // What Three does on each render.
    built.object.traverse((c) => (c as THREE.LOD).isLOD && (c as THREE.LOD).update(camera));
  };
  render(0);
  expect([near!.visible, far!.visible]).toEqual([true, false]);
  render(0, 501);
  expect([near!.visible, far!.visible]).toEqual([false, true]);
  render(0, 250);
  expect([near!.visible, far!.visible]).toEqual([false, false]);
});

test("a layer's default_width_m is the width of a feature with none of its own", () => {
  const built = line.build(
    [
      lineFeature([
        [0, 0],
        [3, 0],
      ]),
    ],
    spec({ width: "paint.w", default_width_m: 0.2 }),
    flat(),
  );
  const zs = vertices(positionsOf(meshesOf(built.object)[0]!)).map((p) => p[2]);
  expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(0.2, 5);
});

test("paint on the road is not a tap target, and a shape with its own paint is drawn in it on ground that paves", () => {
  const ring: [number, number][] = [
    [0, 0],
    [3, 0],
    [3, 3],
    [0, 3],
  ];
  const red = shapeFeature(ring, { c: "red" });
  const spec2 = { recipe: "surface", on_road: true, color_from: "c" } as RenderSpec;
  expect(surface.build([red], spec2, onRoad).pickables).toEqual([]);
  const plain = { recipe: "surface", color_from: "c" } as RenderSpec;
  expect(pavingsOf([red], plain, P)).toEqual([]);
  expect(pavingsOf([shapeFeature(ring)], plain, P)).toHaveLength(1);
  const built = surface.build([red], plain, flat({ groundPaves: true }));
  const meshes = meshesOf(built.object);
  expect(meshes).toHaveLength(1);
  expect((meshes[0]!.material as THREE.MeshLambertMaterial).color.getHexString()).toBe(
    PAINT_HEX.red.slice(1),
  );
  expect(built.pickables).toHaveLength(1);
});
