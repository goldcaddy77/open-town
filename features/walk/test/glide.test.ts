import { expect, test } from "bun:test";
import feature from "../src/feature";
import { createGlide, eyeStep, glideStep } from "../src/glide";
import { speedFor } from "../src/speed";

const defaults = feature.settings!.parse({});
const speeds = { walk_mps: defaults.speed_mps, run_mps: defaults.run_mps };
const FRAME = 1 / 60;
const EAST: [number, number] = [1, 0];

// Ground speed in m/s of the last step.
const run = (
  g: ReturnType<typeof createGlide>,
  direction: [number, number] | null,
  top: number,
  frames: number,
) => {
  let glide = g;
  let mps = 0;
  const trace: number[] = [];
  for (let i = 0; i < frames; i++) {
    const s = glideStep(glide, { direction, topSpeedMps: top, dt: FRAME });
    glide = s.glide;
    mps = Math.hypot(s.de, s.dn) / FRAME;
    trace.push(mps);
  }
  return { glide, mps, trace };
};

test("speed builds over a few tenths of a second and the top speed is as before", () => {
  const top = speedFor(1, speeds);
  const first = run(createGlide(), EAST, top, 1);
  expect(first.mps).toBeGreaterThan(0);
  expect(first.mps).toBeLessThan(top * 0.2); // not a switch-on
  const tenth = run(createGlide(), EAST, top, 6).mps;
  expect(tenth).toBeLessThan(top * 0.6);
  const tops = run(createGlide(), EAST, top, 120);
  expect(tops.mps).toBeCloseTo(top, 5);
  // Never overshoots and never slows while building.
  for (let i = 1; i < tops.trace.length; i++) {
    expect(tops.trace[i]!).toBeGreaterThanOrEqual(tops.trace[i - 1]!);
    expect(tops.trace[i]!).toBeLessThanOrEqual(top + 1e-9);
  }
  // Reached in a few tenths of a second at a walk, and within a second at a run.
  const walkTop = speeds.walk_mps;
  const frames = run(createGlide(), EAST, walkTop, 60).trace.findIndex((v) => v >= walkTop - 1e-6);
  expect(frames * FRAME).toBeGreaterThan(0.2);
  expect(frames * FRAME).toBeLessThan(0.7);
  const runFrames = tops.trace.findIndex((v) => v >= top - 1e-6);
  expect(runFrames * FRAME).toBeLessThan(1.5);
});

test("speed fades when the stick is let go, and stops within a second", () => {
  const top = speedFor(1, speeds);
  const going = run(createGlide(), EAST, top, 120);
  const fade = run(going.glide, null, 0, 60);
  expect(fade.trace[0]!).toBeGreaterThan(top * 0.5); // still gliding the first frame
  expect(fade.trace[0]!).toBeLessThan(top);
  for (let i = 1; i < fade.trace.length; i++) expect(fade.trace[i]!).toBeLessThanOrEqual(fade.trace[i - 1]!);
  expect(fade.mps).toBe(0);
});

test("the eye rises and falls smoothly over a curb and is exact when standing still", () => {
  const eye = 1.6;
  let glide = createGlide();
  // Standing still: the first frame snaps, and it stays exactly there.
  let s = eyeStep(glide, { e: 3, n: 4, targetM: 1 + eye, dt: 0 });
  expect(s.eyeM).toBeCloseTo(1 + eye, 9);
  glide = s.glide;
  s = eyeStep(glide, { e: 3, n: 4, targetM: 1 + eye, dt: FRAME });
  expect(s.eyeM).toBeCloseTo(1 + eye, 9);
  expect(s.settling).toBe(false);
  glide = s.glide;
  // Up a 15 cm curb: no jump in one frame, no overshoot, then exactly level.
  const heights: number[] = [];
  for (let i = 0; i < 120; i++) {
    s = eyeStep(glide, { e: 3, n: 4, targetM: 1.15 + eye, dt: FRAME });
    glide = s.glide;
    heights.push(s.eyeM);
  }
  expect(heights[0]!).toBeGreaterThan(1 + eye);
  expect(heights[0]!).toBeLessThan(1 + eye + 0.15 * 0.3);
  for (let i = 1; i < heights.length; i++) {
    expect(heights[i]!).toBeGreaterThanOrEqual(heights[i - 1]!);
    expect(heights[i]!).toBeLessThanOrEqual(1.15 + eye + 1e-9);
  }
  expect(heights.at(-1)!).toBeCloseTo(1.15 + eye, 9);
  expect(s.settling).toBe(false);
  // And back down.
  s = eyeStep(glide, { e: 3, n: 4, targetM: 1 + eye, dt: FRAME });
  expect(s.eyeM).toBeLessThan(1.15 + eye);
  expect(s.eyeM).toBeGreaterThan(1 + eye);
});

