// Ground pieces meet without a crack: on a sloping, noisy square with a street, its cross street (a corner), a
// driveway and a walk, every point on a side two pieces of ground share is on both, inside the square and between two
// squares, at both lawn steps. A vertex of one triangle on the edge of another that does not hold it is a hairline a
// phone shows as a dotted white line at 3 screen pixels to a point.
import { describe, expect, test } from "bun:test";
import {
  type ChunkFeature,
  type ChunkIndex,
  packNodes,
  projector,
  type ReleaseManifest,
} from "@opentown/contracts";
import * as THREE from "three";
import { Ground, type Pt } from "../src/ground";
import { roadWays } from "../src/recipes/ribbon";
import { TownLand } from "../src/streaming/land";
import { buildStreet, type StreetFiles, type StreetLook } from "../src/streaming/street";
import { Terrain } from "../src/terrain";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const at = (e: number, n: number) => frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];

const manifest = {
  chunk_size_m: 200,
  frame: { origin: { lon: 12, lat: 48, h_m: 0 } },
  settings: {},
  layers: [
    {
      key: "roads",
      title: "R",
      entity_kind: "road",
      geometry: "line",
      render: { recipe: "ribbon", default_width_m: 7 },
      inspect: null,
    },
    {
      key: "drives",
      title: "D",
      entity_kind: "driveway",
      geometry: "polygon",
      render: { recipe: "surface", color: "#999999" },
      inspect: null,
    },
    {
      key: "walks",
      title: "W",
      entity_kind: "walk",
      geometry: "polygon",
      render: { recipe: "surface", color: "#aaaaaa" },
      inspect: null,
    },
    {
      key: "lakes",
      title: "L",
      entity_kind: "water",
      geometry: "polygon",
      render: { recipe: "surface", look: "water" },
      inspect: null,
    },
  ],
} as unknown as ReleaseManifest;

const feature = (id: string, geometry: ChunkFeature["geometry"], props: Record<string, unknown>) =>
  ({ type: "Feature", geometry, properties: { _id: id, _p: {}, ...props } }) as unknown as ChunkFeature;
const rect = (e0: number, n0: number, w: number, h: number): ChunkFeature["geometry"] => ({
  type: "Polygon",
  coordinates: [[at(e0, n0), at(e0 + w, n0), at(e0 + w, n0 + h), at(e0, n0 + h), at(e0, n0)]],
});

const nodeNoise = (i: number, j: number) => {
  const x = Math.sin(i * 12.9898 + j * 78.233) * 43758.5453;
  return 0.04 * (2 * (x - Math.floor(x)) - 1);
};
/** Sloping land with 4 cm of repeatable noise on the scan's 10 m lattice. */
const land = (e: number, n: number) => {
  const [i, j] = [Math.floor(e / 10), Math.floor(n / 10)];
  const [u, v] = [e / 10 - i, n / 10 - j];
  const noise =
    nodeNoise(i, j) * (1 - u) * (1 - v) +
    nodeNoise(i + 1, j) * u * (1 - v) +
    nodeNoise(i, j + 1) * (1 - u) * v +
    nodeNoise(i + 1, j + 1) * u * v;
  return 2 + 0.05 * (e - 100) + 0.07 * (n - 100) + 0.4 * Math.sin(e / 7) + noise;
};

