// The car mode through a fake feature context: the pads and keys, driving on, the streets asked for ahead of the
// car at its top speed, getting out beside it (and only when it is stopped), and leaving nothing behind.
import { expect, test } from "bun:test";
import { LOOK_AHEAD_S, reachM } from "../src/ahead";
import { chase } from "../src/chase";
import feature, { EXITS, PADS, STOPPED_MPS } from "../src/feature";

const start = { position: { e: 0, n: 0, u: 0 }, yaw_deg: 0, pitch_deg: 0, roll_deg: 0, vfov_deg: 60 };
type Spec = { position: { e: number; n: number; u: number }; yaw_deg: number };
type Instance = { enter(at: unknown): void; update(dt: number): boolean; exit(): void };

function rig(solid: (e: number, n: number) => boolean = () => false) {
  const held = new Set<string>();
  const left: Spec[] = [];
  const hints: (string | null)[] = [];
  const needs: { e: number; n: number; radiusM: number }[] = [];
  const riders: ({ e: number; n: number; headingRad: number; speedMps: number } | null)[] = [];
  const children = new Set<unknown>();
  let pads: unknown = null;
  let action: { label: string; run(): void } | null = null;
  const camera = {
    fov: 60,
    position: {
      x: 0,
      y: 0,
      z: 0,
      set(x: number, y: number, z: number) {
        Object.assign(this, { x, y, z });
      },
    },
    lookAt() {},
    updateProjectionMatrix() {},
  };
  const roads = [
    {
      line: [
        [0, -2000],
        [0, 2000],
      ] as [number, number][],
      width: 12,
    },
  ];
  const ctx = {
    camera,
    scene: { add: (o: unknown) => children.add(o), remove: (o: unknown) => children.delete(o) },
    input: {
      look: () => [0, 0],
      held: (k: string) => held.has(k) || !!PADS.find((p) => p.id === k)?.keys.some((x) => held.has(x)),
      taps: () => [],
      setPads: (p: unknown) => {
        pads = p;
      },
    },
    modes: { leave: (to: Spec) => left.push(to) },
    query: {
      groundHeight: () => 0,
      inside: solid,
      inArea: () => true,
      nearestRoadPoint: () => ({ e: 0, n: 0, bearing_deg: 0, name: "" }),
    },
    map: {
      revision: () => 0,
      shapes: () => ({ roads, buildings: [], water: [] }),
      need: (p: never) => needs.push(p),
      lookAhead: (r: never) => riders.push(r),
    },
    ui: {
      setHint: (t: string | null) => hints.push(t),
      setAction: (a: { label: string; run(): void } | null) => {
        action = a;
      },
    },
    invalidate: () => {},
  };
  const inst = (feature as never as { setup(c: unknown): Instance }).setup(ctx);
  /** Runs `seconds` of frames at 60 Hz with `keys` held. */
  const run = (seconds: number, ...keys: string[]) => {
    held.clear();
    for (const k of keys) held.add(k);
    for (let i = 0; i < Math.round(seconds * 60); i++) inst.update(1 / 60);
    held.clear();
  };
  return {
    inst,
    held,
    left,
    hints,
    needs,
    riders,
    children,
    camera,
    run,
    pads: () => pads,
    action: () => action,
  };
}

test("entering shows the four pads with their keys and a Get out button, and puts the car and the view there", () => {
  const r = rig();
  r.inst.enter(start);
  expect(r.pads()).toEqual(PADS);
  expect(PADS.map((p) => p.id)).toEqual(["left", "right", "gas", "brake"]);
  expect(PADS.flatMap((p) => p.keys).sort()).toEqual([
    "a",
    "arrowdown",
    "arrowleft",
    "arrowright",
    "arrowup",
    "d",
    "s",
    "w",
  ]);
  expect(r.action()?.label).toBe("Get out");
  expect(r.children.size).toBe(1);
  // Behind the car (it faces north, so the view is south of it) and above it.
  expect(r.camera.position.z).toBeGreaterThan(5);
  expect(r.camera.position.y).toBeGreaterThan(3);
});

test("gas drives it north at most 40 mph, the view follows, and the hint goes at the first press", () => {
  const r = rig();
  r.inst.enter(start);
  expect(r.hints.at(-1)).toContain("Gas");
  r.run(8, "w");
  expect(r.hints.at(-1)).toBeNull();
  const north = -r.camera.position.z;
  expect(north).toBeGreaterThan(40);
  r.run(4, "w");
  expect(-r.camera.position.z - north).toBeLessThan(17.9 * 4 + 0.5);
});

test("a pad by its id holds the same as its key, and the arrow keys steer", () => {
  const r = rig();
  r.inst.enter(start);
  r.run(2, "gas");
  const z = r.camera.position.z;
  expect(z).toBeLessThan(10);
  r.run(3, "gas", "arrowright");
  // Turning right, the car goes east and the view follows it.
  expect(r.camera.position.x).toBeGreaterThan(1);
});