test("the eye stays over the walker's place sideways, so saved places are exact", () => {
  const s = eyeStep(createGlide(), { e: 12.5, n: -7.25, targetM: 2, dt: FRAME });
  expect(s.glide.px).toBe(s.glide.x);
  expect(s.glide.py).toBe(s.glide.y);
});

// The wiring in feature.ts, through a fake feature context.
function rig(ground = 0) {
  const land = { ground };
  const axes: [number, number] = [0, 0];
  const look: [number, number] = [0, 0];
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
    rotation: { set() {} },
    updateProjectionMatrix() {},
  };
  const ctx = {
    camera,
    town: { settings: {}, manifest: { layers: [] } },
    input: { look: () => look, taps: () => [], axes: () => axes },
    query: {
      groundHeight: () => land.ground,
      inside: () => false,
      move: (e: number, n: number, de: number, dn: number) => [e + de, n + dn],
    },
    ui: { setHint() {} },
    invalidate() {},
  };
  const inst = (
    feature as never as {
      setup(c: unknown, s: unknown): { enter(a: unknown): void; update(dt: number): boolean; exit(): void };
    }
  ).setup(ctx, defaults);
  inst.enter({ position: { e: 0, n: 0, u: 0 }, yaw_deg: 90, pitch_deg: 0, roll_deg: 0, vfov_deg: 60 });
  return { inst, axes, look, camera, land };
}

test("the eye stays put when the engine reseats the camera as streamed ground arrives", () => {
  const r = rig(0);
  expect(r.camera.position.y).toBeCloseTo(1.6, 9);
  r.land.ground = 1;
  r.camera.position.y = 2.6; // the engine reseats the camera onto ground that is now 1 m up
  r.look[0] = 0.01;
  for (let i = 0; i < 12; i++) {
    r.inst.update(FRAME);
    expect(r.camera.position.y).toBeCloseTo(2.6, 9);
  }
});

test("a camera put up high mid-settling stays there until the next step, then eases to walking height", () => {
  const r = rig(0);
  r.land.ground = 1;
  r.look[0] = 0.01;
  r.inst.update(FRAME); // one step: the eye starts easing up to 2.6
  r.look[0] = 0;
  expect(r.camera.position.y).toBeLessThan(2.6);
  r.camera.position.y = 40; // the page puts the camera up high
  for (let i = 0; i < 120; i++) {
    r.inst.update(FRAME);
    expect(r.camera.position.y).toBe(40);
  }
  r.look[0] = 0.01;
  r.inst.update(FRAME);
  const first = r.camera.position.y;
  expect(first).toBeLessThan(40);
  expect(first).toBeGreaterThan(2.6);
  for (let i = 0; i < 600; i++) r.inst.update(FRAME);
  expect(r.camera.position.y).toBeCloseTo(2.6, 6);
});

test("closing the map mid-run leaves the walker standing where they were", () => {
  const r = rig(0);
  r.axes[0] = 1;
  for (let i = 0; i < 60; i++) r.inst.update(FRAME);
  r.inst.exit();
  r.axes[0] = 0;
  const { x } = r.camera.position;
  for (let i = 0; i < 60; i++) r.inst.update(FRAME);
  expect(r.camera.position.x).toBe(x);
});
