// The row mode's edge paths through a fake feature context: a failed launch, leaving with no shore, leaving
// outside the published area, and one press of Escape.
import { expect, test } from "bun:test";
import feature from "../src/feature";

const start = { position: { e: 0, n: 0, u: 0 }, yaw_deg: 0, pitch_deg: 0, roll_deg: 0, vfov_deg: 60 };

type RowInstance = { enter(at: unknown): void; update(dt: number): boolean; exit(): void };

function rig(
  water: (e: number, n: number) => boolean,
  inArea: (e: number, n: number) => boolean = () => true,
) {
  const held = new Set<string>();
  const taps: { x: number; y: number }[] = [];
  const left: unknown[] = [];
  const hints: (string | null)[] = [];
  let action: { label: string; run(): void } | null = null;
  const camera = {
    fov: 60,
    position: {
      x: 7,
      y: 1.7,
      z: -9,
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
      held: (k: string) => held.has(k),
      setPads: () => {},
      taps: () => taps.splice(0),
    },
    modes: { leave: (to: unknown) => left.push(to) },
    query: {
      waterHeightAt: (e: number, n: number) => (water(e, n) ? 0 : null),
      groundHeight: () => 0,
      inside: () => false,
      inArea,
    },
    ui: {
      setHint: (t: string | null) => hints.push(t),
      setAction: (a: { label: string; run(): void } | null) => {
        action = a;
      },
    },
    invalidate: () => {},
  };
  const inst = (feature as never as { setup(c: unknown, s: unknown): RowInstance }).setup(ctx, {
    eye_height_m: 0.9,
  });
  return { inst, held, taps, left, hints, action: () => action, camera };
}

test("a start point with no water in reach puts the walker back where they were and says so", () => {
  const r = rig(() => false);
  r.inst.enter(start);
  expect(r.inst.update(0.016)).toBe(true);
  expect(r.left).toHaveLength(1);
  expect((r.left[0] as { position: { e: number; n: number; u: number } }).position).toEqual({
    e: 7,
    n: 9,
    u: 0,
  });
  expect(r.hints.at(-1)).toBe("There is no water here to row on.");
});

test("leaving with no shore in reach keeps the boat and says so", () => {
  const r = rig((e, n) => Math.hypot(e, n) < 5000);
  r.inst.enter(start);
  r.action()!.run();
  expect(r.left).toHaveLength(0);
  expect(r.hints.at(-1)).toBe("There is no shore close enough to land on.");
});

test("leaving skips a shore outside the published area", () => {
  const r = rig(
    (e) => e < 30,
    (e) => e < 100,
  );
  r.inst.enter(start);
  r.action()!.run();
  const to = (r.left[0] as { position: { e: number; n: number; u: number } }).position;
  expect(to.e).toBeGreaterThanOrEqual(30);
  expect(to.e).toBeLessThan(100);
});

test("one press of Escape leaves once, however long it is held; one held on entry does not", () => {
  const r = rig((e, n) => Math.hypot(e, n) < 60);
  r.held.add("escape");
  r.inst.enter(start);
  r.inst.update(0.016);
  expect(r.left).toHaveLength(0);
  r.held.delete("escape");
  r.inst.update(0.016);
  r.held.add("escape");
  r.inst.update(0.016);
  r.inst.update(0.016);
  expect(r.left).toHaveLength(1);
});

test("Escape pressed after entry, when it was not held on entry, leaves the boat", () => {
  const r = rig((e, n) => Math.hypot(e, n) < 60);
  r.inst.enter(start);
  r.held.add("escape");
  r.inst.update(0.016);
  expect(r.left).toHaveLength(1);
});

test("taps made on the picture while rowing are not saved up for the walker", () => {
  const r = rig((e, n) => Math.hypot(e, n) < 60);
  r.inst.enter(start);
  r.taps.push({ x: 195, y: 500 });
  r.inst.update(0.016);
  expect(r.taps).toHaveLength(0);
});