const ROAD_N = 100;
const roads = [
  feature(
    "street",
    { type: "LineString", coordinates: [at(10, ROAD_N), at(290, ROAD_N)] },
    { "road.surface_width_m": 7, "road.sidewalk_left_m": 2, "road.sidewalk_right_m": 2 },
  ),
  feature(
    "cross",
    { type: "LineString", coordinates: [at(83, ROAD_N), at(83, 190)] },
    { "road.surface_width_m": 6, "road.sidewalk_left_m": 2, "road.sidewalk_right_m": 2 },
  ),
  // A street that ends on a line between pieces, one that crosses them slanted, and one that runs along one.
  feature(
    "stub",
    { type: "LineString", coordinates: [at(140, ROAD_N), at(140, 120)] },
    { "road.surface_width_m": 5, "road.sidewalk_left_m": 1.5, "road.sidewalk_right_m": 1.5 },
  ),
  feature(
    "slant",
    { type: "LineString", coordinates: [at(20, 20), at(150, 75)] },
    { "road.surface_width_m": 5, "road.sidewalk_left_m": 1.5, "road.sidewalk_right_m": 1.5 },
  ),
  feature(
    "along",
    { type: "LineString", coordinates: [at(120, 130), at(120, 180)] },
    { "road.surface_width_m": 5, "road.sidewalk_left_m": 1.5, "road.sidewalk_right_m": 1.5 },
  ),
];
// A driveway and a walk that reach the sidewalk, and a drive that runs over the square's east edge.
const drives = [
  feature("drive", rect(60, ROAD_N + 3, 3, 17), {}),
  feature("across", rect(197.5, ROAD_N + 6, 3.5, 14), {}),
];
const walks = [
  feature("walk", rect(70, ROAD_N + 3, 1.2, 17), {}),
  // A walk that runs along the driveway's east side, across the edge between two pieces: no lawn between the two.
  feature("beside", rect(63, ROAD_N + 6, 1.5, 30), {}),
];

// A lake whose shore crosses the lattice (10 m) and the pieces' lines (40 m) at no round number.
const LAKE_LEVEL_M = land(97.3, 143.9);
const lake = feature(
  "lake",
  {
    type: "Polygon",
    coordinates: [
      Array.from({ length: 11 }, (_, k) => {
        const a = (k % 10) * ((2 * Math.PI) / 10);
        return at(97.3 + 23.7 * Math.cos(a) * (1 + 0.15 * Math.sin(3 * a)), 143.9 + 19.1 * Math.sin(a));
      }),
    ],
  },
  { "water.level_m": LAKE_LEVEL_M },
);

function world(paved = true, withLake = false) {
  const url = (name: string) => `blobs/${name}.json`;
  const ref = (name: string) => ({ url: url(name), sha256: "0".repeat(64), bytes: 1, count: 1 });
  const groundFile = (i: number, j: number) => {
    const cols = 21;
    const v = new Int16Array(cols * cols);
    for (let b = 0; b < cols; b++)
      for (let a = 0; a < cols; a++)
        v[b * cols + a] = Math.round(land(i * 200 + a * 10, j * 200 + b * 10) / 0.01);
    return {
      v: 1,
      id: `${i}_${j}`,
      e0: i * 200,
      n0: j * 200,
      cell_m: 10,
      cols,
      rows: cols,
      unit_m: 0.01,
      data: packNodes(v, cols, cols),
    };
  };
  const index = new Map<string, ChunkIndex[]>();
  const body = new Map<string, unknown>();
  for (let i = -1; i <= 2; i++)
    for (let j = -1; j <= 1; j++) {
      const own = i === 0 && j === 0;
      index.set(`${i}_${j}`, [
        {
          id: `${i}_${j}`,
          bounds: [0, 0, 0, 0],
          layers: own ? { roads: ref("r"), drives: ref("d"), walks: ref("w"), lakes: ref("l") } : {},
          ground: ref(`g${i}_${j}`),
        } as ChunkIndex,
      ]);
      body.set(`https://t.test/d/${url(`g${i}_${j}`)}`, groundFile(i, j));
    }
  body.set(`https://t.test/d/${url("r")}`, { features: roads });
  body.set(`https://t.test/d/${url("d")}`, { features: paved ? drives : [] });
  body.set(`https://t.test/d/${url("w")}`, { features: paved ? walks : [] });
  body.set(`https://t.test/d/${url("l")}`, { features: withLake ? [lake] : [] });
  const files: StreetFiles = {
    manifest,
    frame,
    base: "https://t.test/d/",
    index,
    json: async (u) => {
      if (!body.has(u)) throw new Error(`missing ${u}`);
      return structuredClone(body.get(u));
    },
  };
  return files;
}