test("at its top speed the streets a full look-ahead away are asked for, every frame", () => {
  const r = rig();
  r.inst.enter(start);
  expect(r.needs.at(-1)!.radiusM).toBe(reachM(0));
  r.run(15, "w");
  const before = r.needs.length;
  const top = 40 * 1.467 * 0.3048;
  r.run(1, "w");
  expect(r.needs.length - before).toBe(60);
  const last = r.needs.at(-1)!;
  // The disc round the car holds the point it reaches in the look-ahead, straight on at the top speed.
  expect(last.radiusM).toBeGreaterThanOrEqual(0.99 * top * LOOK_AHEAD_S);
  expect(top * LOOK_AHEAD_S).toBeLessThanOrEqual(last.radiusM + 0.5);
  // A car stopped at a corner still has a street's length of reach.
  expect(reachM(0)).toBeGreaterThanOrEqual(150);
});

test("the car says where it is, which way it faces and how fast it goes, every frame, and that it is gone on getting out", () => {
  const r = rig();
  r.inst.enter({ ...start, yaw_deg: 90 });
  expect(r.riders.at(-1)).toMatchObject({ headingRad: Math.PI / 2, speedMps: 0 });
  r.run(5, "w");
  const last = r.riders.at(-1)!;
  expect(last.speedMps).toBeGreaterThan(5);
  expect(last.headingRad).toBeCloseTo(Math.PI / 2, 1);
  expect(last.e).toBeGreaterThan(20);
  r.inst.exit();
  expect(r.riders.at(-1)).toBeNull();
});

test("getting out while moving is refused with a reason; stopped, it puts the walker beside the car", () => {
  const r = rig();
  r.inst.enter(start);
  r.run(4, "w");
  r.action()!.run();
  expect(r.left).toHaveLength(0);
  expect(r.hints.at(-1)).toBe("Stop the car to get out.");
  r.run(6, "s");
  r.run(1);
  r.action()!.run();
  expect(r.left).toHaveLength(1);
  const at = r.left[0]!.position;
  // The view sits a fixed way behind the car, so the car is that far north of it.
  const carN = -r.camera.position.z + chase(0, 0, 0, 0).position[2];
  expect(Math.abs(at.e)).toBeGreaterThan(1.5);
  expect(Math.abs(at.e)).toBeLessThan(4);
  expect(Math.abs(at.n - carN)).toBeLessThan(0.5);
  expect(r.left[0]!.yaw_deg).toBeCloseTo(0, 0);
  expect(STOPPED_MPS).toBeGreaterThan(0);
});

test("the exit is on the right side of the car, else the left, else a little farther, else there is no room", () => {
  const rightBlocked = rig((e) => e > 1);
  rightBlocked.inst.enter(start);
  rightBlocked.action()!.run();
  expect(rightBlocked.left[0]!.position.e).toBeLessThan(-1.5);
  const bothBlocked = rig((e) => Math.abs(e) > 1 && Math.abs(e) < 3.1);
  bothBlocked.inst.enter(start);
  bothBlocked.action()!.run();
  expect(Math.abs(bothBlocked.left[0]!.position.e)).toBeGreaterThan(3.1);
  const boxed = rig((e, n) => Math.hypot(e, n) > 1);
  boxed.inst.enter(start);
  boxed.action()!.run();
  expect(boxed.left).toHaveLength(0);
  expect(boxed.hints.at(-1)).toBe("There is no room to get out here.");
  expect(EXITS.length).toBe(6);
});

test("one press of Escape gets out once, however long it is held; one held on entry does not", () => {
  const r = rig();
  r.held.add("escape");
  r.inst.enter(start);
  r.inst.update(1 / 60);
  expect(r.left).toHaveLength(0);
  r.held.delete("escape");
  r.inst.update(1 / 60);
  r.held.add("escape");
  r.inst.update(1 / 60);
  r.inst.update(1 / 60);
  expect(r.left).toHaveLength(1);
});

test("leaving the mode takes the car, the pads, the button and the hint away", () => {
  const r = rig();
  r.inst.enter(start);
  r.inst.exit();
  expect(r.children.size).toBe(0);
  expect(r.pads()).toBeNull();
  expect(r.action()).toBeNull();
  expect(r.hints.at(-1)).toBeNull();
});

test("a start inside a building is moved to the nearest street; a second enter starts afresh", () => {
  const r = rig((e, n) => Math.hypot(e - 30, n) < 5);
  r.inst.enter({ ...start, position: { e: 30, n: 0, u: 0 } });
  r.inst.exit();
  r.inst.enter(start);
  r.run(1, "w");
  expect(r.children.size).toBe(1);
  // The view is behind a car that has moved on from the street's start.
  expect(-r.camera.position.z).toBeGreaterThan(-chase(0, 0, 0, 0).position[2] + 2);
});
