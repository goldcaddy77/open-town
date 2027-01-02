// The drone mode on a fake context: how each way in starts it, what the buttons and the keys do, and what it says.
import { expect, test } from "bun:test";
import type { CameraSpec } from "@opentown/contracts";
import type { Control, FeatureContext } from "@opentown/engine";
import feature from "../src/feature";

const spec = (e: number, n: number, u: number, yaw = 0): CameraSpec => ({
  position: { e, n, u },
  yaw_deg: yaw,
  pitch_deg: 0,
  roll_deg: 0,
  vfov_deg: 60,
});

/** A flat field, one house from 0 to 10 east and north (roof 9 m), a crown at (40, 0) up to 12 m. */
function fake(settings: Record<string, unknown> = {}, land = { ground: 0 }) {
  const held = new Set<string>();
  const log = {
    controls: null as Control[] | null,
    hints: [] as (string | null)[],
    went: [] as CameraSpec[],
  };
  let stick: [number, number] = [0, 0];
  let look: [number, number] = [0, 0];
  const near = (e: number, n: number, r: number) => e >= -r && e <= 10 + r && n >= -r && n <= 10 + r;
  const camera = {
    position: {
      x: 0,
      y: 0,
      z: 0,
      set(x: number, y: number, z: number) {
        this.x = x;
        this.y = y;
        this.z = z;
      },
    },
    rotation: {
      x: 0,
      y: 0,
      set(x: number, y: number) {
        this.x = x;
        this.y = y;
      },
    },
    fov: 0,
    updateProjectionMatrix() {},
  };
  const ctx = {
    camera,
    town: { manifest: {}, settings },
    input: {
      look: () => {
        const l = look;
        look = [0, 0];
        return l;
      },
      axes: () => stick,
      held: (k: string) => held.has(k),
      taps: () => [],
    },
    query: {
      groundHeight: () => land.ground,
      inArea: (e: number, n: number) => Math.abs(e) <= 200 && Math.abs(n) <= 200,
      inside: (e: number, n: number) => near(e, n, 0),
      nearestRoadPoint: () => ({ e: 20, n: -20, bearing_deg: 0, name: "Lane" }),
      obstaclesKnown: () => true,
      obstacleTop: (e: number, n: number, r: number, kind?: string) =>
        kind === "tree"
          ? Math.hypot(e - 40, n) <= 2 + r
            ? 12
            : null
          : kind === "building"
            ? near(e, n, r)
              ? 9
              : null
            : null,
    },
    ui: {
      setHint: (t: string | null) => log.hints.push(t),
      setControls: (c: Control[] | null) => {
        log.controls = c;
      },
      showInspection() {},
    },
    modes: { leave: (to: CameraSpec) => log.went.push(to) },
    invalidate() {},
  } as unknown as FeatureContext;
  const mode = feature.setup(ctx, feature.settings!.parse({}));
  const press = (id: string) => log.controls!.find((c) => c.id === id)!.onPress();
  const labels = () => (log.controls ?? []).map((c) => c.label);
  const run = (seconds: number, dt = 0.05) => {
    for (let t = 0; t < seconds; t += dt) mode.update(dt);
  };
  return {
    mode,
    camera,
    log,
    press,
    labels,
    run,
    held,
    setStick: (s: [number, number]) => (stick = s),
    setLook: (l: [number, number]) => (look = l),
  };
}

test("it is a mode feature named drone, for the site to find", () => {
  expect([feature.id, feature.kind, feature.title]).toEqual(["drone", "mode", "Drone"]);
});

test("tapping Drone while walking takes off from where the visitor stands and offers Up, Down and Land", () => {
  const f = fake();
  f.mode.enter(spec(100, 100, 1.6), "mode");
  expect(f.camera.position.x).toBe(100);
  f.run(10);
  expect(f.camera.position.y).toBeGreaterThanOrEqual(19.8);
  expect(f.labels()).toEqual(["Up", "Down", "Land"]);
  expect([f.camera.position.x, -f.camera.position.z]).toEqual([100, 100]);
});

test("a link with a camera opens in the air at that spot, moved up where it was too low or too near a house", () => {
  const f = fake();
  f.mode.enter(spec(100, 100, 30), "link");
  expect(f.camera.position.y).toBe(30);
  expect(f.labels()).toEqual(["Up", "Down", "Land"]);
  const close = fake();
  close.mode.enter(spec(20, 5, 1.6), "link");
  expect(close.camera.position.y).toBe(17);
  expect([close.camera.position.x, -close.camera.position.z]).toEqual([20, 5]);
});

test("a link with no camera waits on the ground at the usual start until Take off is pressed", () => {
  const f = fake();
  f.mode.enter(spec(100, 100, 1.6), "start");
  expect(f.camera.position.y).toBe(1.6);
  expect(f.labels()).toEqual(["Take off", "Walk"]);
  f.run(2);
  expect(f.camera.position.y).toBe(1.6);
  f.press("takeoff");
  f.run(10);
  expect(f.camera.position.y).toBeGreaterThanOrEqual(19.8);
  expect(f.labels()).toEqual(["Up", "Down", "Land"]);
});

