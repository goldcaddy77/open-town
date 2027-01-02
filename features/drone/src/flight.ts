// How the drone flies, as pure functions over a small world, so the rules are tested, not felt.
// Local metres: east (e), north (n), up (y, above the datum like the scene). Yaw is clockwise from north.

export interface Limits {
  /** How far above the highest roof within `wallClearanceM` the drone stays. */
  roofClearanceM: number;
  /** How far from a house wall the drone stays unless it is above the roof by `roofClearanceM`. */
  wallClearanceM: number;
  /** The highest it may fly above the ground under it. */
  ceilingM: number;
  /** The lowest it may fly above the ground under it, in the air. */
  groundGapM: number;
  /** The height above the ground a take-off climbs to, at least. */
  takeoffM: number;
}

export interface Speeds {
  /** Ground speed at full stick. */
  cruiseMps: number;
  climbMps: number;
  /** Descent when landing. */
  landMps: number;
  /** Turn rate of the keys, radians a second. */
  turnRps: number;
  /** How quickly speed follows the stick, a share of the gap a second: a hover comes from letting go. */
  easePerS: number;
}

export interface World {
  ground(e: number, n: number): number;
  /** The highest roof within `radiusM` of a point (its outline, not its middle), or null. */
  roofTop(e: number, n: number, radiusM: number): number | null;
  /** The top of the crown standing on this very point, or null. */
  crownTop(e: number, n: number): number | null;
  /** Whether a point is inside the published area; past its edge the drone has no roofs or trees to keep from. Omitted: everywhere. */
  inArea?(e: number, n: number): boolean;
  /**
   * Whether the roofs and crowns at a point are known yet: a streamed square whose street is not built has none to
   * report, which is not the same as having none. Omitted: known everywhere.
   */
  known?(e: number, n: number): boolean;
}

export type Phase = "ready" | "takeoff" | "flying" | "landing";

export interface State {
  e: number;
  n: number;
  y: number;
  yaw: number;
  pitch: number;
  /** Velocity, metres a second. */
  ve: number;
  vn: number;
  vy: number;
  phase: Phase;
  /** Where it took off: a crash puts it back here. */
  home: { e: number; n: number; yaw: number };
}

export interface Command {
  /** The stick: forward and right, each -1 to 1, at most 1 long. */
  forward: number;
  right: number;
  /** Up is positive, -1 to 1. */
  climb: number;
  /** Turn right is positive, -1 to 1. */
  turn: number;
}

/** What happened in a step that the screen says something about. */
export type Event = "crashed" | "landed" | "held-off" | "at-edge" | null;

export const NO_COMMAND: Command = { forward: 0, right: 0, climb: 0, turn: 0 };

/**
 * The lowest height the drone may have at a point: above the ground, and over any roof near enough to see into.
 * Where the roofs are not known yet it is the take-off height, so it never goes low into what it cannot see.
 */
export function floorAt(w: World, l: Limits, e: number, n: number): number {
  if (w.known && !w.known(e, n)) return w.ground(e, n) + l.takeoffM;
  const roof = w.roofTop(e, n, l.wallClearanceM);
  return Math.max(w.ground(e, n) + l.groundGapM, roof === null ? -Infinity : roof + l.roofClearanceM);
}

/** The highest height the drone may have at a point. */
export const ceilingAt = (w: World, l: Limits, e: number, n: number): number => w.ground(e, n) + l.ceilingM;

/** Waiting on the ground at a spot, facing a way. */
export function onGround(w: World, e: number, n: number, yawRad: number): State {
  return {
    e,
    n,
    y: w.ground(e, n),
    yaw: yawRad,
    pitch: 0,
    ve: 0,
    vn: 0,
    vy: 0,
    phase: "ready",
    home: { e, n, yaw: yawRad },
  };
}

/**
 * In the air at a spot, as a link opens it. A spot lower than the floor there, which is to say too low or too close
 * to a house, inside a crown, or higher than the ceiling, is moved to the nearest height the limits allow; it is never moved sideways.
 */
export function inAir(w: World, l: Limits, e: number, n: number, y: number, yawRad: number): State {
  return {
    ...onGround(w, e, n, yawRad),
    y: Math.min(
      ceilingAt(w, l, e, n),
      Math.max(y, floorAt(w, l, e, n), (w.crownTop(e, n) ?? -Infinity) + 0.5),
    ),
    phase: "flying",
  };
}

/** Starts the climb from the ground, unless a crown stands over it. Nothing else changes a drone that is already up. */
export function takeOff(w: World, s: State): { state: State; refused: "tree" | null } {
  if (s.phase !== "ready") return { state: s, refused: null };
  // Straight up would go through the crown over it.
  if (w.crownTop(s.e, s.n) !== null) return { state: s, refused: "tree" };
  return { state: { ...s, phase: "takeoff" }, refused: null };
}

/**
 * Asks to land: begins the descent where the ground under it is clear, and says why not otherwise.
 * A roof or a crown near it holds it up, and it would never reach the ground.
 */
