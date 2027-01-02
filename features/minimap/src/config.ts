// The values that shape the round map. The ranges and normal values come from the engine's map settings, which the
// page's settings menu writes; nothing else in the feature holds a number for them.
import { MAP_NORMAL } from "@opentown/engine";

export const ROUND_RADIUS_M = MAP_NORMAL.radiusM;
/** How wide the round map is on screen when nothing else is asked, CSS pixels. The stylesheet's `--round-size` is the same number, so the stick matches it. */
export const ROUND_SIZE_PX = MAP_NORMAL.sizePx;

/** The least time between two drawings of a moving map, seconds: twenty a second still turns without a stutter. */
export const ROUND_REDRAW_MIN_SEC = 0.05;
