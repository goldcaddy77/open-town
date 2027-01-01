// Driveways: the cut plan, the dropped curb, and the paving mesh, each the same twice in a row.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import type * as THREE from "three";
import { planDriveway, splitCurb, triangulate, triangulateWithHoles } from "../src/driveway";
import { Ground, type Pt } from "../src/ground";
import { DROPPED_CURB_M, ribbon } from "../src/recipes/ribbon";
import { SURFACE_LIFT_M, surface, surfaceTriangles } from "../src/recipes/surface";
import type { RecipeContext } from "../src/recipes/types";
import { CURB_HEIGHT_M } from "../src/way";

const P = projector({ lon: 174.78, lat: -41.29, h_m: 0 });
const at = (e: number, n: number) => P.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const ctx = (driveways: [number, number][][] = []) =>
  ({
    frame: P,
    settings: {},
    materials: {},
    hash: () => 0,
    lowPower: false,
    groundHeight: () => 0,
    driveways,
  }) as RecipeContext;

// A road along the east axis at n = 0, 7 m wide; the curb on the north side sits at n 3.5 to 3.65.
const road = {
  type: "Feature",
  geometry: { type: "LineString", coordinates: [at(-20, 0), at(20, 0)] },
  properties: { _id: "road-1", "road.surface_width_m": 7, "road.sidewalk_left_m": 2 },
} as unknown as ChunkFeature;
// A 3 m wide driveway from the curb northward.
const drive: [number, number][] = [
  [-1.5, 3],
  [1.5, 3],
  [1.5, 14],
  [-1.5, 14],
];

/** The triangles of a mesh that face up (the curb's top), as an attribute-like view: its risers and steps are not its strips. */
function topsOf(pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) {
  const v: number[][] = [];
  for (let i = 0; i + 2 < pos.count; i += 3) {
    const p = [0, 1, 2].map((k) => [pos.getX(i + k), pos.getY(i + k), pos.getZ(i + k)]);
    const a = [0, 1, 2].map((d) => p[1]![d]! - p[0]![d]!);
    const b = [0, 1, 2].map((d) => p[2]![d]! - p[0]![d]!);
    if (a[2]! * b[0]! - a[0]! * b[2]! > 1e-9) for (const q of p) v.push(q);
  }
  return {
    count: v.length,
    getX: (i: number) => v[i]![0]!,
    getY: (i: number) => v[i]![1]!,
    getZ: (i: number) => v[i]![2]!,
    array: v.flat(),
  };
}

function curbMesh(driveways: [number, number][][]) {
  const built = ribbon.build([road], {} as never, ctx(driveways));
  const meshes: THREE.Mesh[] = [];
  built.object.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  // Meshes are added road, walk, curb, in that order.
  return topsOf(meshes[2]!.geometry.getAttribute("position"));
}

const straight: Pt[] = [
  [-20, 0],
  [20, 0],
];
const stretch = (p: { segment: number; t0: number; t1: number }, line: Pt[] = straight) => {
  const [a, b] = [line[p.segment]!, line[p.segment + 1]!];
  return [a[0] + (b[0] - a[0]) * p.t0, a[0] + (b[0] - a[0]) * p.t1];
};

test("the curb drops across the driveway's width only", () => {
  const pieces = splitCurb(straight, 3.575, [drive]);
  expect(pieces.map((p) => p.dropped)).toEqual([false, true, false]);
  const [x0, x1] = stretch(pieces[1]!);
  expect(x0).toBeCloseTo(-1.5, 9);
  expect(x1).toBeCloseTo(1.5, 9);
  // The south curb (offset to the right) is not touched.
  expect(splitCurb(straight, -3.575, [drive]).every((p) => !p.dropped)).toBe(true);
});

test("a concave driveway still drops the curb where it crosses", () => {
  const L: Pt[] = [
    [0, 3],
    [3, 3],
    [3, 8],
    [7, 8],
    [7, 14],
    [0, 14],
  ];
  const pieces = splitCurb(straight, 3.575, [L]);
  expect(pieces.map((p) => p.dropped)).toEqual([false, true, false]);
});

test("a bend keeps the curb on the road's own mitered offset, and the drop on its segment", () => {
  const bend: Pt[] = [
    [0, 0],
    [20, 0],
    [37.32, 10],
  ];
  const d: Pt[] = [
    [14, 3],
    [17, 3],
    [17, 14],
    [14, 14],
  ];
  const pieces = splitCurb(bend, 3.575, [d]);
  expect(pieces.every((p) => p.segment === 0 || !p.dropped)).toBe(true);
  expect(pieces.some((p) => p.dropped)).toBe(true);
  // Pieces tile every segment once: fractions add to 1.
  for (const seg of [0, 1])
    expect(pieces.filter((p) => p.segment === seg).reduce((n, p) => n + p.t1 - p.t0, 0)).toBeCloseTo(1, 9);
});

