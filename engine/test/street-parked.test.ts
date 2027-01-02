// Parked cars in a streamed town: each square draws the cars that stand inside it, planned on the whole roads and clear of
// what the squares round it hold (a driveway, a tree), and every square's cars are one set with one limit and one draw for
// each kind of body.
import { expect, test } from "bun:test";
import {
  type ChunkFeature,
  type ChunkIndex,
  packNodes,
  projector,
  type ReleaseManifest,
} from "@opentown/contracts";
import * as THREE from "three";
import { rectHitsCircle } from "../src/parked";
import { loadTheirCars, ParkedFleet, parkedCarsIn } from "../src/render/parked-cars";
import { buildStreet, type StreetFiles, type StreetLook } from "../src/streaming/street";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const at = (e: number, n: number) => frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const theirs = await loadTheirCars();

const manifest = {
  chunk_size_m: 200,
  frame: { origin: { lon: 12, lat: 48, h_m: 0 } },
  settings: { "parked.fill": 1 },
  layers: [
    {
      key: "roads",
      title: "R",
      entity_kind: "road",
      geometry: "line",
      render: { recipe: "ribbon", default_width_m: 9, parked: true },
      inspect: null,
    },
    {
      key: "trees",
      title: "T",
      entity_kind: "tree",
      geometry: "point",
      render: { recipe: "tree" },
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
  ],
} as unknown as ReleaseManifest;

const feature = (id: string, geometry: ChunkFeature["geometry"], props: Record<string, unknown> = {}) =>
  ({ type: "Feature", geometry, properties: { _id: id, _p: {}, ...props } }) as unknown as ChunkFeature;
const road = (id: string, from: [number, number], to: [number, number]) =>
  feature(id, { type: "LineString", coordinates: [at(...from), at(...to)] });
const tree = (id: string, e: number, n: number) =>
  feature(id, { type: "Point", coordinates: at(e, n) }, { "tree.standing": true });
const rect = (e0: number, n0: number, w: number, h: number) =>
  feature(`d${e0}-${n0}`, {
    type: "Polygon",
    coordinates: [[at(e0, n0), at(e0 + w, n0), at(e0 + w, n0 + h), at(e0, n0 + h), at(e0, n0)]],
  });

/** A square's ground file (a node every 10 m) for the heights `land` gives; returns the index entry's reference to it. */
function groundRef(
  id: string,
  i: number,
  j: number,
  land: (e: number, n: number) => number,
  body: Map<string, unknown>,
) {
  const cols = 21;
  const v = new Int16Array(cols * cols);
  for (let b = 0; b < cols; b++)
    for (let a = 0; a < cols; a++)
      v[b * cols + a] = Math.round(land(i * 200 + a * 10, j * 200 + b * 10) / 0.01);
  const url = `blobs/g${id}.json`;
  body.set(`https://t.test/d/${url}`, {
    v: 1,
    id,
    e0: i * 200,
    n0: j * 200,
    cell_m: 10,
    cols,
    rows: cols,
    unit_m: 0.01,
    data: packNodes(v, cols, cols),
  });
  return { url, sha256: "0".repeat(64), bytes: 1, count: 1 };
}

type Cell = { roads?: ChunkFeature[]; trees?: ChunkFeature[]; drives?: ChunkFeature[] };
/** Squares by `i_j`: each layer's features filed under the square that owns them. */
function world(cells: Record<string, Cell>, land?: (e: number, n: number) => number): StreetFiles {
  const index = new Map<string, ChunkIndex[]>();
  const body = new Map<string, unknown>();
  for (let i = -1; i <= 3; i++)
    for (let j = -1; j <= 2; j++) {
      const id = `${i}_${j}`;
      const layers: Record<string, { url: string; sha256: string; bytes: number; count: number }> = {};
      for (const key of ["roads", "trees", "drives"] as const) {
        const list = cells[id]?.[key];
        if (!list) continue;
        const url = `blobs/${id}-${key}.json`;
        layers[key] = { url, sha256: "0".repeat(64), bytes: 1, count: list.length };
        body.set(`https://t.test/d/${url}`, { features: list });
      }
      const ground = land ? groundRef(id, i, j, land, body) : undefined;
      index.set(id, [
        { id, bounds: [0, 0, 0, 0], layers, ...(ground ? { ground } : {}) } as unknown as ChunkIndex,
      ]);
    }
  return {
    manifest,
    frame,
    base: "https://t.test/d/",
    index,
    json: async (u) => {
      if (!body.has(u)) throw new Error(`missing ${u}`);
      return structuredClone(body.get(u));
    },
  };
}

const grass = new THREE.MeshBasicMaterial();
const look = (cars: ParkedFleet, lowPower = false): StreetLook => ({
  materials: {},
  grass,
  concrete: new THREE.MeshBasicMaterial(),
  lowPower,
  dark: false,
  yieldTurn: async () => {},
  cars,
});
const shown = () => true;

/** The cars one square draws, as the square alone puts them, in metres. */
async function carsOf(files: StreetFiles, cell: [number, number]) {
  const fleet = new ParkedFleet();
  await buildStreet(files, look(fleet), cell);
  fleet.sync(shown);
  return parkedCarsIn(theirs, fleet.rows, 1);
}

test("a driveway keeps the strip in front of it clear in a streamed square", async () => {
  const street = [road("street", [10, 100], [190, 100])];
  const before = await carsOf(world({ "0_0": { roads: street } }), [0, 0]);
  // The cars at the drive's mouth, north of the road: the drive runs 98 to 102 east, from 0.1 m beyond the paving.
  const near = (c: { e: number; n: number }) => c.n > 100 && c.n < 104.5 && Math.abs(c.e - 100) < 9;
  expect(before.filter(near).length).toBeGreaterThan(0);
  const drive = rect(98, 104.6, 4, 12);
  const after = await carsOf(world({ "0_0": { roads: street, drives: [drive] } }), [0, 0]);
  expect(after.filter(near)).toEqual([]);
  // The rest of the row stands as before.
  expect(after.length).toBeGreaterThan(before.length - 5);
});

test("a tree in the square beside keeps off the cars that reach the edge, and a car stands in one square only", async () => {
  const street = [road("street", [13.4, 100], [393.4, 100])];
  const clean = world({ "0_0": { roads: street } });
  const plain = await carsOf(clean, [0, 0]);
  // Every car stands inside this square; the road runs on into the next one, which draws the rest.
  expect(plain.every((c) => c.e >= 0 && c.e < 200)).toBe(true);
  const last = plain.filter((c) => c.n > 100).sort((a, b) => b.e - a.e)[0]!;
  expect(last.e).toBeGreaterThan(190);
  const planted = tree("edge", 200.5, 103.1);
  const withTree = await carsOf(world({ "0_0": { roads: street }, "1_0": { trees: [planted] } }), [0, 0]);
  const at2 = (c: { e: number; n: number }) => Math.hypot(c.e - 200.5, c.n - 103.1) < 5;
  expect(plain.filter(at2).length).toBeGreaterThan(0);
  expect(withTree.filter(at2)).toEqual([]);
  // The square the tree stands in draws its own cars clear of it too, and the two squares' cars are one set.
  const next = await carsOf(world({ "0_0": { roads: street }, "1_0": { trees: [planted] } }), [1, 0]);
  expect(next.every((c) => c.e >= 200 && c.e < 400)).toBe(true);
  for (const c of [...withTree, ...next])
    expect(
      rectHitsCircle(
        { x: c.e, y: c.n, dx: c.dx, dy: c.dy, hl: c.lengthM / 2, hw: c.widthM / 2 },
        [200.5, 103.1],
        0.9,
      ),
    ).toBe(false);
  expect(new Set([...withTree, ...next].map((c) => `${c.e.toFixed(1)},${c.n.toFixed(1)}`)).size).toBe(
    withTree.length + next.length,
  );
});

test("four squares on a phone draw at most 22 cars, one draw for each kind of body", async () => {
  const cells: Record<string, Cell> = {};
  for (const [i, j] of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ] as const)
    cells[`${i}_${j}`] = {
      roads: [
        road(
          `ew${i}${j}`,
          [i * 200 + 10, j * 200 + (j ? 15 : 185)],
          [i * 200 + 190, j * 200 + (j ? 15 : 185)],
        ),
        road(
          `ns${i}${j}`,
          [i * 200 + (i ? 15 : 185), j * 200 + 10],
          [i * 200 + (i ? 15 : 185), j * 200 + 190],
        ),
      ],
    };
  const files = world(cells);
  const fleet = new ParkedFleet();
  for (const cell of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ] as const)
    await buildStreet(files, look(fleet, true), cell);
  expect(fleet.sync(shown)).toBe(true);
  // One set for the page: one group of cars, not one for each square.
  expect(fleet.root.children).toHaveLength(1);
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(200, 1.6, -200);
  camera.updateMatrixWorld();
  expect(fleet.refresh(camera)).toBe(true);
  const group = fleet.root.children[0]!.children[0]!;
  const meshes = group.children.filter(
    (c): c is THREE.InstancedMesh => (c as THREE.InstancedMesh).isInstancedMesh,
  );
  const bodies = meshes.filter((m) => !m.name.includes("contact shade"));
  expect(bodies.reduce((n, m) => n + m.count, 0)).toBe(22);
  expect(meshes.filter((m) => m.count > 0).length).toBeLessThanOrEqual(8 + 1);
  expect(meshes.find((m) => m.name.includes("contact shade"))!.count).toBe(22);
});

