// The ground gives way to what is built on it: roads, curbs and sidewalks keep their own smooth height and no
// ground triangle lies above them at any distance level; a finished model brings its lot; a bridge stays
// straight; water is level and cheap. All on an invented uneven block.
import { expect, test } from "bun:test";
import { type ChunkFeature, type HouseModel, projector, readModelClaim } from "@opentown/contracts";
import * as THREE from "three";
import { glbOf } from "../../tests/support/glb";
import { Ground, segDistance } from "../src/ground";
import { buildModels, modelDrive, modelLot, modelPoint, readModel } from "../src/house/model";
import { ribbon, roadWays } from "../src/recipes/ribbon";
import { surface, surfaceTriangles } from "../src/recipes/surface";
import type { RecipeContext } from "../src/recipes/types";
import { sharedNodes } from "../src/terrain-lod";
import { Way } from "../src/way";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const at = (e: number, n: number) => frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];

/** Uneven land: a slope east and north with swells a few metres across. */
const land = (e: number, n: number) => 0.06 * e + 0.03 * n + 0.4 * Math.sin(e / 7) + 0.3 * Math.cos(n / 5);

function ctxOf(base: (e: number, n: number) => number, extra: Partial<RecipeContext> = {}): RecipeContext {
  return {
    frame,
    settings: {},
    materials: {},
    hash: () => 0,
    lowPower: false,
    groundHeight: base,
    baseHeight: base,
    ...extra,
  };
}

function heightAt(pos: ArrayLike<number>, e: number, n: number): number | null {
  let top: number | null = null;
  for (let k = 0; k + 8 < pos.length; k += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = Array.from({ length: 9 }, (_, i) => pos[k + i]!) as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const [an, bn, cn] = [-az, -bz, -cz];
    const d = (bn - cn) * (ax - cx) + (cx - bx) * (an - cn);
    if (Math.abs(d) < 1e-12) continue;
    const u = ((bn - cn) * (e - cx) + (cx - bx) * (n - cn)) / d;
    const v = ((cn - an) * (e - cx) + (ax - cx) * (n - cn)) / d;
    const w = 1 - u - v;
    if (u >= -1e-9 && v >= -1e-9 && w >= -1e-9) top = Math.max(top ?? -Infinity, u * ay + v * by + w * cy);
  }
  return top;
}

const road = (extra: Record<string, unknown> = {}): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "LineString", coordinates: [at(-20, -4), at(0, 2), at(24, 4)] },
    properties: {
      _id: "r1",
      "road.surface_width_m": 7,
      "road.sidewalk_left_m": 2,
      "road.sidewalk_right_m": 2,
      ...extra,
    },
  }) as unknown as ChunkFeature;

/** The piece of the ground over a square, at a given cell size, as one mesh call. */
const piece = (g: Ground, cell: number) => g.mesh([-32, -32], [32, 32], cell).ground;

test("on a crowned road across a slope, no ground triangle is above the road, curb or sidewalk at any level", () => {
  const f = road();
  const spec = { recipe: "ribbon", crown_m: 0.15 } as never;
  const ways = roadWays([f], spec, frame, land, 0);
  const g = new Ground({ base: land, ways: [...ways.values()] });
  const built = ribbon.build([f], spec, ctxOf(land, { ways }));
  const meshes = built.object.children.map((c) => (c as THREE.Mesh).geometry.getAttribute("position").array);
  const way = [...ways.values()][0]!;
  let sampled = 0;
  for (const cell of [1, 2, 4, 8, 16, 32, 64]) {
    const ground = piece(g, cell);
    // Across the road, curb and sidewalk, not only at their edges.
    for (let s = 0; s < way.total; s += 1.7) {
      for (let off = -way.right + 0.05; off < way.left; off += 0.37) {
        const i = Math.min(way.line.length - 2, way.cum.findIndex((c) => c > s) - 1);
        const p = way.line[Math.max(0, i)]!;
        const q = way.line[Math.max(0, i) + 1]!;
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const t = (s - way.cum[Math.max(0, i)]!) / len;
        const [ux, uy] = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
        // A point well inside a segment, away from the mitered corners.
        if (t < 0.1 || t > 0.9) continue;
        const e = p[0] + (q[0] - p[0]) * t - uy * off;
        const n = p[1] + (q[1] - p[1]) * t + ux * off;
        let top: number | null = null;
        for (const m of meshes) top = Math.max(top ?? -Infinity, heightAt(m, e, n) ?? -Infinity);
        if (top === null || top === -Infinity) continue;
        const gh = heightAt(ground, e, n);
        sampled++;
        if (gh !== null) expect(gh).toBeLessThanOrEqual(top + 1e-6);
      }
    }
  }
  expect(sampled).toBeGreaterThan(500);
  // The crown is really there: the middle of the road is above its edge.
  const mid = way.surface(way.total / 2, 0);
  const edges = (way.surface(way.total / 2, way.half) + way.surface(way.total / 2, -way.half)) / 2;
  expect(mid - edges).toBeCloseTo(0.15, 6);
  // The walker and the ground agree: under the strip the ground is a few centimetres below the surface.
  const [p, q] = [way.line[0]!, way.line[1]!];
  const [e, n] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  expect(g.height(e, n)).toBeLessThan(land(e, n) + 0.5);
});

