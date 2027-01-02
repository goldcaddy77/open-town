// The canoe and the kayak: their own length, weight, drag, stroke and turning, given as input to Open Cambridge's
// boat movement (`river/sculling.mjs`, with the stroke share from `viewer/rowing-stroke.mjs`), which carries the
// push of a stroke, the drag that grows with the square of the speed, and the turn that bites harder with speed.
// Those files work in their own length unit and stay as they wrote them; this file is the adapter: metres in and
// out, and the numbers of a small boat in place of the crew boat's.
import { createQuad, rowQuad } from "../../../river/sculling.mjs";
import { driveShare } from "../../../viewer/rowing-stroke.mjs";

/** One unit of length in Open Cambridge's boat code, in metres. */
export const SOURCE_UNIT_M = 0.3048;

export type BoatKind = "canoe" | "kayak";
export const BOAT_KINDS: readonly BoatKind[] = ["canoe", "kayak"];

export interface BoatSpec {
  title: string;
  /** Bow to stern, metres. */
  lengthM: number;
  /** Across the widest part, metres. */
  beamM: number;
  /** The boat and the paddler, kilograms. */
  massKg: number;
  /** Water's drag on the hull, newtons at one metre a second: the force grows with the square of the speed. */
  dragNPerMps2: number;
  /** The speed one steady stroke rate settles at on still water, metres a second. */
  paceMps: number;
  /** Constant slowing from the water and the paddle's wet drip, metres a second squared. */
  rollingMps2: number;
  /** Strokes a minute: steady, sprint (Shift) and backing water. */
  strokesPerMin: { steady: number; sprint: number; back: number };
  /** How fast it turns, degrees a second: at rest, more for each metre a second of speed, and the time it takes to get there. */
  turn: { baseDegPerS: number; perMps: number; topMps: number; lagS: number };
}

export const BOATS: Record<BoatKind, BoatSpec> = {
  canoe: {
    title: "Canoe",
    lengthM: 4.9,
    beamM: 0.9,
    massKg: 110,
    dragNPerMps2: 20,
    paceMps: 1.4,
    rollingMps2: 0.02,
    strokesPerMin: { steady: 34, sprint: 46, back: 22 },
    turn: { baseDegPerS: 16, perMps: 4, topMps: 3, lagS: 0.9 },
  },
  kayak: {
    title: "Kayak",
    lengthM: 5.2,
    beamM: 0.6,
    massKg: 95,
    dragNPerMps2: 11,
    paceMps: 2,
    rollingMps2: 0.02,
    strokesPerMin: { steady: 52, sprint: 70, back: 30 },
    turn: { baseDegPerS: 40, perMps: 8, topMps: 3.5, lagS: 0.35 },
  },
};

/** The circle the hull must keep on water, metres. Small: a pond's narrow arm and a shallow bay are paddled in. */
export const hullRadiusM = (kind: BoatKind) => BOATS[kind].lengthM / 6;

/** The hull's size for the water test: the beam's circle, and half the length to the bow and the stern. */
export const hullOf = (kind: BoatKind) => ({
  radiusM: hullRadiusM(kind),
  halfLengthM: BOATS[kind].lengthM / 2,
});

/** Whether the boat lies on the water at a point (metres) and a heading (radians clockwise from north). */
export type Floats = (e: number, n: number, yaw: number) => boolean;

/** The numbers `rowQuad` takes as its last argument, for this boat: its own values in the file's unit. */
export function tuneOf(kind: BoatKind) {
  const b = BOATS[kind];
  const u = SOURCE_UNIT_M;
  return {
    pace: b.paceMps / u,
    // Slowing is force over mass, per metre a second squared, in the file's unit: a value per unit of length.
    drag: (b.dragNPerMps2 / b.massKg) * u,
    rolling: b.rollingMps2 / u,
    steady: b.strokesPerMin.steady,
    sprint: b.strokesPerMin.sprint,
    back: b.strokesPerMin.back,
    rudder: b.turn.baseDegPerS,
    rudderPerSpeed: b.turn.perMps * u,
    rudderTopSpeed: b.turn.topMps / u,
    turnLag: b.turn.lagS,
  };
}

