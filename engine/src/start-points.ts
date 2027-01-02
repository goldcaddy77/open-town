// Where a mode other than the base one can be entered by walking there. The town's data lists the places, in the
// setting `<feature id>.start_points`: a list of `{ lon, lat, label?, yaw_deg?, radius_m? }`. Nothing about a
// place is in code, so another town (or another pond) needs only data. The mode's code is not loaded until
// someone taps the button this gives.

export interface StartPoint {
  featureId: string;
  /** The button's words, e.g. "Row". The feature's id with a capital when the data gives none. */
  label: string;
  /** Local metres. */
  e: number;
  n: number;
  /** Which way the mode faces when it starts, degrees clockwise from north. */
  yaw_deg: number;
  /** How close the walker must be for the button to show, metres. */
  radius_m: number;
}

export const START_RADIUS_M = 12;

/** The feature that is the base mode, loaded with the page; every other enabled feature starts from a start point. */
export const BASE_FEATURE_ID = "walk";

/** Features that are a panel on the page, not a mode: they run beside the base mode and are never entered from a start point. */
export const PANEL_FEATURE_IDS: readonly string[] = ["minimap"];

/**
 * The base mode among the enabled feature ids. The published list is in alphabetical order, so its first entry says
 * nothing: walk is the base when enabled, else the first listed.
 */
export function baseFeatureId(enabled: readonly string[]): string | undefined {
  return enabled.includes(BASE_FEATURE_ID)
    ? BASE_FEATURE_ID
    : enabled.find((id) => !PANEL_FEATURE_IDS.includes(id));
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The start points a town lists for one feature; an entry with no usable position is left out. */
export function startPointsOf(
  featureId: string,
  settings: Record<string, unknown>,
  toLocal: (lon: number, lat: number) => [number, number],
): StartPoint[] {
  const list = settings[`${featureId}.start_points`];
  if (!Array.isArray(list)) return [];
  const out: StartPoint[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const lon = num(r.lon);
    const lat = num(r.lat);
    if (lon === null || lat === null) continue;
    const [e, n] = toLocal(lon, lat);
    const radius = num(r.radius_m);
    out.push({
      featureId,
      label:
        typeof r.label === "string" && r.label
          ? r.label
          : featureId.charAt(0).toUpperCase() + featureId.slice(1),
      e,
      n,
      yaw_deg: num(r.yaw_deg) ?? 0,
      radius_m: radius !== null && radius > 0 ? radius : START_RADIUS_M,
    });
  }
  return out;
}

/** The nearest start point whose radius holds the walker, or null. */
export function startPointNear(points: readonly StartPoint[], e: number, n: number): StartPoint | null {
  let best: StartPoint | null = null;
  let bestD = Infinity;
  for (const p of points) {
    const d = Math.hypot(p.e - e, p.n - n);
    if (d <= p.radius_m && d < bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}

/**
 * Every start point of the other enabled modes, in an area that loads whole and in a streamed one alike. A streamed
 * area builds only the squares near the walker, so a mode that needs the whole pond (`FeatureDefinition.water`) reads
 * it on the tap, not here.
 */
export function startPointsFor(
  enabled: readonly string[],
  baseId: string | undefined,
  settings: Record<string, unknown>,
  toLocal: (lon: number, lat: number) => [number, number],
): StartPoint[] {
  return enabled.filter((id) => id !== baseId).flatMap((id) => startPointsOf(id, settings, toLocal));
}
