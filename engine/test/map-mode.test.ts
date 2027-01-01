import { expect, test } from "bun:test";
import { clampMapCamera, createFingerTracker, settleMapCamera, twoFingerIntent } from "../src/map-mode";

const extent = { minE: -100, maxE: 100, minN: -50, maxN: 50 };

test("the map camera never goes below eye height over the ground", () => {
  const c = clampMapCamera({ x: 0, y: 0.2, z: 0 }, extent, 3, 1.6);
  expect(c.y).toBeCloseTo(4.6);
});

test("the map camera stays within the area and its margin", () => {
  const c = clampMapCamera({ x: 900, y: 50, z: 900 }, extent, 0, 1.6, 20);
  expect(c.x).toBe(120);
  // z is minus north: the southern limit is north -50 - 20.
  expect(c.z).toBe(70);
  expect(clampMapCamera({ x: 0, y: 50, z: -900 }, extent, 0, 1.6, 20).z).toBe(-70);
});

test("a camera already in range is left alone", () => {
  expect(clampMapCamera({ x: 5, y: 30, z: -5 }, extent, 0, 1.6)).toEqual({ x: 5, y: 30, z: -5 });
});

test("over a roof the camera stays above it, so it is never inside a house", () => {
  const c = clampMapCamera({ x: 0, y: 2, z: 0 }, extent, 0, 1.6, 20, 6);
  expect(c.y).toBeCloseTo(7.6);
  // Open ground still lets it come down to eye height.
  expect(clampMapCamera({ x: 0, y: 2, z: 0 }, extent, 0, 1.6, 20, null).y).toBe(2);
});

test("coming down from above the street ends at eye height, never through the ground", () => {
  let y = 70;
  for (let i = 0; i < 40; i++) y = clampMapCamera({ x: 0, y: y * 0.8 - 0.5, z: 0 }, extent, 0.3, 1.6).y;
  expect(y).toBeCloseTo(1.9);
});

// A house: footprint east 10..20, north -5..5, roof 6 m up. Cover is reported with no clearance of its own.
const house = (e: number, n: number) => (e >= 10 && e <= 20 && n >= -5 && n <= 5 ? 6 : null);
const world = { extent, eyeHeightM: 1.6, groundHeight: () => 0, coverHeight: house };

test("at door height a step into a wall stops outside it", () => {
  const c = settleMapCamera({ x: 8, y: 1.6, z: 0 }, { x: 11, y: 1.6, z: 0 }, world);
  expect(c).toEqual({ x: 8, y: 1.6, z: 0 });
});

test("a quick swipe across a narrow house cannot step over both walls", () => {
  const c = settleMapCamera({ x: 8, y: 1.6, z: 0 }, { x: 24, y: 1.6, z: 0 }, world);
  expect(c.x).toBe(8);
});

test("a very long swipe still cannot jump a narrow shed", () => {
  const shed = (e: number) => (e >= 12 && e <= 16 ? 4 : null);
  const c = settleMapCamera(
    { x: 5, y: 1.6, z: 0 },
    { x: 29, y: 1.6, z: 0 },
    { ...world, coverHeight: (e) => shed(e) },
  );
  expect(c.x).toBe(5);
});

test("a diagonal descent through a house from above its roof is stopped", () => {
  const c = settleMapCamera({ x: 5, y: 10, z: 0 }, { x: 25, y: 2, z: 0 }, world);
  expect(c.x).toBe(5);
});

test("a camera that has not moved skips the sweep and only looks up the cover once", () => {
  let calls = 0;
  settleMapCamera(
    { x: 5, y: 10, z: 0 },
    { x: 5, y: 10, z: 0 },
    { ...world, coverHeight: (e, n) => (calls++, house(e, n)) },
  );
  expect(calls).toBe(1);
});

test("coming down over a roof ends above it, never inside", () => {
  const c = settleMapCamera({ x: 15, y: 30, z: 0 }, { x: 15, y: 1, z: 0 }, world);
  expect(c.y).toBeCloseTo(7.6);
  expect(c.x).toBe(15);
});

