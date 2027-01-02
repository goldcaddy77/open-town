// A car at its top speed through a streamed town: each square's full street, and the walls of its houses, are in before
// the car reaches the square. The town is a row of 200 m squares along one straight street, a house in each. What is
// real here: the car (their driving, in metres), the engine's look-ahead along the street (`reachAhead`) and the squares
// it draws as a full street (`NearStreets`, one build at a time). What is stood in for: a square's build, which takes a
// set time. The tiles the library is asked for along the reach are held by `engine/test/streaming.test.ts`.
import { expect, test } from "bun:test";
import { NearStreets } from "../../../engine/src/streaming/near";
import { MIN_REACH_MPS, RoadGraph, reachAhead } from "../../../engine/src/streaming/road-prefetch";
import type { Street } from "../../../engine/src/streaming/street";
import type { StreetSite } from "../../../engine/src/streaming/tiles";
import { type Controls, startCar, stepCar, theirWorld } from "../src/drive";

const SIZE = 200;
const SQUARES = 16;
/** The street, east along n = 100. */
const ROAD: [number, number][] = [
  [0, 100],
  [SIZE * SQUARES, 100],
];
/** Seconds one square's street takes to build: most of the time between two squares at the top speed (11 s). */
const BUILD_S = 10;
const DT = 0.1;
const HELD: Controls = { gas: true, brake: false, left: false, right: false };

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

/** Drives the car along the street from square 0 and records, at each square it enters, whether the street and its wall were in. */
async function drive(withLookAhead: boolean) {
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
  });
  // The first squares are in already, as after the opening view.
  for (const k of [0, 1, 2, 3]) sites[k]!.street = street([k, 0]);
  const graph = new RoadGraph([ROAD]);
  const world = theirWorld({
    blocked: () => false,
    groundHeight: () => 0,
    roads: [{ line: ROAD, width: 12 }],
  });
  const car = startCar(5, 100, Math.PI / 2);
  const entered: { square: number; speedMps: number; street: boolean; wall: boolean }[] = [];
  let pose = stepCar(car, HELD, DT, world);
  let square = 0;
  while (pose.e < SIZE * (SQUARES - 1) && now < 200) {
    now += DT;
    pose = stepCar(car, HELD, DT, world);
    // What the page does each frame: the streets round the camera, and with the car's reach, the ones ahead of it.
    if (withLookAhead) {
      const reach = reachAhead(
        graph,
        [pose.e, pose.n],
        [Math.sin(pose.yaw), Math.cos(pose.yaw)],
        Math.max(pose.speedMps, MIN_REACH_MPS.drive),
      );
      near.setAhead(reach.sort((a, b) => Math.abs(a[0] - pose.e) - Math.abs(b[0] - pose.e)));
    }
    for (const d of due.splice(0).filter((x) => x.at > now || (x.done(), false))) due.push(d);
    for (let i = 0; i < 6; i++) await Promise.resolve();
    near.update(pose.e, pose.n, [Math.sin(pose.yaw), Math.cos(pose.yaw)]);
    const now_ = Math.floor(pose.e / SIZE);
    if (now_ !== square) {
      square = now_;
      // The walls the viewer makes are those of the streets drawn now.
      const walls = near.streets().flatMap((s) => s.solids.map((x) => x.id));
      entered.push({
        square,
        speedMps: pose.speedMps,
        street: near.streets().some((s) => s.cell[0] === square),
        wall: walls.includes(`h${square}`),
      });
    }
  }
  return entered;
}

test("at its top speed every square has its full street and its house walls in before the car reaches it", async () => {
  const entered = await drive(true);
  const fast = entered.filter((x) => x.square >= 5);
  expect(fast.length).toBeGreaterThanOrEqual(8);
  // It is at its top speed there: 40 mph, as the feature's own look-ahead test reads it.
  for (const x of fast) expect(x.speedMps).toBeGreaterThan(0.95 * 40 * 1.467 * 0.3048);
  expect(fast.filter((x) => !x.street || !x.wall)).toEqual([]);
});

test("without the car's reach the same drive meets a square whose street is not there yet", async () => {
  const entered = await drive(false);
  expect(entered.filter((x) => x.square >= 5 && (!x.street || !x.wall)).length).toBeGreaterThan(0);
});
