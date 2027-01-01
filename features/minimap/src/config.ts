// The two values that shape the round map. Both are named here so a settings menu can change them later
// (the radius through the town setting `minimap.radius_m`); nothing else in the feature holds a number for them.

/** How far the round map shows in every direction while walking, metres. */
export const ROUND_RADIUS_M = 200;
/** The smallest and largest radius a setting may ask for, metres. */
export const ROUND_RADIUS_MIN_M = 50;
export const ROUND_RADIUS_MAX_M = 500;
/** How wide the round map is on screen, CSS pixels. The stylesheet's `--round-size` is the same number, so the stick matches it. */
export const ROUND_SIZE_PX = 120;

/** The radius a town's settings ask for, held to the allowed range; the default when it gives none or a bad one. */
export function radiusFrom(settings: Record<string, unknown>): number {
  const v = settings["minimap.radius_m"];
  if (typeof v !== "number" || !Number.isFinite(v)) return ROUND_RADIUS_M;
  return Math.min(ROUND_RADIUS_MAX_M, Math.max(ROUND_RADIUS_MIN_M, v));
}

/** The least time between two drawings of a moving map, seconds: twenty a second still turns without a stutter. */
export const ROUND_REDRAW_MIN_SEC = 0.05;