export function land(
  w: World,
  l: Limits,
  s: State,
): { state: State; refused: "house" | "tree" | "unknown" | null } {
  if (s.phase !== "flying") return { state: s, refused: null };
  if (w.known && !w.known(s.e, s.n)) return { state: s, refused: "unknown" };
  if (w.crownTop(s.e, s.n) !== null) return { state: s, refused: "tree" };
  if (w.roofTop(s.e, s.n, l.wallClearanceM) !== null) return { state: s, refused: "house" };
  return { state: { ...s, phase: "landing" }, refused: null };
}

const toward = (v: number, target: number, ease: number, dt: number) =>
  v + (target - v) * Math.min(1, ease * dt);

/** One step of dt seconds. Returns the new state and what happened. */
export function step(
  w: World,
  l: Limits,
  sp: Speeds,
  s: State,
  cmd: Command,
  dt: number,
): { state: State; event: Event } {
  if (s.phase === "ready") return { state: s, event: null };
  const yaw = s.yaw + cmd.turn * sp.turnRps * dt;
  const ease = sp.easePerS;
  if (s.phase === "takeoff") {
    // Straight up to a height above any roof near it, the stick ignored until it is there.
    const top = Math.max(floorAt(w, l, s.e, s.n) + 2, w.ground(s.e, s.n) + l.takeoffM);
    const done = s.y >= top - 0.2;
    if (done) return { state: { ...s, yaw, phase: "flying", vy: 0 }, event: null };
    const y = Math.min(top, s.y + sp.climbMps * dt);
    return { state: { ...s, yaw, y, vy: sp.climbMps }, event: null };
  }
  if (s.phase === "landing") {
    // Straight down, slowing over the last metres; a fresh hold of the stick would be a second way to crash.
    const ground = w.ground(s.e, s.n);
    const speed = Math.max(0.6, Math.min(sp.landMps, (s.y - ground) * 0.8));
    const y = s.y - speed * dt;
    if (y <= ground + 0.05)
      return { state: { ...s, yaw, y: ground, ve: 0, vn: 0, vy: 0, phase: "ready" }, event: "landed" };
    return { state: { ...s, yaw, y, ve: 0, vn: 0, vy: -speed }, event: null };
  }
  const f = cmd.forward;
  const r = cmd.right;
  const len = Math.hypot(f, r);
  const scale = len > 1 ? 1 / len : 1;
  const target = {
    e: (f * Math.sin(yaw) + r * Math.cos(yaw)) * scale * sp.cruiseMps,
    n: (f * Math.cos(yaw) - r * Math.sin(yaw)) * scale * sp.cruiseMps,
    y: cmd.climb * sp.climbMps,
  };
  let ve = toward(s.ve, target.e, ease, dt);
  let vn = toward(s.vn, target.n, ease, dt);
  const vy = toward(s.vy, target.y, ease, dt);
  // Up and down first, held by the floor and the ceiling where it is.
  let y = Math.min(ceilingAt(w, l, s.e, s.n), Math.max(floorAt(w, l, s.e, s.n), s.y + vy * dt));
  // Sideways: a step that brings the drone nearer a roof's limit than it is now is slid along an axis, or not taken.
  // (The ground's own floor never blocks a step: a slope lifts the drone instead.)
  const roofFloor = (e: number, n: number) => {
    if (w.known && !w.known(e, n)) return w.ground(e, n) + l.takeoffM;
    const roof = w.roofTop(e, n, l.wallClearanceM);
    return roof === null ? -Infinity : roof + l.roofClearanceM;
  };
  const short = (e: number, n: number) => Math.max(0, roofFloor(e, n) - y);
  // The area's edge holds it in: past it the town is drawn but has no roofs or crowns to keep from.
  const within = (e: number, n: number) => !w.inArea || w.inArea(e, n) || !w.inArea(s.e, s.n);
  const ok = (e: number, n: number) => within(e, n) && short(e, n) <= short(s.e, s.n) + 1e-9;
  const ne = s.e + ve * dt;
  const nn = s.n + vn * dt;
  let e = ne;
  let n = nn;
  let held = false;
  let atEdge = false;
  if (!ok(ne, nn)) {
    // The edge is named first: a house is blamed only when the edge is not what stopped the step.
    if (within(ne, nn)) held = true;
    else atEdge = true;
    if (ok(ne, s.n)) {
      n = s.n;
      vn = 0;
    } else if (ok(s.e, nn)) {
      e = s.e;
      ve = 0;
    } else {
      [e, n, ve, vn] = [s.e, s.n, 0, 0];
    }
  }
  // Ground that rose above the drone, or a crown it flew into, is a crash; the floor below it only holds it up.
  const crown = w.crownTop(e, n);
  if (w.ground(e, n) > y || (crown !== null && y < crown))
    return { state: { ...onGround(w, s.home.e, s.home.n, s.home.yaw), home: s.home }, event: "crashed" };
  const top = ceilingAt(w, l, e, n);
  const floor = floorAt(w, l, e, n);
  y = Math.min(top, Math.max(floor, y));
  const bound = y === floor || y === top;
  return {
    state: { ...s, e, n, y, yaw, ve, vn, vy: bound ? 0 : vy },
    event: atEdge ? "at-edge" : held ? "held-off" : null,
  };
}

/** The camera's pitch after a look of dy radians: down is negative, and it never looks straight up or down. */
export const lookPitch = (pitch: number, dy: number): number => Math.max(-1.2, Math.min(0.5, pitch - dy));
