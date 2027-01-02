// Map mode: the town seen like a map. One finger drags the land, a pinch zooms toward the fingers, two
// fingers turn and tilt; a mouse drags, the wheel zooms and the right button turns. The camera never
// goes below eye height over the ground, and stops short of a wall or roof it is zooming into.
// The controls library is loaded the first time map mode opens, so street level pays nothing for it.
import * as THREE from "three";

/** What map mode needs from the viewer. */
export interface MapModeOptions {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  canvas: HTMLElement;
  /** Ground height at a point in local metres (east, north). */
  groundHeight(e: number, n: number): number;
  /** The area's extent in local metres; the camera stays within it plus a margin. */
  extent: { minE: number; maxE: number; minN: number; maxN: number };
  eyeHeightM: number;
  /** Top of whatever solid stands at a point (a roof), or null in the open. Keeps the camera out of houses. */
  coverHeight?(e: number, n: number): number | null;
  /** Called once when the visitor first touches the map, so the hint can go. */
  onInteract?(): void;
  invalidate(): void;
}

export interface MapMode {
  /**
   * Starts listening. The first time, or with `fresh`, the camera is lifted straight up from where it stands and tipped
   * down the way it faces; otherwise the view is where the last visit left it.
   */
  enter(opts?: { fresh?: boolean }): void;
  /** Stops listening and keeps the map camera for the next time. */
  exit(): void;
  /** Takes the camera where it now stands as already settled, so the next frame does not move it. */
  sync(): void;
  /** Runs one frame; true while a finger is down, so the loop keeps rendering. */
  update(dt: number): boolean;
  dispose(): void;
}

/** Start height and tilt of the first map view. */
const START_HEIGHT_M = 70;
const START_PITCH = -0.9;
/** How far past the area the camera may wander, metres. */
const MARGIN_M = 120;

/**
 * Where a camera at (x, y, z) must be to be inside the allowed box and no lower than `floor` over
 * the ground. Pure so it can be tested without a browser.
 */
export function clampMapCamera(
  p: { x: number; y: number; z: number },
  extent: MapModeOptions["extent"],
  ground: number,
  eyeHeightM: number,
  margin = MARGIN_M,
  cover: number | null = null,
): { x: number; y: number; z: number } {
  const x = Math.min(extent.maxE + margin, Math.max(extent.minE - margin, p.x));
  // The town's z is minus north.
  const z = Math.min(-(extent.minN - margin), Math.max(-(extent.maxN + margin), p.z));
  // Over a roof the camera stays above it, so it never ends up inside a house.
  return { x, y: Math.max(ground + eyeHeightM, cover === null ? -Infinity : cover + eyeHeightM, p.y), z };
}

/**
 * One frame's camera position: inside the allowed box, never under the ground, and never inside a
 * house. Above a roof the camera is lifted clear of it. Low down beside a wall it stops outside
 * instead, so a step that would carry it through the wall (even a quick swipe across a narrow
 * building) leaves it where it was. Pure, so it needs no browser.
 */