const grass = new THREE.MeshBasicMaterial();
const look = (lowPower: boolean): StreetLook => ({
  materials: {},
  grass,
  concrete: new THREE.MeshBasicMaterial(),
  lowPower,
  dark: false,
  yieldTurn: async () => {},
});

type V3 = [number, number, number];
/** The triangles of the ground a square draws: the lawn, the paving sheets and the cut floors (not the recipes' own meshes). */
async function groundOf(
  cell: [number, number],
  lowPower: boolean,
  paved = true,
  withLake = false,
): Promise<V3[][]> {
  const street = await buildStreet(world(paved, withLake), look(lowPower), cell);
  const out: V3[][] = [];
  const keep = new Set<THREE.Mesh>([
    ...street.groundMeshes,
    ...street.pickables.filter((p) => p.layer.entity_kind !== "road").map((p) => p.mesh),
  ]);
  street.group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !keep.has(m)) return;
    const a = m.geometry.getAttribute("position");
    for (let k = 0; k + 2 < a.count; k += 3) {
      const t = [0, 1, 2].map((d) => [a.getX(k + d), a.getY(k + d), a.getZ(k + d)] as V3);
      // A triangle on one line draws nothing, so its edges are not edges.
      const twice =
        (t[1]![0] - t[0]![0]) * (t[2]![2] - t[0]![2]) - (t[1]![2] - t[0]![2]) * (t[2]![0] - t[0]![0]);
      if (Math.abs(twice) > 1e-7) out.push(t);
    }
  });
  return out;
}

/** Float32 positions: a vertex on an edge is within this of it, metres. */
const ON_M = 2e-4;
const CELL_M = 4;

/**
 * Every place a vertex of one triangle lies on the inside of another triangle's edge (in the plane, and within ON_M
 * in height) without that triangle holding it: a T-junction.
 */
function crackAt(tris: readonly V3[][], within?: (v: V3) => boolean, minGapM = -1): V3[] {
  const grid = new Map<string, V3[]>();
  const key = (x: number, z: number) => `${Math.floor(x / CELL_M)},${Math.floor(z / CELL_M)}`;
  for (const t of tris)
    for (const v of t) {
      const k = key(v[0], v[2]);
      const list = grid.get(k);
      if (list) list.push(v);
      else grid.set(k, [v]);
    }
  const found = new Map<string, V3>();
  for (const t of tris)
    for (let i = 0; i < 3; i++) {
      const [a, b] = [t[i]!, t[(i + 1) % 3]!];
      const [ex, ez] = [b[0] - a[0], b[2] - a[2]];
      const len2 = ex * ex + ez * ez;
      if (len2 < 1e-12) continue;
      for (
        let cx = Math.floor((Math.min(a[0], b[0]) - 0.01) / CELL_M);
        cx <= Math.floor((Math.max(a[0], b[0]) + 0.01) / CELL_M);
        cx++
      )
        for (
          let cz = Math.floor((Math.min(a[2], b[2]) - 0.01) / CELL_M);
          cz <= Math.floor((Math.max(a[2], b[2]) + 0.01) / CELL_M);
          cz++
        )
          for (const v of grid.get(`${cx},${cz}`) ?? []) {
            const s = ((v[0] - a[0]) * ex + (v[2] - a[2]) * ez) / len2;
            const len = Math.sqrt(len2);
            if (s * len < 1e-3 || (1 - s) * len < 1e-3 || s <= 0 || s >= 1) continue;
            if (Math.hypot(a[0] + ex * s - v[0], a[2] + ez * s - v[2]) > ON_M) continue;
            // Not a vertex the triangle itself has.
            if (t.some((p) => Math.hypot(p[0] - v[0], p[2] - v[2]) < ON_M)) continue;
            if (within && !within(v)) continue;
            if (Math.abs(a[1] + (b[1] - a[1]) * s - v[1]) <= minGapM) continue;
            found.set(`${v[0].toFixed(3)},${v[2].toFixed(3)}`, v);
          }
    }
  return [...found.values()];
}

