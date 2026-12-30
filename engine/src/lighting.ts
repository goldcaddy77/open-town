// Light rules as pure functions: which moment the sun is set for, and where the shadow box stands.
// The viewer applies them; the tests here need no browser.

/** The default moment: a fixed summer afternoon, so a street looks the same on every visit. */
export const DEFAULT_MOMENT = "2026-06-21T20:00:00Z";

/**
 * The default summer afternoon at a place: 15:00 local solar time on the summer solstice of its
 * hemisphere, so every town gets a high afternoon sun whatever its longitude.
 */
export function summerAfternoon(lat: number, lon: number): Date {
  const day = lat >= 0 ? Date.UTC(2026, 5, 21) : Date.UTC(2026, 11, 21);
  return new Date(day + (15 - lon / 15) * 3600_000);
}

/** The shadow box that follows the walker is this many metres across. */
export const SHADOW_BOX_M = 80;

/** The box is redrawn at most this often. */
export const SHADOW_REDRAWS_PER_SECOND = 4;

/** Shadow map size in pixels: 2048 on desktops, 1024 on phones. */
export const shadowMapSize = (lowPower: boolean): number => (lowPower ? 1024 : 2048);

/**
 * The moment the sun is set for. `now` (case-insensitive) is the live clock; a parseable time is that
 * time; anything else, or nothing, is the default fixed afternoon. The setting never reads the clock
 * unless `now` is asked for.
 */
export function resolveMoment(
  param: string | null | undefined,
  clock: Date,
  origin?: { lat: number; lon: number },
): Date {
  if (param && param.trim().toLowerCase() === "now") return new Date(clock.getTime());
  if (param) {
    const t = new Date(param);
    if (!Number.isNaN(t.getTime())) return t;
  }
  return origin ? summerAfternoon(origin.lat, origin.lon) : new Date(DEFAULT_MOMENT);
}

/**
 * Where the centre of the shadow box stands for a camera on the ground plane (x, z): the camera's own
 * position snapped to whole texels, so shadow edges do not crawl while it moves.
 */
export function shadowBoxCentre(
  cam: { x: number; z: number },
  boxM: number = SHADOW_BOX_M,
  mapSize = 2048,
): { x: number; z: number } {
  const texel = boxM / mapSize;
  const snap = (v: number) => Math.round(v / texel) * texel;
  return { x: snap(cam.x), z: snap(cam.z) };
}

/** Whether the box may be redrawn at `nowMs`, given when it was last redrawn (null: never). */
export function mayRedraw(lastMs: number | null, nowMs: number): boolean {
  return lastMs === null || nowMs - lastMs >= 1000 / SHADOW_REDRAWS_PER_SECOND;
}
