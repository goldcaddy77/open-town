// The ground's grass and paving draw their upper side only, and every triangle of them faces up. At a crest the near
// triangle is almost edge-on and the grass's depth offset pushes it far back, so the dark underside of the triangle
// behind it shows through as a thin line. Drawing the upper side only removes the line; this holds that no triangle
// is lost by it (one facing down would vanish).
import { expect, test } from "bun:test";
import { type ChunkFeature, packNodes, projector } from "@opentown/contracts";
import * as THREE from "three";
import { Ground, type Pt } from "../src/ground";
import { roadWays } from "../src/recipes/ribbon";
import { healSeams } from "../src/seams";
import { landMaterial, TownLand } from "../src/streaming/land";
import { Terrain } from "../src/terrain";

const nodeNoise = (i: number, j: number) => {
  const x = Math.sin(i * 12.9898 + j * 78.233) * 43758.5453;
  return 0.04 * (2 * (x - Math.floor(x)) - 1);
};
/** Scan noise of up to 4 cm on a 2 m lattice, bilinear between. */
const noise = (e: number, n: number) => {
  const [i, j] = [Math.floor(e / 2), Math.floor(n / 2)];
  const [u, v] = [e / 2 - i, n / 2 - j];
  return (
    nodeNoise(i, j) * (1 - u) * (1 - v) +
    nodeNoise(i + 1, j) * u * (1 - v) +
    nodeNoise(i, j + 1) * (1 - u) * v +
    nodeNoise(i + 1, j + 1) * u * v
  );
};
/** A hillside with swells, a steep bank across it, and noise. */
const land = (e: number, n: number) =>
  0.08 * e +
  0.05 * n +
  0.35 * Math.sin(e / 6) +
  0.3 * Math.cos(n / 5) +
  2.5 * Math.min(1, Math.max(0, (n - 40) / 6)) +
  noise(e, n);

const rect = (e: number, n: number, w: number, d: number): Pt[] => [
  [e, n],
  [e + w, n],
  [e + w, n + d],
  [e, n + d],
];

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const road = (id: string, pts: Pt[]): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "LineString", coordinates: pts.map(([e, n]) => frame.toLonLat(e, n, 0).slice(0, 2)) },
    properties: { _id: id, "road.surface_width_m": 7, "road.sidewalk_left_m": 2, "road.sidewalk_right_m": 2 },
  }) as unknown as ChunkFeature;
/** A roughly round pond, not a rectangle. */
const pondRing: Pt[] = Array.from({ length: 11 }, (_, k) => {
  const a = (k / 11) * 2 * Math.PI;
  const r = 7 * (1 + 0.15 * Math.sin(3 * a));
  return [-22 + r * Math.cos(a), 15 + r * Math.sin(a)];
});
const ways = [
  // A straight road up the bank, a curved one across the hill, and a diagonal one.
  road("straight", [
    [-60, 30],
    [0, 30],
    [40, 30],
  ]),
  road("curved", [
    [5, -30],
    [10, -10],
    [25, 5],
    [45, 12],
    [70, 40],
  ]),
  road("diagonal", [
    [-40, -40],
    [30, 60],
  ]),
];

/** The area of a triangle seen from above, in square metres. */
const planArea = (p: ArrayLike<number>, k: number) =>
  Math.abs((p[k + 3]! - p[k]!) * (p[k + 8]! - p[k + 2]!) - (p[k + 5]! - p[k + 2]!) * (p[k + 6]! - p[k]!)) / 2;

