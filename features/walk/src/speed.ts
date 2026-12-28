// How fast the walker goes, as pure functions so the numbers are tested, not felt.
// Intent is the length of the movement vector the input gives (0 to 1): keys alone ask for a walk
// (WALK_INTENT), keys with the run key or the stick at its rim ask for a run (1). The stick ramps
// smoothly between the two, so pushing further always goes faster and never jumps.
import { WALK_INTENT } from "@opentown/engine";

export interface Speeds {
  walk_mps: number;
  run_mps: number;
}

/** Ground speed for a movement intent, metres a second. */
export function speedFor(intent: number, s: Speeds): number {
  const i = Math.max(0, Math.min(1, intent));
  if (i <= WALK_INTENT) return (s.walk_mps * i) / WALK_INTENT;
  // The outer band of the stick: walk at its inner edge, run a little before the rim.
  const t = Math.min(1, (i - WALK_INTENT) / (0.95 - WALK_INTENT));
  return s.walk_mps + (s.run_mps - s.walk_mps) * t;
}

/**
 * Tap to walk: brisk for a short hop, up to a run for a far tap, easing in at the end so the
 * walker never overshoots. Arrives at a far spot in about `arrive_s` seconds of running.
 */
export function tapSpeed(remaining_m: number, s: Speeds, arrive_s = 1.5): number {
  return Math.max(s.walk_mps * 1.2, Math.min(s.run_mps, remaining_m / arrive_s));
}