test("the ground far from a road is the scan, and beside it blends back within 1.5 m", () => {
  const f = road();
  const ways = roadWays([f], { recipe: "ribbon" } as never, frame, land, 0);
  const g = new Ground({ base: land, ways: [...ways.values()] });
  expect(g.landHeight(10, 60)).toBe(land(10, 60));
  const way = [...ways.values()][0]!;
  const edge = way.left + 1.5;
  const [p, q] = [way.line[0]!, way.line[1]!];
  const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
  const [ux, uy] = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
  const mid: [number, number] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const beyond = g.landHeight(mid[0] - uy * (edge + 0.01), mid[1] + ux * (edge + 0.01));
  expect(beyond).toBeCloseTo(land(mid[0] - uy * (edge + 0.01), mid[1] + ux * (edge + 0.01)), 9);
});

test("a bridge, or a road over another, keeps a straight line between its ends and leaves the ground below alone", () => {
  const valley = (e: number, n: number) => land(e, n) - 6 * Math.exp(-((e / 8) ** 2));
  const line = [at(-30, 0), at(-10, 0), at(10, 0), at(30, 0)];
  for (const mark of [{ "road.bridge": true }, { "road.layer": 1 }]) {
    const f = {
      type: "Feature",
      geometry: { type: "LineString", coordinates: line },
      properties: { _id: "br", "road.surface_width_m": 7, ...mark },
    } as unknown as ChunkFeature;
    const ways = roadWays([f], { recipe: "ribbon" } as never, frame, valley, 0.06);
    const way = [...ways.values()][0]!;
    expect(way.straight).toBe(true);
    const [a, b] = [valley(-30, 0), valley(30, 0)];
    for (const s of [0, 15, 30, 45, 60])
      expect(way.surface(s, 0) - 0.06).toBeCloseTo(a + ((b - a) * s) / 60, 3);
    const g = new Ground({ base: valley, ways: [...ways.values()] });
    // The valley under the bridge is the scan, and no hole is cut in it.
    expect(g.landHeight(0, 0)).toBe(valley(0, 0));
    const mesh = g.mesh([-32, -8], [32, 8], 4).ground;
    expect(heightAt(mesh, 0, 0)).not.toBeNull();
  }
});

test("a pond of 150,000 square metres loads, and the water is level and a few triangles", () => {
  const r = 218.6;
  const ring = Array.from({ length: 33 }, (_, k) => {
    const a = (2 * Math.PI * (k % 32)) / 32;
    return at(40 + r * Math.cos(a), 40 + r * Math.sin(a));
  });
  const f = {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [ring] },
    properties: { _id: "pond" },
  } as unknown as ChunkFeature;
  const built = surface.build([f], { recipe: "surface", color: "#4a7fb0" } as never, ctxOf(land));
  const mesh = built.object.children[0] as THREE.Mesh;
  const y = mesh.geometry.getAttribute("position").array;
  const heights = new Set(Array.from({ length: y.length / 3 }, (_, i) => y[i * 3 + 1]!.toFixed(6)));
  expect(heights.size).toBe(1);
  expect(y.length / 9).toBeLessThan(60);
});