test("the stick flies, a drag turns, and keys do the same", () => {
  const f = fake();
  f.mode.enter(spec(100, 100, 30), "link");
  f.setStick([1, 0]);
  f.run(1);
  expect(-f.camera.position.z).toBeGreaterThan(105);
  f.setStick([0, 0]);
  f.run(3);
  const yaw0 = f.camera.rotation.y;
  f.setLook([0.5, 0]);
  f.mode.update(0.05);
  expect(f.camera.rotation.y).not.toBe(yaw0);
  const yaw1 = f.camera.rotation.y;
  f.held.add("e");
  f.run(0.5);
  expect(f.camera.rotation.y).toBeLessThan(yaw1);
  f.held.clear();
  // R climbs and F descends.
  const y0 = f.camera.position.y;
  f.held.add("r");
  f.run(1);
  expect(f.camera.position.y).toBeGreaterThan(y0 + 2);
  f.held.clear();
  f.held.add("f");
  f.run(3);
  expect(f.camera.position.y).toBeLessThan(y0);
});

test("a held Up button climbs and lets go on release", () => {
  const f = fake();
  f.mode.enter(spec(100, 100, 30), "link");
  const up = f.log.controls!.find((c) => c.id === "up")!;
  up.onPress();
  f.run(1);
  const high = f.camera.position.y;
  expect(high).toBeGreaterThan(32);
  up.onRelease!();
  f.run(3);
  expect(f.camera.position.y).toBeLessThan(high + 2);
});

test("a crash says so, puts it back on the ground where it took off and offers Take off again", () => {
  const f = fake();
  // Low, heading east along the line of the crown at (40, 0).
  f.mode.enter(spec(30, 0, 6, 90), "link");
  f.setStick([1, 0]);
  f.run(3);
  expect(f.log.hints.some((h) => h?.startsWith("You crashed"))).toBe(true);
  expect(f.camera.position.y).toBe(1.6);
  expect(f.labels()).toEqual(["Take off", "Walk"]);
});

test("landing over open ground hands over to the walker at that spot, level; over a house it refuses and says why", () => {
  const f = fake();
  f.mode.enter(spec(20, 5, 30), "link");
  f.press("land");
  f.run(3);
  expect(f.log.went).toEqual([]);
  expect(f.log.hints.some((h) => h?.startsWith("Too close to a house to land"))).toBe(true);
  const g = fake();
  g.mode.enter(spec(100, 100, 30), "link");
  g.press("land");
  g.run(20);
  expect(g.log.went).toHaveLength(1);
  expect(g.log.went[0]!.position.e).toBe(100);
  expect(g.log.went[0]!.position.n).toBe(100);
  expect(g.log.went[0]!.pitch_deg).toBe(0);
  expect(g.camera.position.y).toBe(1.6);
  expect(g.camera.rotation.x).toBe(0);
  expect([g.camera.position.x, -g.camera.position.z]).toEqual([100, 100]);
});

test("a town's settings set the height above roofs and the distance from walls", () => {
  const f = fake({ "drone.roof_clearance_m": 20, "drone.wall_clearance_m": 5 });
  f.mode.enter(spec(5, 5, 2), "link");
  expect(f.camera.position.y).toBe(29);
  // At 8 m from the wall it is outside the 5 m distance, so only the ground's floor holds it.
  f.mode.enter(spec(18, 5, 0.5), "link");
  expect(f.camera.position.y).toBe(1.5);
});

test("leaving takes its buttons and its words away", () => {
  const f = fake();
  f.mode.enter(spec(100, 100, 30), "link");
  f.mode.exit();
  expect(f.log.controls).toBeNull();
  expect(f.log.hints.at(-1)).toBeNull();
});

test("a take-off under a tree says so and stays on the ground", () => {
  const f = fake();
  f.mode.enter(spec(40, 0, 1.6), "mode");
  expect(f.log.hints.at(-1)).toMatch(/tree/);
  expect(f.labels()).toEqual(["Take off", "Walk"]);
  f.run(2);
  expect(f.camera.position.y).toBe(1.6);
  // The way out from under the tree: back on foot.
  f.press("walk");
  expect(f.log.went).toHaveLength(1);
});

test("waiting on the ground follows land that arrives late, at eye height", () => {
  const land = { ground: 0 };
  const f = fake({}, land);
  f.mode.enter(spec(100, 100, 1.6), "start");
  land.ground = 20;
  f.run(0.1);
  expect(f.camera.position.y).toBe(21.6);
});

test("a link past the area's edge opens inside it, and the flight stops at the edge", () => {
  const f = fake();
  f.mode.enter(spec(300, 100, 30), "link");
  expect(f.camera.position.x).toBe(20);
  f.mode.enter(spec(190, 100, 30, 90), "link");
  f.setStick([1, 0]);
  f.run(5);
  expect(f.camera.position.x).toBeLessThanOrEqual(200);
  expect(f.camera.position.x).toBeGreaterThan(190);
  expect(f.log.hints).toContain("This is the edge of the area. Turn back.");
  expect(f.log.hints).not.toContain("Too close to a house. Climb to fly over it.");
});

test("the camera stays at eye height through take-off and landing, with no jump", () => {
  const f = fake();
  f.mode.enter(spec(100, 100, 1.6), "start");
  expect(f.camera.position.y).toBe(1.6);
  f.press("takeoff");
  f.run(0.05);
  expect(f.camera.position.y).toBeGreaterThanOrEqual(1.6);
  expect(f.camera.position.y).toBeLessThan(2.5);
});

test("the eye height follows the town's walking setting", () => {
  const f = fake({ "walk.eye_height_m": 1.8 });
  f.mode.enter(spec(100, 100, 1.6), "start");
  expect(f.camera.position.y).toBe(1.8);
});
