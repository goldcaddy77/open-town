// What a person may tweak on the round map: how far it shows, how wide it is, whether it shows, and whether it turns
// with them. The bounds and the normal values live here once; the page's settings menu writes them and the map
// reads them, so neither holds a number of its own. Pure: the menu keeps them, the map draws with them.

/** What the round map is asked to do now. */
export interface MapSettings {
  /** How far the map shows in every direction while walking, metres. */
  radiusM: number;
  /** How wide the map is on screen, CSS pixels; the stick is the same size. */
  sizePx: number;
  /** Whether the map shows at all. */
  shown: boolean;
  /** Whether the map turns as you turn (true), or keeps north up and turns the mark instead (false). */
  turns: boolean;
}

export const MAP_RADIUS_MIN_M = 50;
export const MAP_RADIUS_MAX_M = 500;
export const MAP_SIZE_MIN_PX = 80;
export const MAP_SIZE_MAX_PX = 160;

/** The values the menu's "Reset to normal" puts back. */
export const MAP_NORMAL: Readonly<MapSettings> = {
  radiusM: 200,
  sizePx: 120,
  shown: true,
  turns: true,
};

const within = (v: unknown, min: number, max: number, normal: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : normal;

/** Settings from anything stored or passed: each part held to its range, the normal value where it is missing or wrong. */
export function cleanMapSettings(raw: unknown): MapSettings {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    radiusM: within(r.radiusM, MAP_RADIUS_MIN_M, MAP_RADIUS_MAX_M, MAP_NORMAL.radiusM),
    sizePx: within(r.sizePx, MAP_SIZE_MIN_PX, MAP_SIZE_MAX_PX, MAP_NORMAL.sizePx),
    shown: typeof r.shown === "boolean" ? r.shown : MAP_NORMAL.shown,
    turns: typeof r.turns === "boolean" ? r.turns : MAP_NORMAL.turns,
  };
}

/** The space the stick takes from the left edge, and the gap kept between the two discs, CSS pixels. */
const STICK_INSET_PX = 22;
const DISC_GAP_PX = 12;

/**
 * The size the round map and the stick can really have: the asked size, held to what fits so the two discs never meet.
 * `rightInsetPx` is how far the map stands from the right edge (more beside an open card). Never below the smallest size
 * the menu offers, so a very narrow screen keeps a usable disc.
 */
export function fitMapSize(sizePx: number, widthPx: number, rightInsetPx: number): number {
  const room = Math.floor((widthPx - STICK_INSET_PX - rightInsetPx - DISC_GAP_PX) / 2);
  return Math.max(MAP_SIZE_MIN_PX, Math.min(sizePx, room));
}
