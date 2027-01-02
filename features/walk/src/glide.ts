// The walker's gentle start, stop and eye height, taken from Open Cambridge's `steer` and `trail`
// (`viewer/walker.mjs`, carried unchanged). Their scene uses the old length unit and ours metres, so the
// conversion happens here and nowhere else.
import { createMotion, steer, trail } from "../../../viewer/walker.mjs";

const FEET_PER_METRE = 1 / 0.3048;

/** What the glide remembers between frames (their motion record). */
export type Glide = Omit<ReturnType<typeof createMotion>, "eye"> & { eye: number | null };

export const createGlide = (): Glide => createMotion();

/**
 * One frame of held-stick walking: speed builds toward `topSpeedMps` and fades when `direction`
 * (a unit east/north vector) is null. Returns the step in metres.
 */
export function glideStep(
  glide: Glide,
  input: { direction: [number, number] | null; topSpeedMps: number; dt: number },
): { glide: Glide; de: number; dn: number } {
  const next = steer(glide, {
    dir: input.direction,
    speed: input.topSpeedMps * FEET_PER_METRE,
    dt: input.dt,
    turning: false,
  });
  return { glide: next, de: next.step[0] / FEET_PER_METRE, dn: next.step[1] / FEET_PER_METRE };
}

/** Stop gliding at once (a tap to walk takes over, or the map is opened mid-run). */
export function glideReset(glide: Glide): Glide {
  return { ...glide, drive: 0, keyed: false };
}

/**
 * The eye height in metres, eased over curbs. The sideways trail is switched off (`inside` always
 * true puts it back on the walker), so the eye stands exactly over the walker's place.
 */
export function eyeStep(
  glide: Glide,
  input: { e: number; n: number; targetM: number; dt: number },
): { glide: Glide; eyeM: number; settling: boolean } {
  const at = { ...glide, x: input.e * FEET_PER_METRE, y: input.n * FEET_PER_METRE };
  const next = trail(at, { height: input.targetM * FEET_PER_METRE, inside: () => true, dt: input.dt });
  return {
    glide: next,
    eyeM: next.eye / FEET_PER_METRE,
    settling: next.eye !== input.targetM * FEET_PER_METRE,
  };
}

/** Ease from where the camera really is, when the engine has moved it since the glide last wrote it. */
export function glideFromEye(glide: Glide, eyeM: number): Glide {
  return { ...glide, eye: eyeM * FEET_PER_METRE };
}