test("a front door can be reached: down the street beside a house to eye height", () => {
  let p = { x: 5, y: 70, z: 0 };
  for (let i = 0; i < 60; i++) p = settleMapCamera(p, { ...p, y: p.y * 0.85 - 0.3 }, world);
  expect(p.y).toBeCloseTo(1.6);
  // Walking along the wall at eye height is allowed; into it is not.
  p = settleMapCamera(p, { ...p, z: p.z + 4 }, world);
  expect(p.z).toBe(4);
  p = settleMapCamera(p, { ...p, x: 12 }, world);
  expect(p.x).toBe(5);
});

test("over a pitched roof the camera glides up the slope and is never dropped inside", () => {
  const pitched = (e: number, n: number) =>
    e >= 10 && e <= 20 && n >= -5 && n <= 5 ? 6 + (e - 10) * 0.3 : null;
  const w = { ...world, coverHeight: pitched };
  const c = settleMapCamera({ x: 12, y: 8.4, z: 0 }, { x: 16, y: 6, z: 0 }, w);
  expect(c.x).toBe(16);
  expect(c.y).toBeCloseTo(pitched(16, 0)! + 1.6);
  // A later sideways drag still moves it.
  const d = settleMapCamera(c, { ...c, z: 3 }, w);
  expect(d.z).toBe(3);
});

test("two fingers moving together turn the view, and a pinch zooms, whichever finger moved first", () => {
  const a = { x: 140, y: 320 };
  const b = { x: 250, y: 320 };
  // Both slide up and right together: a turn.
  expect(
    twoFingerIntent(
      [a, b],
      [
        { x: 220, y: 260 },
        { x: 330, y: 260 },
      ],
      2,
    ),
  ).toBe("turn");
  // They spread apart: a pinch.
  expect(
    twoFingerIntent(
      [a, b],
      [
        { x: 40, y: 320 },
        { x: 350, y: 320 },
      ],
      2,
    ),
  ).toBe("zoom");
  // Barely moved: nothing yet.
  expect(
    twoFingerIntent(
      [a, b],
      [
        { x: 141, y: 320 },
        { x: 250, y: 321 },
      ],
      2,
    ),
  ).toBeNull();
});

test("a finger that dragged before the second landed does not count towards the gesture", () => {
  const t = createFingerTracker(() => 6);
  t.down(1, { x: 100, y: 320 });
  t.move(1, { x: 160, y: 320 });
  t.down(2, { x: 280, y: 320 });
  // Finger 2 moves up first; finger 1 has not moved since the second landed.
  t.move(2, { x: 280, y: 290 });
  expect(t.judge()).toBeNull();
  t.move(1, { x: 160, y: 290 });
  expect(t.judge()).toBe("turn");
});

test("a finger lifted from three leaves the other two judged afresh", () => {
  const t = createFingerTracker(() => 6);
  t.down(1, { x: 100, y: 300 });
  t.down(2, { x: 200, y: 300 });
  t.down(3, { x: 300, y: 300 });
  t.move(1, { x: 60, y: 300 });
  t.lift(3);
  t.move(2, { x: 200, y: 280 });
  expect(t.judge()).toBeNull();
  t.move(1, { x: 60, y: 280 });
  expect(t.judge()).toBe("turn");
});

test("a turn that is not settled, then a half-updated frame, still turns", () => {
  const t = createFingerTracker(() => 4);
  t.down(1, { x: 140, y: 320 });
  t.down(2, { x: 250, y: 320 });
  t.move(1, { x: 140, y: 315.5 });
  t.move(2, { x: 250, y: 315.5 });
  expect(t.judge()).toBe("turn");
  // Not settled: both move right, finger 1's event first.
  t.move(1, { x: 148, y: 315.5 });
  t.move(2, { x: 258, y: 315.5 });
  expect(t.judge()).toBe("turn");
});

