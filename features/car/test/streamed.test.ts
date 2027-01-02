// The car mode through a row of streamed squares, with the engine's own near streets: the car is never in a square whose
// street and house walls are not drawn, and it is slowed and stopped at the edge of one that is not ready yet. The town
// is a row of 200 m squares along one straight street, a house in each. Real here: the car mode, the engine's look-ahead
// along the street (`reachAhead`) and the squares it draws as a full street (`NearStreets`, one build at a time). Stood
// in for: a square's build, which takes a set time. The whole thing in a browser, in the streamed invented town, is
// `tests/e2e/car-streamed.test.ts`.
import { expect, test } from "bun:test";
import { NearStreets } from "../../../engine/src/streaming/near";
import { MIN_REACH_MPS, RoadGraph, reachAhead } from "../../../engine/src/streaming/road-prefetch";
import type { Street } from "../../../engine/src/streaming/street";
import type { StreetSite } from "../../../engine/src/streaming/tiles";
import feature from "../src/feature";

const SIZE = 200;
const SQUARES = 16;
/** The street, east along n = 100. */
const ROAD: [number, number][] = [
  [0, 100],
  [SIZE * SQUARES, 100],
];
/** Seconds one square's street takes to build: most of the time between two squares at the top speed (11 s). */
const BUILD_S = 10;
const DT = 1 / 30;

/** What the near squares touch of a tile and of a street's group; the rest of either is the library's and the recipes'. */
const group = () => ({
  visible: true,
  rotation: { x: 0 },
  position: { set() {} },
  updateMatrixWorld() {},
  removeFromParent() {},
  add() {},
});
const site = (k: number): StreetSite =>
  ({
    chunkId: k,
    cell: [k, 0],
    root: group(),
    box: { geometry: { setDrawRange() {} } },
    street: null,
  }) as unknown as StreetSite;

const street = (cell: readonly [number, number]): Street => {
  // A house in the middle of the square, off the street.
  const [e, n] = [(cell[0] + 0.5) * SIZE, 150];
  return {
    cell: [cell[0], cell[1]],
    group: group(),
    solids: [
      {
        id: `h${cell[0]}`,
        ring: [
          [e - 8, n],
          [e + 8, n],
          [e + 8, n + 12],
          [e - 8, n + 12],
          [e - 8, n],
        ],
      },
    ],
    walkways: [],
    pickables: [],
    groundMeshes: [],
    built: [],
    byId: new Map(),
    dispose() {},
  } as unknown as Street;
};

/** Drives the car mode along the street from square 0 and records each frame: where it is and what the engine had there. */
async function drive(builds: boolean) {
  const sites = Array.from({ length: SQUARES }, (_, k) => site(k));
  const due: { at: number; done(): void }[] = [];
  let now = 0;
  const near = new NearStreets({
    sites: () => sites,
    build: (cell) =>
      new Promise((resolve) => {
        due.push({ at: now + BUILD_S, done: () => resolve(street(cell)) });
      }),
    size: SIZE,
    originH: 0,
    // The row is all there is: a cell off it holds nothing.
    empty: (cell) => cell[1] !== 0 || cell[0] < 0 || cell[0] >= SQUARES,
  });
  // The first squares are in already, as after the opening view.
  for (const k of [0, 1, 2, 3]) sites[k]!.street = street([k, 0]);
  const graph = new RoadGraph([ROAD]);
  const camera = {
    fov: 60,
    position: { set() {} },
    lookAt() {},
    updateProjectionMatrix() {},
  };
  let pose = { e: 5, n: 100, yaw: Math.PI / 2, speedMps: 0 };
  const ctx = {
    camera,
    scene: { add() {}, remove() {} },
    input: {
      look: () => [0, 0],
      held: (k: string) => k === "gas",
      taps: () => [],
      setPads() {},
    },
    modes: { leave() {} },
    query: {
      groundHeight: () => 0,
      // The walls the viewer makes are those of the streets drawn now.
      inside: (e: number, n: number) =>
        near
          .streets()
          .flatMap((s) => s.solids)
          .some((s) => e >= s.ring[0]![0] && e <= s.ring[1]![0] && n >= s.ring[0]![1] && n <= s.ring[2]![1]),
      inArea: () => true,
      waterHeightAt: () => null,
      blocks: () => false,
      move: (e: number, n: number, de: number, dn: number) => [e + de, n + dn],
      nearestRoadPoint: () => ({ e: 5, n: 100, bearing_deg: 90, name: "" }),
    },
    map: {
      revision: () => 0,
      shapes: () => ({ roads: [{ line: ROAD, width: 12 }], buildings: [], water: [] }),
      // What the page does: the reach along the street is the squares drawn as a full street, with the streets round the car.
      lookAhead: (r: { e: number; n: number; headingRad: number; speedMps: number } | null) => {
        pose = r ? { ...pose, ...r, yaw: r.headingRad } : pose;
        if (!builds || !r) return;
        const reach = reachAhead(
          graph,
          [r.e, r.n],
          [Math.sin(r.headingRad), Math.cos(r.headingRad)],
          Math.max(Math.abs(r.speedMps), MIN_REACH_MPS.drive),
        );
        near.setAhead(reach.sort((a, b) => Math.abs(a[0] - r.e) - Math.abs(b[0] - r.e)));
      },
      streetIn: (e: number, n: number) => near.squareIn(e, n),
      past: () => false,
    },
    ui: { setHint() {}, setAction() {} },
    invalidate() {},
  };
  const inst = (
    feature as never as { setup(c: unknown): { enter(a: unknown): void; update(dt: number): boolean } }
  ).setup(ctx);
  inst.enter({ position: { e: 5, n: 100, u: 0 }, yaw_deg: 90, pitch_deg: 0, roll_deg: 0, vfov_deg: 60 });
  const seen = { unbuilt: 0, frames: 0, top: 0, stopped: 0 };
  while (pose.e < SIZE * (SQUARES - 3) && now < 400) {
    now += DT;
    inst.update(DT);
    for (const d of due.splice(0).filter((x) => x.at > now || (x.done(), false))) due.push(d);
    for (let i = 0; i < 6; i++) await Promise.resolve();
    near.update(pose.e, pose.n, [Math.sin(pose.yaw), Math.cos(pose.yaw)]);
    seen.frames++;
    // The car's middle, and its nose, are in a square with its street and its house walls drawn.
    for (const d of [0, 2.3]) if (!near.squareIn(pose.e + d, pose.n)) seen.unbuilt++;
    seen.top = Math.max(seen.top, pose.speedMps);
  }
  return { ...seen, e: pose.e, now };
}

test("at its top speed the car is never in a square without its street and its house walls, and it reaches the end of the row", async () => {
  const run = await drive(true);
  expect(run.unbuilt).toBe(0);
  expect(run.e).toBeGreaterThanOrEqual(SIZE * (SQUARES - 3));
  // It did reach 40 mph, as the feature's own look-ahead reads it.
  expect(run.top).toBeGreaterThan(0.95 * 40 * 1.467 * 0.3048);
});

test("without the car's reach the squares are built only round it, so it waits at their edges instead of driving in", async () => {
  const withReach = await drive(true);
  const without = await drive(false);
  expect(without.unbuilt).toBe(0);
  // Slower: it waited at the edge of each square for its street, and the look-ahead saved those waits.
  expect(without.now).toBeGreaterThan(withReach.now + 5);
});
