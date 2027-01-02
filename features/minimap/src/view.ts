// The round map's geometry, as plain numbers: where a point of the town lands on the disc, which way is up,
// and when the picture has moved enough to be drawn again. No browser needed.
export type Pt = [number, number];
/** A box in local metres: minimum east, minimum north, maximum east, maximum north. */
export type Box = [number, number, number, number];

/** Where the disc looks: the point at its middle and the heading that points up it, and how far its rim is from the middle. */
export interface Look {
  /** Local metres, east and north. */
  e: number;
  n: number;
  /** Radians clockwise from north that point up the disc; 0 keeps north up. */
  headingRad: number;
  /** Metres from the middle to the rim. */
  radiusM: number;
}

export interface Lens {
  /** The disc's middle and radius, in pixels. */
  cx: number;
  cy: number;
  rimPx: number;
  /** Pixels a metre is. */
  k: number;
  look: Look;
  /** The box in the town that can reach the disc, for skipping what is far. */
  box: Box;
}

export function lensFor(look: Look, sizePx: number): Lens {
  const rimPx = sizePx / 2;
  const { e, n, radiusM } = look;
  return {
    cx: rimPx,
    cy: rimPx,
    rimPx,
    k: rimPx / radiusM,
    look,
    box: [e - radiusM, n - radiusM, e + radiusM, n + radiusM],
  };
}

/** Where a town point lands on the disc, in pixels. The heading points up; at 0, north does. */
export function project(l: Lens, e: number, n: number, out: Pt = [0, 0]): Pt {
  const dx = e - l.look.e;
  const dn = n - l.look.n;
  const s = Math.sin(l.look.headingRad);
  const c = Math.cos(l.look.headingRad);
  out[0] = l.cx + (dx * c - dn * s) * l.k;
  out[1] = l.cy - (dx * s + dn * c) * l.k;
  return out;
}

/** Where north lies on a ring of `ringPx` from the middle: the "N" stands there. */
export function northOn(l: Lens, ringPx: number): Pt {
  const h = l.look.headingRad;
  return [l.cx - Math.sin(h) * ringPx, l.cy - Math.cos(h) * ringPx];
}

/** The share of the town's half-width left free between the town and the rim overhead. */
export const WHOLE_MARGIN = 0.06;

/** The look of the whole town, north up, so the whole extent lies inside the rim with a small margin. */
export function wholeTown(extent: { minE: number; maxE: number; minN: number; maxN: number }): Look {
  return {
    e: (extent.minE + extent.maxE) / 2,
    n: (extent.minN + extent.maxN) / 2,
    headingRad: 0,
    radiusM: Math.max(
      1,
      (Math.hypot(extent.maxE - extent.minE, extent.maxN - extent.minN) / 2) * (1 + WHOLE_MARGIN),
    ),
  };
}

export function boxesMeet(a: Box, b: Box): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

/** A pixel of drift is the least anyone can see: the map is drawn again past three quarters of one. */
const DRIFT_PX = 0.75;

/** What the last drawing showed; the next frame compares against it. */
export interface Shown {
  /** What the disc looks at. */
  look: Look;
  /** The whole-town view: north up, and the mark is where you stand, away from the middle. */
  whole: boolean;
  /** Where the mark is and which way it points; in the walking view the mark is the middle and points up, so this is not compared. */
  mark: { e: number; n: number; headingRad: number };
  revision: number;
  dark: boolean;
  /** Walking with north kept up: the disc does not turn, so the mark turns instead and a turn must be drawn. */
  fixedNorth?: boolean;
}

const turnBetween = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

/** Whether a picture of `next` must be drawn, or the one already drawn still shows it. */
export function needsDraw(prev: Shown | null, next: Shown, sizePx: number): boolean {
  if (!prev) return true;
  if (prev.whole !== next.whole || prev.revision !== next.revision || prev.dark !== next.dark) return true;
  if (prev.look.radiusM !== next.look.radiusM || !!prev.fixedNorth !== !!next.fixedNorth) return true;
  const metresPerPx = next.look.radiusM / (sizePx / 2);
  const far = (a: { e: number; n: number }, b: { e: number; n: number }) =>
    Math.hypot(a.e - b.e, a.n - b.n) > DRIFT_PX * metresPerPx;
  // A turn moves the rim by its radius times the angle.
  const turned = (a: number, b: number) => turnBetween(a, b) * (sizePx / 2) > DRIFT_PX;
  if (next.whole) return far(prev.mark, next.mark) || turned(prev.mark.headingRad, next.mark.headingRad);
  if (next.fixedNorth && turned(prev.mark.headingRad, next.mark.headingRad)) return true;
  return far(prev.look, next.look) || turned(prev.look.headingRad, next.look.headingRad);
}
