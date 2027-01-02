// A road carried on past the town line adds few triangles to any view: a town's rough and middle levels with and
// without a 500 m highway stretch, drawn the way the streamed town draws them (roads laid on the land).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crsOf, decodeBinary, nodesOf, packLook } from "@opentown/contracts";
import * as THREE from "three";
import { cutGround, readPackGrids } from "../../core/src/publish/ground";
import {
  compilePyramid,
  numericIds,
  type PyramidBlob,
  type PyramidFeature,
} from "../../core/src/publish/lod";
import { HILL_CRS, hardHillAt, hillFrame, writeHillPack } from "../../tests/support/hill";
import { Ground } from "../src/ground";
import { heightfield } from "../src/heightfield";
import { TownLand } from "../src/streaming/land";
import { STREET_GROUND_STEP_LOW_M } from "../src/streaming/street";
import { trianglesOf } from "../src/streaming/tile-triangles";
import { squareOfPiece, TownTilesPlugin, VersionTable } from "../src/streaming/tiles";

const LOOK = packLook({
  roof: "gable",
  ridge_deg: 90,
  wall: [200, 60, 50],
  roofColor: [96, 96, 64],
  guessed: false,
});

/** A built superchunk: 20 x 20 houses on 25 m x 30 m lots, and a street along each row. */
function town(far: boolean): PyramidFeature[] {
  const out: PyramidFeature[] = [];
  for (let i = 0; i < 20; i++)
    for (let j = 0; j < 20; j++) {
      const [e, n] = [10 + i * 25, 10 + j * 30];
      out.push({
        id: `h-${i}-${j}`,
        cls: "building",
        facade: { floors: 2, ...LOOK },
        states: [
          {
            born_seq: 0,
            parts: [
              [
                [e, n],
                [e + 12, n],
                [e + 12, n + 10],
                [e, n + 10],
              ],
            ],
            z: 20,
            top: 27,
          },
        ],
      });
    }
  for (let j = 0; j < 20; j++)
    out.push({
      id: `street-${j}`,
      cls: "road",
      facade: { uv_cm: 700 },
      states: [
        {
          born_seq: 0,
          parts: [
            [
              [0, 25 + j * 30],
              [500, 25 + j * 30],
            ],
          ],
          z: 20,
          ...(far && j === 10
            ? {
                far: [
                  [
                    [500.01, 25 + j * 30],
                    [800, 40 + j * 30],
                    [1000, 40 + j * 30],
                  ] as [number, number][],
                ],
              }
            : {}),
        },
      ],
    });
  return out;
}

const trianglesIn = (far: boolean): number => {
  const features = town(far);
  const blobs = compilePyramid({
    features,
    groundAt: () => 20,
    ids: numericIds(features.map((f) => f.id)),
    epochStarts: [],
  });
  let n = 0;
  for (const b of blobs.filter((x) => x.role === "lod1" || x.role === "lod2" || x.role === "far"))
    n += trianglesOf(decodeBinary(b.bytes), { landAt: () => 20 }).tris.position.length / 9;
  return n;
};

test("a highway stretch past the town line adds at most 2% to the triangles of the rough and middle levels", () => {
  const [without, withFar] = [trianglesIn(false), trianglesIn(true)];
  expect(withFar).toBeGreaterThan(without);
  expect(withFar / without - 1).toBeLessThanOrEqual(0.02);
});

// The road past the town line lies on the ground drawn in its square: a scan's hill with a bank, 200 m squares.
const P = hillFrame();
const xy = crsOf(HILL_CRS);
const hillGround = (e: number, n: number) => {
  const [lon, lat] = P.toLonLat(e, n, 0);
  const [x, y] = xy(lon, lat);
  return hardHillAt(x, y);
};
let dir: string;
let drawn: (e: number, n: number) => number;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "opentown-far-"));
  writeHillPack(dir, hardHillAt);
  const ids = [-1, 0].flatMap((i) => [-1, 0].map((j) => `${i}_${j}`));
  const out = cutGround({ chunkSize: 200, ids, P, originH: 0, grids: readPackGrids(dir) })!;
  const ground = new Ground({
    base: heightfield(
      [...out.chunks.values()].map((c) => nodesOf(c)),
      200,
    ),
  });
  drawn = (e, n) => ground.height(e, n);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A 9 m road whose town part ends at the town line and whose far stretch goes on, all inside square -1_-1 unless `to` says. */
