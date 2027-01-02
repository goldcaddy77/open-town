// The car mode through a fake feature context: the pads and keys, driving on, the car saying where it is so the engine
// draws the streets ahead, stopping short of a square whose street and walls are not in,
// getting out beside it (and only when it is stopped), and leaving nothing behind. The engine's side of the streets
// ahead (the squares drawn in time at the top speed) is `engine/test/streaming.test.ts`, and `squareIn` is tested in `engine/test/street.test.ts`.
import { expect, test } from "bun:test";
import { Ground } from "../../../engine/src/ground";
import { closedWays, pointsAhead } from "../src/ahead";
import { chase } from "../src/chase";
import feature, { EXITS, PADS, STOPPED_MPS } from "../src/feature";

const start = { position: { e: 0, n: 0, u: 0 }, yaw_deg: 0, pitch_deg: 0, roll_deg: 0, vfov_deg: 60 };
type Spec = { position: { e: number; n: number; u: number }; yaw_deg: number };
type Instance = { enter(at: unknown): void; update(dt: number): boolean; exit(): void; leave(): void };

function rig(
  solid: (e: number, n: number) => boolean = () => false,
  world: {
    streetIn?: (e: number, n: number) => boolean;
    move?: (e: number, n: number, de: number, dn: number) => [number, number];
    blocks?: (from: [number, number], to: [number, number]) => boolean;
    past?: () => boolean;
    water?: (e: number, n: number) => boolean;
  } = {},
) {
  const held = new Set<string>();
  const left: Spec[] = [];
  const hints: (string | null)[] = [];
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
      waterHeightAt: (e: number, n: number) => (world.water?.(e, n) ? -0.3 : null),
      blocks: world.blocks ?? (() => false),
      move: world.move ?? ((e: number, n: number, de: number, dn: number) => [e + de, n + dn]),
      nearestRoadPoint: () => ({ e: 0, n: 0, bearing_deg: 0, name: "" }),
    },
    map: {
      revision: () => 0,
      shapes: () => ({ roads, buildings: [], water: [] }),
      streetIn: world.streetIn ?? (() => true),
      past: world.past ?? (() => false),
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
    riders,
    ctxMap: () => ctx.map,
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

test("the car asks the outlines for nothing itself: the engine's look-ahead does that", () => {
  const r = rig();
  r.inst.enter(start);
  r.run(1, "w");
  expect(Object.keys(r.ctxMap())).not.toContain("need");
});

/** A street missing from the square north of n = 100 (squares are 200 m, so this one is a little way in). */
const missingNorth = (_e: number, n: number) => n < 100;

test("the car slows and stops short of a square whose street is not in, and the hint says why", () => {
  const r = rig(() => false, { streetIn: missingNorth });
  r.inst.enter(start);
  r.run(15, "w");
  const north = -r.camera.position.z + chase(0, 0, 0, 0).position[2];
  // Stopped before the square's edge, with room for its own length.
  expect(north).toBeGreaterThan(60);
  expect(north).toBeLessThan(100 - 2.3);
  expect(r.hints.at(-1)).toBe("The street ahead is still being drawn.");
  // Held the whole time: it does not creep on.
  r.run(3, "w");
  expect(-r.camera.position.z + chase(0, 0, 0, 0).position[2]).toBeCloseTo(north, 1);
});

test("once the street is in the car drives on, and the hint is gone", () => {
  let inNow = false;
  const r = rig(() => false, { streetIn: (e, n) => inNow || missingNorth(e, n) });
  r.inst.enter(start);
  r.run(15, "w");
  const stuck = -r.camera.position.z;
  inNow = true;
  r.run(5, "w");
  expect(-r.camera.position.z).toBeGreaterThan(stuck + 30);
  expect(r.hints.at(-1)).toBeNull();
});

test("the points looked at run from the car to past where it would stop, the way it goes, and both ways at a stand", () => {
  const fast = pointsAhead({ e: 0, n: 0, yaw: 0, speedMps: 17.9 });
  expect(fast[0]).toEqual([0, 0]);
  const last = fast.at(-1)!;
  // Braking distance at 15 m/s squared, a frame's roll, the nose and a margin.
  expect(last[1]).toBeGreaterThan(17.9 ** 2 / 30);
  expect(Math.abs(last[0])).toBeLessThan(1e-9);
  const slow = pointsAhead({ e: 0, n: 0, yaw: 0, speedMps: 0 });
  expect(slow.some((p) => p[1] > 0)).toBe(true);
  expect(slow.some((p) => p[1] < 0)).toBe(true);
  const back = pointsAhead({ e: 0, n: 0, yaw: 0, speedMps: -3 });
  expect(back.every((p) => p[1] <= 0)).toBe(true);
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

/** Where the car is, read from what it tells the engine each frame. */
const at = (r: ReturnType<typeof rig>) => r.riders.at(-1)!;

test("a square that is missing is closed only on the way into it: a car in one, or beside one, may drive or reverse away", () => {
  // The street is missing from n = 100 on.
  const hole = (_e: number, n: number) => n > 100;
  const open = (pose: { speedMps: number; n: number }) =>
    closedWays({ e: 0, n: pose.n, yaw: 0, speedMps: pose.speedMps }, (e, n) => !hole(e, n));
  // Inside the missing square, at a stand, both ways are open: the car may drive away from it.
  expect(open({ n: 150, speedMps: 0 })).toEqual({ forward: false, back: false });
  // Just short of it, at a stand: forward is the way in; back is free.
  expect(open({ n: 95, speedMps: 0 })).toEqual({ forward: true, back: false });
  // Moving, the car is stopped short of a missing square as before.
  expect(open({ n: 95, speedMps: 8 }).forward).toBe(true);
  // A car beside a missing square reverses out with Brake, and Gas does nothing.
  const r = rig(() => false, { streetIn: (_e, n) => !hole(_e, n) });
  r.inst.enter({ ...start, position: { e: 0, n: 95, u: 0 } });
  r.run(2, "w");
  expect(at(r).n).toBeCloseTo(95, 1);
  r.run(3, "s");
  expect(at(r).n).toBeLessThan(92);
});

test("a past year ends the drive where the car stands and says why, and the mode is today's only", () => {
  expect((feature as { todayOnly?: boolean }).todayOnly).toBe(true);
  let past = false;
  const r = rig(() => false, { past: () => past });
  r.inst.enter(start);
  r.run(1, "w");
  expect(r.left).toHaveLength(0);
  past = true;
  r.run(0.1, "w");
  expect(r.left.length).toBeGreaterThan(0);
  expect(r.hints.at(-1)).toBe("This is not available in a past year.");
});

test("a deep retaining wall stops the car at the near wall, and it backs away", () => {
  // A drive 3 m wide and 2.4 m deep at the house end, as the engine cuts it; the car crosses its width at n = 9.
  const ground = new Ground({
    cuts: [
      {
        polygon: [
          [2, 0],
          [5, 0],
          [5, 10],
          [2, 10],
        ],
        from: [3.5, 0],
        to: [3.5, 10],
        sill_m: -2.4,
      },
    ],
  });
  const r = rig(() => false, { blocks: (a, b) => ground.blocks(a, b) });
  r.inst.enter({ ...start, position: { e: -20, n: 9, u: 0 }, yaw_deg: 90 });
  r.run(8, "w");
  // Its nose is at the wall, not through it, and it is not moving.
  expect(at(r).e).toBeGreaterThan(-4);
  expect(at(r).e).toBeLessThan(2 - 2.3 + 0.01);
  expect(at(r).speedMps).toBe(0);
  const stoppedAt = at(r).e;
  // Gas again does not take it through; Brake reverses it away.
  r.run(2, "w");
  expect(at(r).e).toBeCloseTo(stoppedAt, 1);
  r.run(2, "s");
  expect(at(r).e).toBeLessThan(stoppedAt - 1);
});

test("water stops the car at a pond's edge, and it backs away", () => {
  // A pond east of the street from e = 30, reached over open ground.
  const r = rig(() => false, { water: (e) => e > 30 });
  r.inst.enter({ ...start, position: { e: -20, n: 9, u: 0 }, yaw_deg: 90 });
  r.run(10, "w");
  expect(at(r).e).toBeGreaterThan(20);
  expect(at(r).e).toBeLessThan(30 - 2.3 + 0.1);
  expect(Math.abs(at(r).speedMps)).toBeLessThan(0.5);
  const stoppedAt = at(r).e;
  r.run(2, "s");
  expect(at(r).e).toBeLessThan(stoppedAt - 1);
});

test("a car crosses water on a road: the street's own surface stays open, and its verge does not", () => {
  // Water over the whole stretch n = 40 to 80, the street (12 m wide) running through it.
  const over = rig(() => false, { water: (_e, n) => n > 40 && n < 80 });
  over.inst.enter(start);
  over.run(12, "w");
  expect(at(over).n).toBeGreaterThan(120);
  // The same water off the road stops it: driving north 10 m beside the street.
  const beside = rig(() => false, { water: (_e, n) => n > 40 && n < 80 });
  beside.inst.enter({ ...start, position: { e: -12, n: 0, u: 0 } });
  beside.run(12, "w");
  expect(at(beside).n).toBeLessThan(40);
});

test("getting out at the shore puts the walker on land, on the side that is not water", () => {
  // The car stands on the bank; the water begins 1.5 m to its right, so the right-hand spot is in it.
  const r = rig(() => false, { water: (e) => e > -18.5 });
  r.inst.enter({ ...start, position: { e: -20, n: 0, u: 0 } });
  r.action()!.run();
  expect(r.left).toHaveLength(1);
  expect(r.left[0]!.position.e).toBeLessThan(-20);
  expect(r.left[0]!.position.e).toBeLessThan(-18.5);
  // Water on both sides and nowhere to step: no room, and nobody is put in it.
  const wet = rig(() => false, { water: (e, n) => Math.hypot(e + 20, n) > 1 });
  wet.inst.enter({ ...start, position: { e: -20, n: 0, u: 0 } });
  wet.action()!.run();
  expect(wet.left).toHaveLength(0);
  expect(wet.hints.at(-1)).toBe("There is no room to get out here.");
});

test("the switcher's way out is Get out: refused while moving, beside the car when stopped, on land at a shore", () => {
  const moving = rig();
  moving.inst.enter(start);
  moving.run(4, "w");
  moving.inst.leave();
  expect(moving.left).toHaveLength(0);
  expect(moving.hints.at(-1)).toBe("Stop the car to get out.");
  moving.run(6, "s");
  moving.run(1);
  moving.inst.leave();
  expect(moving.left).toHaveLength(1);
  // Beside the car, not where the following view hangs 19 m behind it.
  const carN = -moving.camera.position.z + chase(0, 0, 0, 0).position[2];
  expect(Math.abs(moving.left[0]!.position.n - carN)).toBeLessThan(0.5);
  const shore = rig(() => false, { water: (e) => e > -18.5 });
  shore.inst.enter({ ...start, position: { e: -20, n: 0, u: 0 } });
  shore.inst.leave();
  expect(shore.left).toHaveLength(1);
  expect(shore.left[0]!.position.e).toBeLessThan(-18.5);
});