test("the ribbon builds a dropped curb: size, position and triangle count", () => {
  const plain = curbMesh([]);
  const dropped = curbMesh([drive]);
  // One straight line: 2 triangles per curb side without a driveway; 3 pieces on the crossed side.
  expect(plain.count).toBe(6);
  expect(dropped.count).toBe(18);
  const ys: number[] = [];
  const xsAtDrop: number[] = [];
  for (let i = 0; i < dropped.count; i++) {
    const y = dropped.getY(i);
    ys.push(y);
    if (y < 0.05) xsAtDrop.push(dropped.getX(i));
  }
  expect(Math.max(...ys)).toBeCloseTo(CURB_HEIGHT_M + 0.01, 6);
  expect(Math.min(...ys)).toBeCloseTo(DROPPED_CURB_M + 0.01, 6);
  expect(Math.min(...xsAtDrop)).toBeCloseTo(-1.5, 4);
  expect(Math.max(...xsAtDrop)).toBeCloseTo(1.5, 4);
  // Same twice in a row.
  expect(Array.from(curbMesh([drive]).array)).toEqual(Array.from(dropped.array));
});

test("a cut under the street's curb does not pull the curb down", () => {
  const cutDrive = planDriveway(drive, { kind: "cut", garage_drop_m: 2.4 }, [straight]);
  const g = new Ground({ cuts: [cutDrive.cut!] });
  const c = {
    ...ctx([drive]),
    groundHeight: (e: number, n: number) => g.height(e, n),
    baseHeight: (e: number, n: number) => g.baseHeight(e, n),
  } as RecipeContext;
  const built = ribbon.build([road], {} as never, c);
  const meshes: THREE.Mesh[] = [];
  built.object.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  const pos = meshes[2]!.geometry.getAttribute("position");
  for (let i = 0; i < pos.count; i++) expect(pos.getY(i)).toBeGreaterThan(0);
});

test("a flat driveway builds paving of the outline's size and position", () => {
  const f = {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [[...drive.map(([e, n]) => at(e, n)), at(-1.5, 3)]] },
    properties: { _id: "d1", "driveway.kind": "flat" },
  } as unknown as ChunkFeature;
  const run = () => {
    const b = surface.build([f], {} as never, ctx());
    const m = b.object.children[0] as THREE.Mesh;
    return m.geometry.getAttribute("position");
  };
  const a = run();
  expect(a.count).toBe(6);
  const es = Array.from({ length: a.count }, (_, i) => a.getX(i));
  const ns = Array.from({ length: a.count }, (_, i) => -a.getZ(i));
  expect(Math.min(...es)).toBeCloseTo(-1.5, 4);
  expect(Math.max(...es)).toBeCloseTo(1.5, 4);
  expect(Math.min(...ns)).toBeCloseTo(3, 4);
  expect(Math.max(...ns)).toBeCloseTo(14, 4);
  let area = 0;
  for (let i = 0; i < a.count; i += 3)
    area +=
      Math.abs(
        (a.getX(i + 1) - a.getX(i)) * (a.getZ(i + 2) - a.getZ(i)) -
          (a.getX(i + 2) - a.getX(i)) * (a.getZ(i + 1) - a.getZ(i)),
      ) / 2;
  expect(area).toBeCloseTo(33, 4);
  expect(Array.from(run().array)).toEqual(Array.from(a.array));
});

test("a cut driveway the ground takes draws no paving; one it cannot take is drawn flat", () => {
  const mk = (props: Record<string, unknown>, pts: [number, number][] = drive) =>
    ({
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [pts.map(([e, n]) => at(e, n))] },
      properties: { _id: "d2", "driveway.kind": "cut", ...props },
    }) as unknown as ChunkFeature;
  expect(surface.build([mk({ "driveway.garage_drop_m": 2.4 })], {} as never, ctx()).pickables.length).toBe(0);
  expect(surface.build([mk({})], {} as never, ctx()).pickables.length).toBe(1);
  const L: [number, number][] = [
    [0, 3],
    [3, 3],
    [3, 8],
    [7, 8],
    [7, 14],
    [0, 14],
  ];
  expect(surface.build([mk({ "driveway.garage_drop_m": 2.4 }, L)], {} as never, ctx()).pickables.length).toBe(
    1,
  );
});

test("a wide, short cut slopes away from the road, not along it", () => {
  const wide: Pt[] = [
    [0, 3],
    [10, 3],
    [10, 7],
    [0, 7],
  ];
  const plan = planDriveway(wide, { kind: "cut", garage_drop_m: 2 }, [straight]);
  expect(plan.cut!.from[1]).toBeCloseTo(3, 9);
  expect(plan.cut!.to[1]).toBeCloseTo(7, 9);
});