const rectRing = (e: number, n: number, w: number, h: number): Pt[] => [
  [e, n],
  [e + w, n],
  [e + w, n + h],
  [e, n + h],
];

const describeCracks = (c: readonly V3[]) =>
  c.slice(0, 8).map((v) => `${v[0].toFixed(3)},${(-v[2]).toFixed(3)},${v[1].toFixed(3)}`);

describe("ground pieces of one square meet without a crack", () => {
  for (const lowPower of [false, true])
    test(`at a lawn step of ${lowPower ? 6 : 4} m no vertex lies on an edge that does not hold it`, async () => {
      const tris = await groundOf([0, 0], lowPower);
      expect(tris.length).toBeGreaterThan(1000);
      expect(describeCracks(crackAt(tris))).toEqual([]);
    });
  test("a square with no paving at all has none on the lines its pieces meet on", async () => {
    const tris = await groundOf([0, 0], false, false);
    // On the lines the pieces meet on (every 10 lattice cells): a lawn cell cut by a hole away from them is as it was.
    const onPieceLine = (v: V3) => [v[0], -v[2]].some((c) => Math.abs(c / 40 - Math.round(c / 40)) < 1e-6);
    expect(describeCracks(crackAt(tris, onPieceLine))).toEqual([]);
  });
  test("a lake whose shore crosses the lattice anywhere leaves no point more than 5 mm off another triangle's edge", async () => {
    const tris = await groundOf([0, 0], false, false, true);
    // Ground under the water is hidden by it (the shore steps down by design); only a point in the open can show the sky.
    const near = (v: V3) => Math.hypot(v[0] - 97.3, -v[2] - 143.9) < 40 && v[1] > LAKE_LEVEL_M;
    expect(tris.length).toBeGreaterThan(1000);
    expect(describeCracks(crackAt(tris, near, 0.005))).toEqual([]);
  });
  test("two squares hold the same points on the side they share", async () => {
    const [a, b] = await Promise.all([groundOf([0, 0], false), groundOf([1, 0], false)]);
    const onSide = (tris: V3[][]) => tris.flat().filter((v) => Math.abs(v[0] - 200) < 1e-4);
    const [pa, pb] = [onSide(a), onSide(b)];
    const missing = (from: V3[], into: V3[]) =>
      from
        .filter((v) => !into.some((w) => Math.hypot(v[2] - w[2], v[1] - w[1]) < ON_M))
        .map((v) => `${v[0]},${-v[2]},${v[1]}`);
    expect(pa.length).toBeGreaterThan(20);
    expect([...new Set(missing(pa, pb))].slice(0, 8)).toEqual([]);
    expect([...new Set(missing(pb, pa))].slice(0, 8)).toEqual([]);
  });
});