test("a square taken away takes its cars with it, and twice is no harm", async () => {
  const files = world({ "0_0": { roads: [road("street", [10, 100], [190, 100])] } });
  const fleet = new ParkedFleet();
  const street = await buildStreet(files, look(fleet), [0, 0]);
  fleet.sync(shown);
  expect(fleet.rows.length).toBeGreaterThan(0);
  street.dispose();
  street.dispose();
  expect(fleet.sync(shown)).toBe(true);
  expect(fleet.rows).toEqual([]);
  expect(fleet.drawn).toBeNull();
});

/** Where each drawn car stands, metres: east, north and height of its wheels. */
function drawnCars(fleet: ParkedFleet) {
  const out: { e: number; n: number; h: number }[] = [];
  const group = fleet.root.children[0]!.children[0]!;
  const m = new THREE.Matrix4();
  for (const mesh of group.children as THREE.InstancedMesh[]) {
    if (!mesh.isInstancedMesh || mesh.name.includes("contact shade")) continue;
    for (let k = 0; k < mesh.count; k++) {
      mesh.getMatrixAt(k, m);
      const p = new THREE.Vector3().setFromMatrixPosition(m).multiplyScalar(0.3048);
      out.push({ e: p.x, n: -p.z, h: p.y });
    }
  }
  return out;
}

for (const order of ["forward", "reverse"] as const)
  test(`every car stands on its road on a slope across three squares, built ${order}`, async () => {
    const land = (e: number) => 10 + 0.05 * e;
    const files = world(
      {
        "0_0": { roads: [road("a", [10, 100], [190, 100])] },
        "1_0": { roads: [road("b", [210, 100], [390, 100])] },
        "2_0": { roads: [road("c", [410, 100], [590, 100])] },
      },
      land,
    );
    const fleet = new ParkedFleet();
    const cells: [number, number][] = [
      [0, 0],
      [1, 0],
      [2, 0],
    ];
    for (const cell of order === "forward" ? cells : [...cells].reverse())
      await buildStreet(files, look(fleet), cell);
    fleet.sync(shown);
    let checked = 0;
    for (const x of [100, 300, 500]) {
      const camera = new THREE.PerspectiveCamera();
      camera.position.set(x, 1.6, -100);
      camera.updateMatrixWorld();
      fleet.refresh(camera);
      for (const c of drawnCars(fleet)) {
        // The road lies within a few centimetres of the land; a car from the wrong square is metres off.
        expect(Math.abs(c.h - land(c.e)), `a car at ${c.e.toFixed(1)}`).toBeLessThan(0.4);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(60);
  });