// A finished model: a wall facing +z with a sunken drive in front of it, on land that slopes across the lot.
const glb = glbOf([
  { finish: "wall", pos: [-4, 0, 0, 4, 0, 0, 4, 3, 0], nor: [0, 0, 1] },
  { finish: "wall", pos: [4, 0, -8, -4, 0, -8, -4, 3, -8], nor: [0, 0, 1] },
  { finish: "wall", pos: [-4, 0, -8, -4, 0, 0, -4, 3, 0], nor: [1, 0, 0] },
  { finish: "wall", pos: [4, 0, 0, 4, 0, -8, 4, 3, -8], nor: [-1, 0, 0] },
]);
const claim = {
  v: 1,
  at: [12, 48],
  front_bearing_deg: 90,
  finishes: { wall: { color: "#ff0000", pattern: "clapboard", title: "Siding", method: "observed_photo" } },
  drive: { x: [-1.5, 1.5], z: [0, 9], drop_m: 1.5, apron_m: 3, finish: "wall" },
  glb: Buffer.from(glb).toString("base64"),
};
const { glb: _glb, ...placed } = readModelClaim(claim);
const spec: HouseModel = { ...placed, mesh: { url: "blobs/x.json", sha256: "0".repeat(64), bytes: 1 } };

test("a finished model on sloping uneven ground stands at its street, and its drive and door are not buried", async () => {
  const model = await readModel(spec, new Uint8Array(glb).buffer as ArrayBuffer);
  const slope = (e: number, n: number) => 0.12 * e + 0.05 * n + 0.3 * Math.sin(n / 3);
  const lot = modelLot(model, frame, slope);
  const at0 = modelPoint(spec, frame);
  // It stands where its drive meets the street, not at its origin.
  const street = at0(0, 12);
  expect(lot.h).toBeCloseTo(slope(street[0], street[1]), 9);
  expect(Math.abs(lot.h - slope(...at0(0, 0)))).toBeGreaterThan(0.3);
  const d = modelDrive(spec, frame)!;
  const g = new Ground({ base: slope, lots: [lot], cuts: [d.cut] });
  // Round the walls and beside the door the ground is the model's ground line.
  for (const [x, z] of [
    [-3.5, 0.3],
    [3.5, 0.3],
    [-3, 0.4],
    [3, 0.4],
    [-2, -1],
    [0, -6],
  ] as const) {
    const [e, n] = at0(x, z);
    expect(Math.abs(g.height(e, n) - lot.h)).toBeLessThan(1e-9);
  }
  // Down the drive the floor goes down the garage drop, as on flat ground.
  const [de, dn] = at0(0, 0.01);
  expect(g.height(de, dn)).toBeCloseTo(lot.h - 1.5, 1);
  // The scan far away is untouched.
  const far = at0(40, 40);
  expect(g.height(far[0], far[1])).toBe(slope(far[0], far[1]));
  // The model is drawn at that height, with its paving following the ground to the street.
  const drawn = buildModels(
    [{ owner: 0, model, ground: lot.h }],
    frame,
    () => new THREE.MeshBasicMaterial(),
    (e, n) => g.height(e, n),
  );
  const box = new THREE.Box3().setFromObject(drawn.object);
  expect(box.min.y).toBeCloseTo(lot.h, 6);
  // The ground opens over the drive: no triangle lies over it.
  const mesh = g.mesh([-30, -30], [30, 30], 2);
  const mid = at0(0, 4);
  expect(heightAt(mesh.ground, mid[0], mid[1])).toBeNull();
  // And no ground triangle near the wall rises above the model's ground line.
  for (const [x, z] of [
    [-3.5, 0.5],
    [3.5, 0.5],
  ] as const) {
    const [e, n] = at0(x, z);
    const h = heightAt(mesh.ground, e, n);
    expect(h).not.toBeNull();
    expect(h!).toBeLessThan(lot.h + 0.03);
  }
});

test("a town with no ways or lots is the plain ground it was", () => {
  const plain = new Ground({ base: land });
  expect(plain.landHeight(3, 4)).toBe(land(3, 4));
  expect(plain.touches([0, 0], [10, 10])).toBe(false);
  expect(plain.mesh([0, 0], [8, 8], 4).ground.length / 9).toBe(2 * 2 * 2);
});