export function settleMapCamera(
  prev: { x: number; y: number; z: number } | null,
  next: { x: number; y: number; z: number },
  opts: Pick<MapModeOptions, "extent" | "eyeHeightM" | "groundHeight" | "coverHeight">,
  margin = MARGIN_M,
): { x: number; y: number; z: number } {
  const { eyeHeightM: eye } = opts;
  const at = (x: number, z: number) => opts.coverHeight?.(x, -z) ?? null;
  const c = clampMapCamera(next, opts.extent, -Infinity, eye, margin);
  const moved = prev !== null && (prev.x !== c.x || prev.z !== c.z);
  let cover: number | null = null;
  let known = false;
  // Already over a roof: nothing to stop at, the clamp below lifts the camera along the slope.
  if (prev && moved && opts.coverHeight && at(prev.x, prev.z) === null) {
    // A probe at least every 1.5 m along the step, so no swipe jumps a narrow building.
    const steps = Math.max(1, Math.min(64, Math.ceil(Math.hypot(c.x - prev.x, c.z - prev.z) / 1.5)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const here = at(prev.x + (c.x - prev.x) * t, prev.z + (c.z - prev.z) * t);
      if (i === steps) {
        cover = here;
        known = true;
      }
      if (here !== null && Math.min(prev.y, prev.y + (c.y - prev.y) * t) < here + eye) {
        const ground = opts.groundHeight(prev.x, -prev.z);
        return { x: prev.x, y: Math.max(c.y, ground + eye), z: prev.z };
      }
    }
  }
  const ground = opts.groundHeight(c.x, -c.z);
  return clampMapCamera(c, opts.extent, ground, eye, margin, known ? cover : at(c.x, c.z));
}

/** The library's state numbers for two-finger gestures (EnvironmentControls: ROTATE = 2, ZOOM = 3). */
const STATE_ROTATE = 2;
const STATE_ZOOM = 3;

type Pt = { x: number; y: number };

/**
 * What two fingers are doing once both have moved: "zoom" when they pinch (the gap between them
 * changed more than their midpoint travelled), "turn" when they move together. null while neither has
 * moved past `threshold` pixels. Pure, so it needs no browser.
 */
export function twoFingerIntent(start: [Pt, Pt], now: [Pt, Pt], threshold: number): "zoom" | "turn" | null {
  const gap = (a: [Pt, Pt]) => Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
  const mid = (a: [Pt, Pt]): Pt => ({ x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 });
  const pinch = Math.abs(gap(now) - gap(start));
  const m0 = mid(start);
  const m1 = mid(now);
  const travel = Math.hypot(m1.x - m0.x, m1.y - m0.y);
  if (pinch <= threshold && travel <= threshold) return null;
  return pinch > travel ? "zoom" : "turn";
}

/**
 * Follows the touches on the canvas and says what two fingers are doing. Whenever the set of fingers
 * changes, every finger's start is taken afresh, so an earlier drag or an earlier touchdown does not
 * count towards the gesture. `move` only records; `judge` is called once per rendered frame, when both
 * positions are whole, and answers only after both fingers have moved since the set last changed.
 * Pure, so it needs no browser.
 */
export function createFingerTracker(threshold: () => number) {
  const fingers = new Map<number, { start: Pt; now: Pt; moved: boolean }>();
  let settled = false;
  const restart = () => {
    for (const f of fingers.values()) {
      f.start = { ...f.now };
      f.moved = false;
    }
    settled = false;
  };
  return {
    down(id: number, at: Pt) {
      fingers.set(id, { start: { ...at }, now: { ...at }, moved: false });
      restart();
    },
    lift(id: number) {
      // An id not held (a mouse release) must not restart a touch gesture.
      if (!fingers.delete(id)) return;
      restart();
    },
    move(id: number, at: Pt) {
      const f = fingers.get(id);
      if (!f) return;
      f.now = { ...at };
      f.moved = true;
    },
    /** The intent once it is known, else null. Keeps answering until `settle` is called. */
    judge(): "zoom" | "turn" | null {
      if (settled || fingers.size !== 2) return null;
      const two = [...fingers.values()];
      if (!two.every((t) => t.moved)) return null;
      return twoFingerIntent([two[0]!.start, two[1]!.start], [two[0]!.now, two[1]!.now], threshold());
    },
    settle() {
      settled = true;
    },
    clear() {
      fingers.clear();
      settled = false;
    },
  };
}

export async function createMapMode(opts: MapModeOptions): Promise<MapMode> {
  const { EnvironmentControls } = await import("3d-tiles-renderer/three");
  const { camera } = opts;
  const controls = new EnvironmentControls(opts.scene, camera);
  controls.cameraRadius = opts.eyeHeightM;
  controls.minDistance = opts.eyeHeightM;
  controls.maxDistance =
    Math.hypot(opts.extent.maxE - opts.extent.minE, opts.extent.maxN - opts.extent.minN) * 1.5;
  controls.enableDamping = false;
  controls.enableDoubleTapZoom = false;
  controls.adjustHeight = true;
  controls.useFallbackPlane = true;
  controls.fallbackPlane.set(new THREE.Vector3(0, 1, 0), 0);
  controls.addEventListener("change", opts.invalidate);
  let held = 0;
  controls.addEventListener("start", () => {
    held++;
    opts.onInteract?.();
  });
  controls.addEventListener("end", () => {
    held = Math.max(0, held - 1);
    opts.invalidate();
  });

  // The library picks pinch or turn when the first finger's move arrives, before the second finger's has,
  // so one finger moving along the line between them reads as a pinch. Each frame, once both fingers have
  // moved, update() judges from both and corrects the library's pick before the camera moves.
  const tracker = createFingerTracker(() => 2 * (globalThis.devicePixelRatio || 1));
  const lift = (e: PointerEvent) => tracker.lift(e.pointerId);
  const onDown = (e: PointerEvent) => {
    if (e.pointerType !== "touch") return;
    tracker.down(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  const onMove = (e: PointerEvent) => tracker.move(e.pointerId, { x: e.clientX, y: e.clientY });
  const judgeFingers = () => {
    const intent = tracker.judge();
    if (!intent) return;
    const want = intent === "zoom" ? STATE_ZOOM : STATE_ROTATE;
    // These members exist at run time but are missing from the library's type declarations.
    const inner = controls as unknown as { state: number; zoomDelta: number; zoomDirectionSet: boolean };
    // The library has not picked a two-finger gesture yet: look again next frame.
    if (inner.state !== STATE_ROTATE && inner.state !== STATE_ZOOM) return;
    tracker.settle();
    if (inner.state !== want) {
      inner.zoomDelta = 0;
      inner.zoomDirectionSet = false;
      controls.setState(want);
    }
  };
  const listen = (on: boolean) => {
    const m = on ? "addEventListener" : "removeEventListener";
    opts.canvas[m]("pointerdown", onDown as EventListener);
    opts.canvas[m]("pointermove", onMove as EventListener);
    opts.canvas[m]("pointerup", lift as EventListener);
    opts.canvas[m]("pointercancel", lift as EventListener);
  };

  let saved: { position: THREE.Vector3; quaternion: THREE.Quaternion } | null = null;
  let attached = false;
  let last: { x: number; y: number; z: number } | null = null;

  return {
    sync() {
      camera.updateMatrixWorld(true);
      last = { x: camera.position.x, y: camera.position.y, z: camera.position.z };
    },
    enter(o) {
      if (saved && !o?.fresh) {
        camera.position.copy(saved.position);
        camera.quaternion.copy(saved.quaternion);
      } else {
        // Lift straight up from where the walker stands and tip the view down the way they face.
        camera.position.y += START_HEIGHT_M;
        camera.rotation.x = START_PITCH;
      }
      camera.updateMatrixWorld(true);
      last = { x: camera.position.x, y: camera.position.y, z: camera.position.z };
      controls.attach(opts.canvas);
      listen(true);
      attached = true;
      controls.enabled = true;
      opts.invalidate();
    },
    exit() {
      saved = { position: camera.position.clone(), quaternion: camera.quaternion.clone() };
      controls.resetState();
      controls.enabled = false;
      if (attached) controls.detach();
      listen(false);
      tracker.clear();
      attached = false;
      held = 0;
    },
    update(dt) {
      if (!attached) return false;
      judgeFingers();
      controls.update(dt);
      const p = camera.position;
      // Nothing moved: no ray casts, and the loop can go idle.
      if (last && p.x === last.x && p.y === last.y && p.z === last.z) return held > 0;
      const c = settleMapCamera(last, p, opts);
      last = { x: c.x, y: c.y, z: c.z };
      if (c.x !== p.x || c.y !== p.y || c.z !== p.z) {
        p.set(c.x, c.y, c.z);
        camera.updateMatrixWorld(true);
        opts.invalidate();
      }
      return held > 0;
    },
    dispose() {
      listen(false);
      if (attached) controls.detach();
      controls.dispose();
    },
  };
}