function scene(line: [number, number], to: [number, number]) {
  const feature: PyramidFeature = {
    id: "road-1",
    cls: "road",
    facade: { uv_cm: 900 },
    states: [
      {
        born_seq: 0,
        parts: [
          [
            [line[0] === -100 ? -10 : line[0], line[0] === -100 ? line[1] : -20],
            [line[0], line[1]],
          ],
        ],
        z: 20,
        far: [
          [
            [line[0] + (line[0] === -100 ? -0.01 : 0), line[1] + (line[0] === -100 ? 0 : -0.01)],
            [to[0], to[1]],
          ],
        ],
      },
    ],
  };
  const blobs = compilePyramid({
    features: [feature],
    groundAt: hillGround,
    land: { originH: 0 },
    ids: numericIds([feature.id]),
    epochStarts: [],
  });
  const land = new TownLand(new THREE.MeshBasicMaterial(), 200);
  for (const b of blobs.filter((x) => x.role === "land"))
    land.add(b.superchunk_id, JSON.parse(new TextDecoder().decode(b.bytes)));
  const far = blobs.find((b: PyramidBlob) => b.role === "far")!;
  return { far, landAt: (e: number, n: number) => land.height(e, n) };
}
/** South along e = -50 with the line mid-square; the same with the line nearer the top; along the bank with the line at e = -100. */
const SCENES = {
  "south, line at n = -90": () => scene([-50, -90], [-50, -190]),
  "south, line at n = -60": () => scene([-50, -60], [-50, -190]),
  "along the bank, line at e = -100": () => scene([-100, -94], [-190, -94]),
};

function plugin(landAt: (e: number, n: number) => number | null) {
  return new TownTilesPlugin({
    material: () => new THREE.MeshBasicMaterial(),
    versions: new VersionTable(),
    landAt,
  });
}
const arrive = async (pl: TownTilesPlugin, far: PyramidBlob) =>
  (await pl.parseToMesh(
    far.bytes.slice().buffer as ArrayBuffer,
    { extras: { far: true } },
    "bin",
  )) as THREE.Group;

/** The triangles a group draws, each as its three corners east, north, up (the mesh's own offset added), index-empty ones left out. */
function drawnTriangles(root: THREE.Object3D): number[][][] {
  const out: number[][][] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const pos = m.geometry.getAttribute("position");
    const index = m.geometry.index;
    const count = (index ? index.count : pos.count) / 3;
    for (let t = 0; t < count; t++) {
      const ids = [0, 1, 2].map((k) => (index ? index.getX(t * 3 + k) : t * 3 + k));
      if (ids[0] === ids[1] && ids[1] === ids[2]) continue;
      out.push(
        ids.map((i) => [pos.getX(i) + m.position.x, pos.getY(i) + m.position.y, pos.getZ(i) + m.position.z]),
      );
    }
  });
  return out;
}
/** Heights of every drawn triangle over a point. */
function heightsAt(tris: number[][][], e: number, n: number): number[] {
  const zs: number[] = [];
  for (const [a, b, c] of tris as [number[], number[], number[]][]) {
    const d = (b[1]! - c[1]!) * (a[0]! - c[0]!) + (c[0]! - b[0]!) * (a[1]! - c[1]!);
    const u = ((b[1]! - c[1]!) * (e - c[0]!) + (c[0]! - b[0]!) * (n - c[1]!)) / d;
    const v = ((c[1]! - a[1]!) * (e - c[0]!) + (a[0]! - c[0]!) * (n - c[1]!)) / d;
    if (u >= 0 && v >= 0 && u + v <= 1) zs.push(u * a[2]! + v * b[2]! + (1 - u - v) * c[2]!);
  }
  return zs;
}