test("a cut driveway becomes a cut that runs from the street to the sill", () => {
  const roads: Pt[][] = [straight];
  const plan = planDriveway(drive, { kind: "cut", garage_drop_m: 2.4 }, roads);
  expect(plan.kind).toBe("cut");
  expect(plan.cut!.from[1]).toBeCloseTo(3, 9);
  expect(plan.cut!.to[1]).toBeCloseTo(14, 9);
  expect(plan.cut!.sill_m).toBe(-2.4);
  const g = new Ground({ cuts: [plan.cut!] });
  expect(g.height(0, 14)).toBeCloseTo(-2.4, 6);
  expect(g.height(3, 8)).toBe(0);
  // Same twice, and the same plan when the ring is wound the other way.
  expect(planDriveway([...drive].reverse(), { kind: "cut", garage_drop_m: 2.4 }, roads)).toEqual(plan);
});

test("a cut with no drop, or a concave outline, is drawn flat and says why", () => {
  expect(planDriveway(drive, { kind: "cut" }).kind).toBe("flat");
  expect(planDriveway(drive, { kind: "cut" }).problem).toMatch(/drop/);
  const L: Pt[] = [
    [0, 0],
    [4, 0],
    [4, 2],
    [2, 2],
    [2, 6],
    [0, 6],
  ];
  const plan = planDriveway(L, { kind: "cut", garage_drop_m: 2 });
  expect(plan.cut).toBeNull();
  expect(plan.problem).toMatch(/convex/);
});

test("ear clipping covers a concave outline once", () => {
  const L: Pt[] = [
    [0, 0],
    [4, 0],
    [4, 2],
    [2, 2],
    [2, 6],
    [0, 6],
  ];
  expect(triangulate(L)).toHaveLength(4);
  expect(triangulate(L)).toEqual(triangulate(L));
  // An outline of fewer than three points has no area to cover.
  expect(
    triangulateWithHoles(
      [
        [0, 0],
        [1, 0],
      ],
      [],
    ),
  ).toEqual([]);
});

test("curbs on both sides, dropped or not, face up", () => {
  const both = {
    ...road,
    properties: { ...road.properties, "road.sidewalk_right_m": 2 },
  } as unknown as ChunkFeature;
  const rightDrive: [number, number][] = drive.map(([e, n]) => [e, -n]);
  const built = ribbon.build([both], {} as never, ctx([drive, rightDrive]));
  const meshes: THREE.Mesh[] = [];
  built.object.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  const pos = topsOf(meshes[2]!.geometry.getAttribute("position"));
  // 3 pieces per side, 2 triangles each.
  expect(pos.count).toBe(36);
  for (let i = 0; i < pos.count; i += 3) {
    const p = [0, 1, 2].map((k) => [pos.getX(i + k), pos.getY(i + k), pos.getZ(i + k)]);
    const u = [0, 1, 2].map((d) => p[1]![d]! - p[0]![d]!);
    const v = [0, 1, 2].map((d) => p[2]![d]! - p[0]![d]!);
    // The y component of the triangle normal is positive when it faces up.
    expect(u[2]! * v[0]! - u[0]! * v[2]!).toBeGreaterThan(0);
  }
});

test("paving on a bank follows the ground at every vertex and midpoint", () => {
  // Level at the street, up a 2 m bank to half a metre.
  const bank = (_e: number, n: number) => 0.25 * Math.min(Math.max(n - 2, 0), 2);
  const ring: [number, number][] = [
    [-1.5, 0],
    [1.5, 0],
    [1.5, 15],
    [-1.5, 15],
  ];
  const pos = surfaceTriangles(ring, bank);
  expect(pos.length / 9).toBeGreaterThan(2);
  for (let k = 0; k < pos.length; k += 9) {
    const v = [0, 3, 6].map((o) => [pos[k + o]!, pos[k + o + 1]!, -pos[k + o + 2]!] as const);
    const mid = [
      [v[0]!, v[1]!],
      [v[1]!, v[2]!],
      [v[2]!, v[0]!],
    ].map(([p, q]) => [(p![0] + q![0]) / 2, (p![1] + q![1]) / 2, (p![2] + q![2]) / 2] as const);
    for (const [e, h, n] of [...v, ...mid])
      expect(Math.abs(h - SURFACE_LIFT_M - bank(e, n))).toBeLessThan(0.05);
  }
  // Flat ground still gives the corner-to-corner pair.
  expect(surfaceTriangles(ring, () => 0).length / 9).toBe(2);
});
