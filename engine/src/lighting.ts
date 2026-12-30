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

/**
 * The near shadow box that follows the walker is this many metres across. It is sized so one shadow pixel
 * is about 1.2 cm on a desktop and 2.3 cm on a phone: fine enough for a 4.5 cm window frame and a 12 cm post.
 */
export const SHADOW_BOX_M = 24;

/** The far shadow box, as wide as the one before the near box was added: shadows still reach 40 m from the walker. */
export const FAR_BOX_M = 80;

/** The far map is 1024 pixels everywhere, so both maps together stay inside the texture budget (24 MB). */
export const FAR_MAP_SIZE = 1024;

/** Everything the walker can see closely (8 m) stays well inside the box. */
export const NEAR_REACH_M = 8;

/** The box is redrawn at most this often. */
export const SHADOW_REDRAWS_PER_SECOND = 4;

/** Shadow map size in pixels: 2048 on desktops, 1024 on phones. */
export const shadowMapSize = (lowPower: boolean): number => (lowPower ? 1024 : 2048);

/** One shadow pixel in metres. */
export const shadowTexelM = (lowPower: boolean, boxM: number = SHADOW_BOX_M): number =>
  boxM / shadowMapSize(lowPower);

/**
 * The normal bias, metres: under half a pixel, so a thin frame is not biased away, and no less than
 * a few millimetres so a flat wall does not stripe.
 */
export const normalBiasM = (lowPower: boolean, boxM: number = SHADOW_BOX_M, mapSize?: number): number =>
  Math.max(0.004, 0.4 * (mapSize === undefined ? shadowTexelM(lowPower, boxM) : boxM / mapSize));

/**
 * The depth bias of the following box is a fraction of its depth range; the range is kept this short
 * (metres along the light) so the bias is only a few millimetres.
 */
export const FOLLOW_DEPTH_RANGE_M = 160;
export const FOLLOW_DEPTH_BIAS = -0.00002;

/** The depth bias in metres along the light. */
export const depthBiasM = (bias: number = FOLLOW_DEPTH_BIAS, rangeM: number = FOLLOW_DEPTH_RANGE_M): number =>
  Math.abs(bias) * rangeM;

/**
 * How many shadow pixels wide the shadow of a part standing `depthM` out from a wall is, on a wall whose
 * normal is `incidenceDeg` away from the sun. Both biases eat into the depth first; what is left, seen
 * from the sun, is its depth times the sine of the angle.
 */
export function frameShadowPixels(depthM: number, incidenceDeg: number, lowPower: boolean): number {
  const r = (incidenceDeg * Math.PI) / 180;
  const effective = Math.max(0, depthM - normalBiasM(lowPower) - depthBiasM() * Math.cos(r));
  return (effective * Math.sin(r)) / shadowTexelM(lowPower);
}

/** Pixels across the shadow of an upright post `widthM` wide, on the ground or a wall behind it. */
export const postShadowPixels = (widthM: number, lowPower: boolean): number =>
  widthM / shadowTexelM(lowPower);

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