describe("the near ground and the land beyond it", () => {
  /** The town's coarse land: a 20 m lattice over the squares round the one built, cut from the same hill. */
  async function landBeside(cell: [number, number], lowPower: boolean) {
    const cols = 41;
    const v = new Int16Array(cols * cols);
    for (let b = 0; b < cols; b++)
      for (let a = 0; a < cols; a++) v[b * cols + a] = Math.round(land(-200 + a * 20, -200 + b * 20) / 0.01);
    const townLand = new TownLand(new THREE.MeshBasicMaterial(), 200);
    townLand.add(0, {
      v: 1,
      id: "land",
      e0: -200,
      n0: -200,
      cell_m: 20,
      cols,
      rows: cols,
      unit_m: 0.01,
      data: packNodes(v, cols, cols),
    });
    const street = await buildStreet(world(), look(lowPower), cell);
    townLand.cover([`${cell[0]}_${cell[1]}`], [street]);
    const mesh = townLand.group.children[0] as THREE.Mesh;
    const a = mesh.geometry.getAttribute("position");
    const index = mesh.geometry.getIndex()!;
    const tris: V3[][] = [];
    for (let k = 0; k + 2 < index.count; k += 3)
      tris.push(
        [0, 1, 2].map(
          (d) => [a.getX(index.getX(k + d)), a.getY(index.getX(k + d)), a.getZ(index.getX(k + d))] as V3,
        ),
      );
    const lawn: V3[][] = [];
    for (const m of street.groundMeshes) {
      const p = m.geometry.getAttribute("position");
      for (let k = 0; k + 2 < p.count; k += 3)
        lawn.push([0, 1, 2].map((d) => [p.getX(k + d), p.getY(k + d), p.getZ(k + d)] as V3));
    }
    return { tris, square: lawn };
  }
  /** On the outline of square 0_0: a point on one of its four sides. */
  const onOutline = (v: V3) =>
    [v[0], -v[2]].every((c) => c > -1e-3 && c < 200 + 1e-3) &&
    [v[0], -v[2]].some((c) => Math.abs(c) < 1e-3 || Math.abs(c - 200) < 1e-3);

  for (const lowPower of [false, true])
    test(`at a lawn step of ${lowPower ? 6 : 4} m the land holds the lawn's points on every side they share, and no edge is open`, async () => {
      const { tris, square } = await landBeside([0, 0], lowPower);
      expect(tris.length).toBeGreaterThan(2500);
      expect(describeCracks(crackAt([...tris, ...square], onOutline))).toEqual([]);
      const mine = square.flat().filter(onOutline);
      const theirs = tris.flat().filter(onOutline);
      const missing = (from: V3[], into: V3[]) =>
        from
          .filter((v) => !into.some((w) => Math.hypot(v[0] - w[0], v[2] - w[2], v[1] - w[1]) < ON_M))
          .map((v) => `${v[0]},${-v[2]},${v[1]}`);
      expect(theirs.length).toBeGreaterThan(20);
      expect([...new Set(missing(mine, theirs))].slice(0, 8)).toEqual([]);
      // The land's own nodes (every 20 m) may lie where a road takes the lawn away, so they are not the lawn's to hold.
      const extra = theirs.filter(
        (v) =>
          Math.abs(v[0] / 20 - Math.round(v[0] / 20)) + Math.abs(v[2] / 20 - Math.round(v[2] / 20)) > 1e-6,
      );
      expect([...new Set(missing(extra, mine))].slice(0, 8)).toEqual([]);
    });
});

describe("the ground a walker draws: near pieces and far pieces meet without a crack", () => {
  test("from the yard, fine pieces beside coarse ones hold each other's points, paving and road included", () => {
    const ground = new Ground({
      base: land,
      ways: [...roadWays(roads, { recipe: "ribbon" } as never, frame, land, 0.06).values()],
      pavings: [
        { polygon: rectRing(60, ROAD_N + 3, 3, 17), rank: 0, group: 0, tag: 1 },
        { polygon: rectRing(63, ROAD_N + 6, 1.5, 30), rank: 1, group: 1, tag: 2 },
      ],
    });
    const concrete = new THREE.MeshBasicMaterial();
    const drawn: THREE.Mesh[] = [];
    const terrain = new Terrain(
      new THREE.Scene(),
      ground,
      [0, 0],
      [200, 200],
      new THREE.MeshBasicMaterial(),
      concrete,
      [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()],
      null,
      drawn,
    );
    terrain.update(66, 112, true);
    const tris: V3[][] = [];
    for (const m of drawn) {
      const a = m.geometry.getAttribute("position");
      for (let k = 0; k + 2 < a.count; k += 3) {
        const t = [0, 1, 2].map((d) => [a.getX(k + d), a.getY(k + d), a.getZ(k + d)] as V3);
        const twice =
          (t[1]![0] - t[0]![0]) * (t[2]![2] - t[0]![2]) - (t[1]![2] - t[0]![2]) * (t[2]![0] - t[0]![0]);
        if (Math.abs(twice) > 1e-7) tris.push(t);
      }
    }
    expect(tris.length).toBeGreaterThan(500);
    expect(describeCracks(crackAt(tris))).toEqual([]);
  });
});