test("a leaf side's neighbours are found across a rounding boundary", () => {
  // The two pieces share a side up to 2e-10, but the micrometre buckets of the two lines differ.
  const leaves = [
    { min: [0.4999e-6, 0] as [number, number], size: 8, cells: 4 },
    { min: [8.0000005001, 0] as [number, number], size: 8, cells: 1 },
  ];
  const shared = sharedNodes(leaves);
  expect(shared[1]!.w).toEqual([2, 4, 6]);
  expect(shared[0]!.e).toEqual([]);
});

test("where the ground is open under a way, curb risers and edge skirts close every gap to the sky", () => {
  const f = road();
  const spec = { recipe: "ribbon", crown_m: 0.15 } as never;
  const ways = roadWays([f], spec, frame, land, 0);
  const way = [...ways.values()][0]!;
  const open = ribbon.build([f], spec, ctxOf(land, { ways }));
  const flat = ribbon.build(
    [f],
    spec,
    ctxOf(() => 0),
  );
  const verticals = (o: THREE.Object3D) => {
    const out: number[][] = [];
    for (const c of o.children) {
      const a = (c as THREE.Mesh).geometry.getAttribute("position").array;
      for (let k = 0; k + 8 < a.length; k += 9) {
        const t = Array.from({ length: 9 }, (_, i) => a[k + i]!);
        const area = (t[3]! - t[0]!) * (t[8]! - t[2]!) - (t[5]! - t[2]!) * (t[6]! - t[0]!);
        if (Math.abs(area) < 1e-9) out.push(t);
      }
    }
    return out;
  };
  // A flat town (no ways given) has the curb's face and nothing else upright: no skirt hangs under the ground.
  const flatFaces = verticals(flat.object);
  expect(flatFaces.length).toBeGreaterThan(0);
  for (const t of flatFaces) for (const i of [1, 4, 7]) expect(t[i]!).toBeGreaterThanOrEqual(0);
  const faces = verticals(open.object);
  expect(faces.length).toBeGreaterThan(0);
  const { cum } = way;
  // Along the outer edge of the left sidewalk: some face reaches from the walk's top to well below the ground's open edge.
  const [p, q] = [way.line[0]!, way.line[1]!];
  const len = cum[1]!;
  const [ux, uy] = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
  const s = len / 2;
  const e = p[0] + ux * s - uy * way.left;
  const n = p[1] + uy * s + ux * way.left;
  // A face is near when its run on the plan passes within 1.5 m (a long face has no vertex close by).
  const near = faces.filter((t) =>
    [
      [0, 3],
      [3, 6],
      [0, 6],
    ].some(([i, j]) => segDistance([e, n], [t[i!]!, -t[i! + 2]!], [t[j!]!, -t[j! + 2]!]) < 1.5),
  );
  const lo = Math.min(...near.flatMap((t) => [t[1]!, t[4]!, t[7]!]));
  const hi = Math.max(...near.flatMap((t) => [t[1]!, t[4]!, t[7]!]));
  const edge = way.surface(s, way.left);
  expect(hi).toBeGreaterThan(edge + 0.1);
  expect(lo).toBeLessThan(edge - 0.3);
  // And the ground beside the strip meets the strip's open edge within the skirt's reach.
  const g = new Ground({ base: land, ways: [...ways.values()] });
  expect(Math.abs(g.landHeight(e, n) - (edge - 0.03))).toBeLessThan(0.3);
});

test("the land has no step where two lots' blends overlap, or a way's blend meets a lot", () => {
  const sq = (e: number, n: number): [number, number][] => [
    [e, n],
    [e + 8, n],
    [e + 8, n + 8],
    [e, n + 8],
  ];
  const g = new Ground({
    base: () => 20.5,
    lots: [
      { polygon: sq(0, 0), h: 20 },
      { polygon: sq(12, 0), h: 21 },
    ],
  });
  let last = g.landHeight(8, 4);
  for (let e = 8; e <= 12; e += 0.005) {
    const h = g.landHeight(e, 4);
    expect(Math.abs(h - last)).toBeLessThan(0.02);
    last = h;
  }
  expect(g.landHeight(4, 4)).toBe(20);
  expect(g.landHeight(16, 4)).toBe(21);
});

