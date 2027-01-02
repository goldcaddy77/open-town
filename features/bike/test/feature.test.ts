// The bike mode through a fake feature context: the camera follows the ground, the stick and keys
// reach their file, and getting off leaves where the bike stands (the button, or one press of Escape). The Brake button is covered only by the browser test.
import { expect, test } from "bun:test";
import { CRUISE_SPEED } from "../../../viewer/bike.mjs";
import feature from "../src/feature";
import { THEIR_UNIT_M } from "../src/ride";

const start = { position: { e: 10, n: 20, u: 0 }, yaw_deg: 0, pitch_deg: 0, roll_deg: 0, vfov_deg: 60 };
type Instance = { enter(at: unknown): void; update(dt: number): boolean; exit(): void };

function rig(height: (e: number, n: number) => number = () => 0) {
  const keys = new Set<string>();
  let stick: [number, number] = [0, 0];
  const left: { position: { e: number; n: number; u: number }; yaw_deg: number }[] = [];
  const hints: (string | null)[] = [];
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
    rotation: {
      x: 0,
      y: 0,
      z: 0,
      set(x: number, y: number, z: number) {
        Object.assign(this, { x, y, z });
      },
    },
    updateProjectionMatrix() {},
  };
  const ctx = {
    camera,
    input: {
      look: () => [0, 0],
      // As the real input: keys give a walk's push (0.7), Shift a full one, and the stick adds to them.
      axes: (): [number, number] => {
        const on = (...k: string[]) => (k.some((x) => keys.has(x)) ? 1 : 0);
        const want = keys.has("shift") ? 1 : 0.7;
        return [
          Math.max(-1, Math.min(1, (on("w", "arrowup") - on("s", "arrowdown")) * want + stick[0])),
          Math.max(-1, Math.min(1, (on("d", "arrowright") - on("a", "arrowleft")) * want + stick[1])),
        ];
      },
      held: (k: string) => keys.has(k),
      taps: () => [],
    },
    modes: { leave: (to: (typeof left)[number]) => left.push(to) },
    query: {
      groundHeight: height,
      move: (e: number, n: number, de: number, dn: number) => [e + de, n + dn],
      inside: () => false,
      nearestRoadPoint: () => null,
    },
    ui: {
      setHint: (t: string | null) => hints.push(t),
      setAction: (a: { label: string; run(): void } | null) => {
        action = a;
      },
    },
    invalidate: () => {},
  };
  const inst = (feature as never as { setup(c: unknown, s: unknown): Instance }).setup(ctx, {});
  return {
    inst,
    keys,
    left,
    hints,
    camera,
    push: (f: number, r = 0) => {
      stick = [f, r];
    },
    action: () => action,
  };
}

const ride = (r: ReturnType<typeof rig>, seconds: number) => {
  for (let t = 0; t < seconds; t += 1 / 60) r.inst.update(1 / 60);
};

test("the stick's push up pedals north at their cruise speed, in metres", () => {
  const r = rig();
  r.inst.enter(start);
  r.push(1);
  ride(r, 4);
  // 4 s from a standstill to cruise: about 4 s of acceleration at 7.5 a unit a second squared reaches 17.6 a unit a second in 2.35 s.
  expect(r.camera.position.x).toBeCloseTo(10, 6);
  expect(-r.camera.position.z).toBeGreaterThan(20 + 0.5 * CRUISE_SPEED * THEIR_UNIT_M * 2);
});

test("the camera follows the ground up and down, at the rider's eye height", () => {
  const r = rig((_e, n) => 0.02 * n);
  r.inst.enter(start);
  const eye = r.camera.position.y - 0.02 * 20;
  expect(eye).toBeGreaterThan(1.2);
  expect(eye).toBeLessThan(1.7);
  r.push(1);
  ride(r, 3);
  const n = -r.camera.position.z;
  expect(n).toBeGreaterThan(20);
  expect(r.camera.position.y - 0.02 * n).toBeCloseTo(eye, 1);
});

test("W pedals, S brakes to a stop, Space brakes too, and the bike stands where it stopped", () => {
  const r = rig();
  r.inst.enter(start);
  r.keys.add("w");
  ride(r, 3);
  r.keys.delete("w");
  r.keys.add("s");
  ride(r, 3);
  const stopped = -r.camera.position.z;
  ride(r, 1);
  expect(-r.camera.position.z).toBe(stopped);
  r.keys.delete("s");
  r.keys.add("w");
  ride(r, 2);
  r.keys.delete("w");
  r.keys.add(" ");
  ride(r, 3);
  const again = -r.camera.position.z;
  ride(r, 1);
  expect(-r.camera.position.z).toBe(again);
  expect(again).toBeGreaterThan(stopped);
});

test("a key turns the bike and it leans; the stick turns it the other way", () => {
  const r = rig();
  r.inst.enter(start);
  r.push(1);
  ride(r, 3);
  r.keys.add("d");
  ride(r, 1);
  // Clockwise from north is right: three.js yaw is the opposite sign.
  expect(r.camera.rotation.y).toBeLessThan(0);
  expect(r.camera.rotation.z).not.toBe(0);
  r.keys.delete("d");
  r.push(1, -1);
  const before = r.camera.rotation.y;
  ride(r, 1);
  expect(r.camera.rotation.y).toBeGreaterThan(before);
});

test("the Get off button leaves where the bike stands, facing as it faces", () => {
  const r = rig();
  r.inst.enter(start);
  expect(r.action()?.label).toBe("Get off");
  r.push(1);
  ride(r, 2);
  const [e, n] = [r.camera.position.x, -r.camera.position.z];
  r.action()!.run();
  expect(r.left).toHaveLength(1);
  expect(r.left[0]!.position).toEqual({ e, n, u: 0 });
  r.inst.exit();
  expect(r.action()).toBeNull();
});

test("one press of Escape gets off once, however long it is held; one held on entry does not", () => {
  const r = rig();
  r.keys.add("escape");
  r.inst.enter(start);
  r.inst.update(0.016);
  expect(r.left).toHaveLength(0);
  r.keys.delete("escape");
  r.inst.update(0.016);
  r.keys.add("escape");
  r.inst.update(0.016);
  r.inst.update(0.016);
  expect(r.left).toHaveLength(1);
});