/** What is held: the paddle pulls, Shift sprints, back pulls the other way, and left and right steer. */
export interface PaddleKeys {
  paddle?: boolean;
  sprint?: boolean;
  back?: boolean;
  left?: boolean;
  right?: boolean;
}

export interface Paddler {
  kind: BoatKind;
  /** Open Cambridge's quad: position and speed in its own unit, heading clockwise from north in radians. */
  quad: ReturnType<typeof createQuad>;
}

/** A boat lying still at a point (metres), bow towards `yaw` (radians clockwise from north). */
export function paddlerAt(kind: BoatKind, e: number, n: number, yaw: number): Paddler {
  return { kind, quad: createQuad({ at: [e / SOURCE_UNIT_M, n / SOURCE_UNIT_M], heading: yaw }) };
}

export const eastM = (p: Paddler) => p.quad.x * SOURCE_UNIT_M;
export const northM = (p: Paddler) => p.quad.y * SOURCE_UNIT_M;
/** Metres a second along the bow; negative while backing. */
export const speedMps = (p: Paddler) => p.quad.speed * SOURCE_UNIT_M;
export const yawOf = (p: Paddler) => p.quad.heading as number;

/** How fast the shore takes the boat's speed while they touch, per second. */
const SHORE_DRAG_PER_S = 6;

/** How far from the old place a boat is nudged off a bank its turn swung an end onto, at most, metres. */
const NUDGE_MAX_M = 3;
const NUDGE_STEP_M = 0.1;

/**
 * The boat after `dt` seconds, and what the shore does to the move: it slides along the bank, loses its speed
 * against it by time (not by frame), and the whole hull, bow and stern too, stays on the water. A turn that swings
 * an end onto land is not blocked: the boat is nudged off the bank, and only when no spot near it fits the turned
 * hull does the turn wait.
 */
export function stepPaddler(p: Paddler, keys: PaddleKeys, dt: number, floats: Floats): Paddler {
  const next = rowQuad(
    p.quad,
    { row: keys.paddle, sprint: keys.sprint, back: keys.back, left: keys.left, right: keys.right },
    dt,
    driveShare(p.quad.rate),
    tuneOf(p.kind),
  );
  const at = (x: number, y: number, yaw: number) => floats(x * SOURCE_UNIT_M, y * SOURCE_UNIT_M, yaw);
  const yaw = next.heading as number;
  if (at(next.x, next.y, yaw)) return { ...p, quad: next };
  const speed = next.speed * Math.exp(-SHORE_DRAG_PER_S * dt);
  const put = (x: number, y: number) => ({ ...p, quad: { ...next, x, y, speed } });
  if (at(next.x, p.quad.y, yaw)) return put(next.x, p.quad.y);
  if (at(p.quad.x, next.y, yaw)) return put(p.quad.x, next.y);
  if (at(p.quad.x, p.quad.y, yaw)) return put(p.quad.x, p.quad.y);
  // The turn put an end on land: the nearest spot round the old place that fits the turned hull.
  for (let r = NUDGE_STEP_M; r <= NUDGE_MAX_M; r += NUDGE_STEP_M)
    for (let k = 0; k < 16; k++) {
      const a = (k * Math.PI) / 8;
      const x = p.quad.x + (Math.sin(a) * r) / SOURCE_UNIT_M;
      const y = p.quad.y + (Math.cos(a) * r) / SOURCE_UNIT_M;
      if (at(x, y, yaw)) return put(x, y);
    }
  // No room for the turned hull: it keeps its heading and stays put.
  return { ...p, quad: { ...next, x: p.quad.x, y: p.quad.y, heading: p.quad.heading, turn: 0, speed: 0 } };
}

/** The other boat of the two. */
export const otherKind = (k: BoatKind): BoatKind => (k === "canoe" ? "kayak" : "canoe");