test("a finger that moves alone in one frame is not judged on that half frame", () => {
  const t = createFingerTracker(() => 4);
  t.down(1, { x: 140, y: 320 });
  t.down(2, { x: 250, y: 320 });
  t.move(2, { x: 258, y: 320 });
  expect(t.judge()).toBeNull();
  t.move(1, { x: 148, y: 320 });
  t.move(2, { x: 266, y: 320 });
  expect(t.judge()).toBe("turn");
});

test("a pinch is still read after a gentle start, and a latched gesture is not judged again", () => {
  const t = createFingerTracker(() => 6);
  t.down(1, { x: 140, y: 320 });
  t.down(2, { x: 250, y: 320 });
  t.move(1, { x: 139, y: 320 });
  t.move(2, { x: 251, y: 320 });
  expect(t.judge()).toBeNull();
  t.move(1, { x: 120, y: 320 });
  t.move(2, { x: 270, y: 320 });
  expect(t.judge()).toBe("zoom");
  t.settle();
  t.move(1, { x: 100, y: 320 });
  expect(t.judge()).toBeNull();
});

test("lifting an id the tracker does not hold leaves the starts and settled as they were", () => {
  const t = createFingerTracker(() => 4);
  t.down(1, { x: 140, y: 320 });
  t.down(2, { x: 250, y: 320 });
  t.move(1, { x: 140, y: 300 });
  t.move(2, { x: 250, y: 300 });
  t.lift(99);
  // Starts were kept (a restart would have made both "not moved" and the start the moved position).
  expect(t.judge()).toBe("turn");
  t.settle();
  t.lift(99);
  expect(t.judge()).toBeNull();
  t.move(1, { x: 100, y: 300 });
  t.move(2, { x: 300, y: 300 });
  expect(t.judge()).toBeNull();
});

test("entering afresh lifts above where the walker stands now; entering again keeps the last visit", async () => {
  const THREE = await import("three");
  const { createMapMode } = await import("../src/map-mode");
  const camera = new THREE.PerspectiveCamera();
  camera.rotation.order = "YXZ";
  const root = new EventTarget();
  const hadWindow = "window" in globalThis;
  if (!hadWindow) (globalThis as Record<string, unknown>).window = new EventTarget();
  const canvas = Object.assign(new EventTarget(), {
    style: {},
    hasAttribute: () => true,
    getRootNode: () => root,
    setPointerCapture() {},
    releasePointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
    ownerDocument: globalThis.document,
  }) as unknown as HTMLElement;
  const mode = await createMapMode({
    scene: new THREE.Scene(),
    camera,
    canvas,
    groundHeight: () => 0,
    extent: { minE: -500, maxE: 500, minN: -500, maxN: 500 },
    eyeHeightM: 1.6,
    invalidate() {},
  });
  const stand = (x: number, z: number, yaw: number) => {
    camera.position.set(x, 1.6, z);
    camera.rotation.set(0, yaw, 0);
    camera.updateMatrixWorld(true);
  };
  stand(10, -20, 0.5);
  mode.enter();
  expect(camera.position.x).toBeCloseTo(10, 6);
  expect(camera.position.y).toBeCloseTo(71.6, 6);
  // The visit ends with the camera moved away.
  camera.position.set(300, 40, 100);
  mode.exit();
  // The walker has walked and turned since.
  stand(-80, 60, -1.2);
  mode.enter({ fresh: true });
  expect([camera.position.x, camera.position.y, camera.position.z]).toEqual([-80, 71.6, 60]);
  expect(camera.rotation.y).toBeCloseTo(-1.2, 6);
  mode.exit();
  // Without `fresh` the last visit is restored.
  stand(5, 5, 0);
  mode.enter();
  expect(camera.position.x).toBeCloseTo(-80, 6);
  expect(camera.rotation.y).toBeCloseTo(-1.2, 6);
  mode.exit();
  mode.dispose();
  if (!hadWindow) delete (globalThis as Record<string, unknown>).window;
});