test("a way at a sharp bend gives way to its mitered outer corner, and a road with no width is not NaN", () => {
  const bend = new Way(
    {
      line: [
        [-30, 0],
        [0, 0],
        [0, 30],
      ],
      half: 3.5,
      left: 5.65,
      right: 5.65,
      crown_m: 0,
    },
    () => 10,
  );
  // The outer corner of the mitered sidewalk lies past both perpendicular caps.
  const s = bend.sample(3.5, -3.5);
  expect(s?.w).toBe(1);
  expect(bend.sample(40, -40)).toBeNull();
  const none = new Way(
    {
      line: [
        [0, 0],
        [30, 0],
      ],
      half: 0,
      left: 0,
      right: 0,
      crown_m: 0,
    },
    (e) => e,
  );
  expect(Number.isFinite(none.surface(10, 0))).toBe(true);
});

test("past a bend's outer corner the ground is no higher than the strip's edge", () => {
  const bend = new Way(
    {
      line: [
        [-30, 0],
        [0, 0],
        [0, 30],
      ],
      half: 3.5,
      left: 3.5,
      right: 3.5,
      crown_m: 0.15,
    },
    () => 10,
  );
  // Just outside the mitered outer corner: the road's edge there is at the base height, not crowned.
  const s = bend.sample(2.5, -2.5);
  expect(s).not.toBeNull();
  expect(s!.target).toBeLessThanOrEqual(10 + 1e-6);
});

test("a level pond is not sunk by one low shore vertex", () => {
  const ring: [number, number][] = Array.from({ length: 200 }, (_, k) => {
    const a = (k / 200) * Math.PI * 2;
    return [300 * Math.cos(a), 300 * Math.sin(a)];
  });
  const ground = (e: number, n: number) => (Math.abs(e - 300) < 1 && Math.abs(n) < 1 ? -30 : 5 + 0.001 * e);
  const pos = surfaceTriangles(ring, ground, true);
  const ys = new Set<number>();
  for (let k = 1; k < pos.length; k += 3) ys.add(pos[k]!);
  expect(ys.size).toBe(1);
  expect([...ys][0]!).toBeGreaterThan(4);
});

test("a long bent way touches only the squares near its segments, and a straight way none", () => {
  const input = (line: [number, number][], straight = false) => ({
    line,
    half: 3,
    left: 5,
    right: 5,
    crown_m: 0,
    straight,
  });
  const diagonal = new Way(
    input([
      [0, 0],
      [200, 0],
      [200, 200],
    ]),
    () => 0,
  );
  expect(diagonal.touches([95, -5], [105, 5])).toBe(true);
  // Inside the whole line's box, far from the line itself.
  expect(diagonal.touches([10, 150], [20, 160])).toBe(false);
  const bridge = new Way(
    input(
      [
        [0, 0],
        [200, 0],
        [200, 200],
      ],
      true,
    ),
    () => 0,
  );
  expect(bridge.touches([95, -5], [105, 5])).toBe(false);
});

test("onWay is true on the road and its sidewalk and false well off them, so water under a way does not stop a walker", () => {
  const ways = roadWays([road()], { recipe: "ribbon" } as never, frame, land, 0);
  const g = new Ground({ base: land, ways: [...ways.values()] });
  expect(g.onWay(0, 2)).toBe(true);
  expect(g.onWay(0, 2 + 4.5)).toBe(true);
  expect(g.onWay(0, 2 + 40)).toBe(false);
});

test("onWay is true on a bridge deck (a straight way) as on a plain road, but the deck does not shape the land", () => {
  const mk = (straight: boolean) =>
    new Way(
      {
        line: [
          [-50, 0],
          [50, 0],
        ],
        half: 3.5,
        left: 5,
        right: 5,
        crown_m: 0,
        straight,
      },
      () => 0,
    );
  for (const straight of [false, true]) {
    const g = new Ground({ ways: [mk(straight)] });
    expect([g.onWay(0, 0), g.onWay(0, 4.5), g.onWay(-45, 0), g.onWay(0, 9), g.onWay(60, 0)]).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
  }
});