/** Walks the far stretch every metre along its middle and both edges; what it finds over the drawn ground, and the step at the line. */
function measure(tris: number[][][], line: [number, number], to: [number, number]) {
  const len = Math.hypot(to[0] - line[0], to[1] - line[1]);
  const [dx, dy] = [(to[0] - line[0]) / len, (to[1] - line[1]) / len];
  let [lowest, highest, times] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1];
  for (let s = 0.02; s < len - 0.5; s++)
    for (const side of [-4.4, 0.003, 4.4]) {
      const [e, n] = [line[0] + dx * s - dy * side, line[1] + dy * s + dx * side];
      const zs = heightsAt(tris, e, n);
      times = Math.max(times, zs.length);
      for (const z of zs) {
        lowest = Math.min(lowest, z - drawn(e, n));
        highest = Math.max(highest, z - drawn(e, n));
      }
    }
  // The town's own road lies 1 to 2 cm over the ground; the far strip at the line is compared with it.
  const at = heightsAt(tris, line[0] + dx * 0.02, line[1] + dy * 0.02);
  const step = Math.abs((at[0] ?? Number.NaN) - (drawn(line[0], line[1]) + 0.015));
  return { lowest, highest, times, step };
}
const LINES: Record<string, { line: [number, number]; to: [number, number] }> = {
  "south, line at n = -90": { line: [-50, -90], to: [-50, -190] },
  "south, line at n = -60": { line: [-50, -60], to: [-50, -190] },
  "along the bank, line at e = -100": { line: [-100, -94], to: [-190, -94] },
};

for (const [name, make] of Object.entries(SCENES)) {
  test(`a far road ${name} lies just over the ground drawn there, steps under 25 cm at the line, once; on the coarse land it does not`, async () => {
    const { line, to } = LINES[name]!;
    const { far, landAt } = make();
    const pl = plugin(landAt);
    const root = await arrive(pl, far);
    const unseated = measure(drawnTriangles(root), line, to);
    pl.seatFar(new Map([["-1_-1", (e, n) => drawn(e, n)]]));
    const seated = measure(drawnTriangles(root), line, to);
    expect(seated.lowest).toBeGreaterThanOrEqual(0.02);
    expect(seated.highest).toBeLessThanOrEqual(0.35);
    expect(seated.step).toBeLessThan(0.25);
    expect(seated.times).toBe(1);
    // The same checks fail on the coarse land: the strip sinks under the ground or floats over it.
    expect(unseated.lowest < 0.02 || unseated.highest > 0.35 || unseated.step >= 0.25).toBe(true);
  });
}

test("a whole view at the town line, its near square's ground counted, rises by at most 2% with the far road seated in it", async () => {
  // What a view there always draws: the town's rough or middle levels and, as a square is seated only when its street is
  // drawn, that square's ground, in the phone's coarser cells. Its houses, curbs and trees are left out, so a real view rises by less than this.
  const ground = new Ground({ base: drawn });
  const near = ground.mesh([-200, -200], [0, 0], STREET_GROUND_STEP_LOW_M).ground.length / 9;
  const [without, withFar] = [trianglesIn(false), trianglesIn(true)];
  const base = without + near;
  for (const [name, make] of Object.entries(SCENES)) {
    const { far, landAt } = make();
    const pl = plugin(landAt);
    const root = await arrive(pl, far);
    const coarse = drawnTriangles(root).length;
    pl.seatFar(new Map([["-1_-1", (e, n) => drawn(e, n)]]));
    const seated = drawnTriangles(root).length;
    // The far stretch of the town's own levels, this square's part of it drawn on the near ground.
    const rise = (withFar - without + seated - coarse) / base;
    console.log(
      `view at the line, ${name}: ${base} triangles (${near} near ground), strip ${coarse} coarse, ${seated} seated, +${(rise * 100).toFixed(2)}%`,
    );
    expect(rise).toBeLessThanOrEqual(0.02);
  }
});

const lineOf = (name: string) => LINES[name]!;
const GROUNDS = new Map([["-1_-1", (e: number, n: number) => drawn(e, n)]]);
const indexOf = (root: THREE.Group) => (root.children[0] as THREE.Mesh).geometry.index!;