test("every grass and paving triangle of the noisy sloping block, with roads, angled pavings and a round pond, faces up, and both materials draw the upper side only", () => {
  const ground = new Ground({
    base: land,
    ways: [...roadWays(ways, { recipe: "ribbon" } as never, frame, land, 0.06).values()],
    pavings: [
      { polygon: rect(10, 6, 3, 12), rank: 0, group: 0, tag: 1 },
      { polygon: rect(20, 30, 1, 20), rank: 1, group: 1, tag: 2 },
      // Diagonal and angled: a tilted strip and a slanted quad.
      {
        polygon: [
          [-10, -5],
          [-7, -7],
          [6, 14],
          [3, 16],
        ],
        rank: 0,
        group: 0,
        tag: 1,
      },
      {
        polygon: [
          [30, -20],
          [38, -18],
          [36, -8],
          [28, -12],
        ],
        rank: 1,
        group: 1,
        tag: 2,
      },
      // Its material is added after `Terrain` is made, as the far roads' is.
      {
        polygon: [
          [-40, 20],
          [-30, 20],
          [-30, 26],
          [-40, 26],
        ],
        rank: 1,
        group: 2,
        tag: 3,
      },
    ],
    waters: [{ polygon: pondRing, level: land(-22, 15) }],
  });
  const grass = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  const pavings = [0, 1].map(() => new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }));
  const concrete = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  const drawn: THREE.Mesh[] = [];
  const terrain = new Terrain(
    new THREE.Scene(),
    ground,
    [-200, -200],
    [200, 200],
    grass,
    concrete,
    pavings,
    null,
    drawn,
  );
  const late = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  pavings.push(late);
  let grassTriangles = 0;
  let pavingTriangles = 0;
  const down: string[] = [];
  for (const [e, n] of [
    [0, 0],
    [20, 35],
    [-25, 15],
    [-5, 5],
    [35, -15],
    [10, -10],
  ] as const) {
    terrain.update(e, n, true);
    for (const m of drawn) {
      if (m.material === concrete) continue;
      const pos = m.geometry.getAttribute("position").array;
      const normal = m.geometry.getAttribute("normal").array;
      const count = pos.length / 9;
      if (m.material === grass) grassTriangles += count;
      else pavingTriangles += count;
      for (let t = 0; t < count; t++)
        // A flat normal a triangle, as `Terrain` makes it: up is positive y. A triangle with no area seen from above
        // (two corners in one place, or all on one line in the plan) shows nothing either way, so it is not counted.
        if (!(normal[t * 9 + 1]! > 0) && planArea(pos, t * 9) > 1e-9)
          down.push(`${m.material === grass ? "grass" : "paving"} ${t}`);
    }
  }
  expect(grassTriangles).toBeGreaterThan(200);
  expect(pavingTriangles).toBeGreaterThan(10);
  expect(down).toEqual([]);
  // The upper side only, with the depth offset kept (roads and far strips rely on it).
  expect(grass.side).toBe(THREE.FrontSide);
  expect(pavings.map((m) => m.side)).toEqual([THREE.FrontSide, THREE.FrontSide, THREE.FrontSide]);
  expect(late.side).toBe(THREE.FrontSide);
  expect(concrete.side).toBe(THREE.DoubleSide);
  expect(grass.polygonOffset).toBe(true);
  expect(grass.polygonOffsetFactor).toBe(1);
});

test("healSeams keeps the winding of every triangle it splits, with a vertex just inside an edge", () => {
  // Up is negative area in (e, z) here, as `Terrain` winds it. A witness 5e-7 m inside the edge v0 -> v1.
  const flatY = (t: number[]) => {
    const [ux, uz, vx, vz] = [t[3]! - t[0]!, t[5]! - t[2]!, t[6]! - t[0]!, t[8]! - t[2]!];
    return uz * vx - ux * vz; // y of (v1 - v0) x (v2 - v0) in three.js's right-handed frame
  };
  const tri = [0, 0, 0, 10, 0, 0, 0, 0, -10];
  expect(flatY(tri)).toBeGreaterThan(0);
  for (const witness of [
    [5, 0, -5e-7],
    [5, 0, 5e-7],
    [5, 0, 0],
  ]) {
    const out = healSeams(tri, witness);
    expect(out.length).toBeGreaterThan(9);
    for (let k = 0; k < out.length; k += 9) expect(flatY(out.slice(k, k + 9))).toBeGreaterThan(0);
  }
});

test("every triangle of the town's rough land faces up over hills, with and without a square's street cut out of it, and its material draws the upper side only", () => {
  // Hills with a steep bank: 20 m nodes, heights in centimetres, a crest every few nodes.
  const cols = 41;
  const v = new Int16Array(cols * cols).map((_, k) => {
    const [i, j] = [k % cols, Math.floor(k / cols)];
    return Math.round(600 * Math.sin(i / 2.5) * Math.cos(j / 3) + 40 * i + (j > 20 ? 900 : 0));
  });
  const land = new TownLand(landMaterial(), 200);
  land.add(3, {
    v: 1,
    id: "land_3",
    e0: 0,
    n0: 0,
    cell_m: 20,
    cols,
    rows: cols,
    unit_m: 0.01,
    data: packNodes(v, cols, cols),
  });
  const mesh = land.group.children[0] as THREE.Mesh;
  const down: number[] = [];
  let checked = 0;
  for (const covered of [[], ["1_1", "2_1"]]) {
    land.cover(covered);
    const pos = mesh.geometry.getAttribute("position");
    const index = mesh.geometry.index!;
    const [a, b, c, normal] = [
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3(),
    ];
    for (let t = 0; t < index.count; t += 3) {
      a.fromBufferAttribute(pos, index.getX(t));
      b.fromBufferAttribute(pos, index.getX(t + 1));
      c.fromBufferAttribute(pos, index.getX(t + 2));
      new THREE.Triangle(a, b, c).getNormal(normal);
      checked++;
      if (!(normal.y > 0)) down.push(t / 3);
    }
  }
  expect(checked).toBeGreaterThan(3000);
  expect(down).toEqual([]);
  // The upper side only, with the depth offset kept (a road laid on it at any distance wins).
  expect(land.group.children[0]).toBe(mesh);
  expect((mesh.material as THREE.Material).side).toBe(THREE.FrontSide);
  expect((mesh.material as THREE.Material).polygonOffset).toBe(true);
});