test("when the street is let go the coarse strip is back exactly as it was and the fine strip is freed; another street gets a new strip", async () => {
  const { far, landAt } = SCENES["south, line at n = -90"]!();
  const pl = plugin(landAt);
  const root = await arrive(pl, far);
  const before = Array.from(indexOf(root).array);
  const coarse = drawnTriangles(root);
  pl.seatFar(GROUNDS);
  const strip = root.children[1] as THREE.Mesh;
  expect(root.children).toHaveLength(2);
  expect(Array.from(indexOf(root).array)).not.toEqual(before);
  let freed = 0;
  strip.geometry.addEventListener("dispose", () => freed++);
  // The same street again changes nothing; another street's ground is a new strip on it.
  pl.seatFar(GROUNDS);
  expect(root.children[1]).toBe(strip);
  const lifted = (e: number, n: number) => drawn(e, n) + 3;
  pl.seatFar(new Map([["-1_-1", lifted]]));
  expect(freed).toBe(1);
  expect(root.children).toHaveLength(2);
  expect(root.children[1]).not.toBe(strip);
  expect(heightsAt(drawnTriangles(root), -50, -120)[0]! - drawn(-50, -120)).toBeGreaterThan(3);
  // The street is let go.
  const second = root.children[1] as THREE.Mesh;
  freed = 0;
  second.geometry.addEventListener("dispose", () => freed++);
  pl.seatFar(new Map());
  expect(freed).toBe(1);
  expect(root.children).toHaveLength(1);
  expect(Array.from(indexOf(root).array)).toEqual(before);
  expect(drawnTriangles(root)).toEqual(coarse);
});

test("a tile the library drops frees its fine strips", async () => {
  const { far, landAt } = SCENES["south, line at n = -90"]!();
  const pl = plugin(landAt);
  const root = await arrive(pl, far);
  pl.seatFar(GROUNDS);
  const strip = root.children[1] as THREE.Mesh;
  let freed = 0;
  strip.geometry.addEventListener("dispose", () => freed++);
  pl.disposeTile({ engineData: { scene: root } });
  expect(freed).toBe(1);
  expect(strip.parent).toBeNull();
  // A dropped tile is not seated again.
  pl.seatFar(GROUNDS);
  expect(freed).toBe(1);
});

test("a far tile that arrives after the street is seated too, when the page seats again for it", async () => {
  const { far, landAt } = SCENES["south, line at n = -60"]!();
  const pl = plugin(landAt);
  pl.seatFar(GROUNDS);
  const revision = pl.farRevision;
  const root = await arrive(pl, far);
  expect(pl.farRevision).toBeGreaterThan(revision);
  expect(root.children).toHaveLength(1);
  pl.seatFar(GROUNDS);
  expect(root.children).toHaveLength(2);
  const { line, to } = lineOf("south, line at n = -60");
  const got = measure(drawnTriangles(root), line, to);
  expect(got.lowest).toBeGreaterThanOrEqual(0.02);
  expect(got.highest).toBeLessThanOrEqual(0.35);
});

test("no piece is drawn twice: a square that is seated has its pieces only in the fine strip, and a square that is not keeps them in the coarse one", async () => {
  // A road south along e = -50 across the south edge of square -1_-1 into square -1_-2: one piece in each.
  const { far, landAt } = scene([-50, -90], [-50, -260]);
  const blob = decodeBinary(far.bytes);
  expect(new Set(blob.features.map(squareOfPiece))).toEqual(new Set(["-1_-1", "-1_-2"]));
  const pl = plugin(landAt);
  const root = await arrive(pl, far);
  const all = drawnTriangles(root).length;
  pl.seatFar(GROUNDS);
  const hiddenCount = all - drawnTriangles(root.children[0]!).length;
  const coarse = drawnTriangles(root.children[0]!);
  const fine = drawnTriangles(root.children[1]!);
  // Every coarse triangle left is in the square that is not seated, every fine one in the seated one.
  const middleN = (t: number[][]) => (t[0]![1]! + t[1]![1]! + t[2]![1]!) / 3;
  expect(coarse.length).toBeGreaterThan(0);
  expect(coarse.every((t) => middleN(t) < -199.99)).toBe(true);
  expect(fine.every((t) => middleN(t) > -200.01)).toBe(true);
  // No fine triangle's middle is over a coarse triangle.
  for (const t of fine) {
    const [a, b, c] = t as [number[], number[], number[]];
    const m = [(a[0]! + b[0]! + c[0]!) / 3, (a[1]! + b[1]! + c[1]!) / 3];
    expect(heightsAt(coarse, m[0]!, m[1]!)).toEqual([]);
  }
  // Hiding and showing is all there is: the coarse strip only lost the seated square's triangles.
  expect(all).toBe(coarse.length + hiddenCount);
});
