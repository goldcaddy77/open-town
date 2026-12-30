// A building's solid from its resolved values: footprint, ground, eave and top. Measured heights
// are used as they are; only the roof form and ridge direction can be estimates. The carried
// clippedRoof clips walls and roof to the lower envelope of the roof planes, so a ridge never
// bridges a notch in an L-shaped footprint.
import { clippedRoof } from "../../oc/residential.mjs";
import { ringToEngine, toEngine } from "../adapters/frame";

export type RoofForm = "flat" | "gable" | "hip" | "shed";
export interface Solid {
  vertices: number[];
  index: number[];
  floor: number;
  /** True when a pitched roof was asked for but the shell was built as a flat box. */
  fellBack?: boolean;
}

export interface FormInput {
  /** Outer ring in local metres (east, north). */
  ring: [number, number][];
  /** Wall height above the building's own ground, metres. */
  eave_m: number;
  /** Highest point above the building's own ground, metres. */
  top_m: number;
  roof: RoofForm;
  /** Ridge direction in degrees clockwise from north; any value for flat roofs. */
  ridge_bearing_deg: number | null;
}

type Plane = (p: [number, number]) => number;

/** Extruded prism with a flat top, in engine units. */
export function prism(points: [number, number][], h: number): Solid {
  const planes: Plane[] = [() => h];
  return clippedRoof(points, planes, h, 0) ?? { vertices: [], index: [], floor: 0 };
}

export function buildingSolid(input: FormInput): Solid {
  const points = ringToEngine(input.ring);
  const eave = toEngine(Math.max(0.5, input.eave_m));
  const top = toEngine(Math.max(input.top_m, input.eave_m));
  if (points.length < 3) return { vertices: [], index: [], floor: 0 };
  const rise = top - eave;
  if (input.roof === "flat" || rise < toEngine(0.4)) return prism(points, top);
  // Ridge axis: unit vector (a, c) along the ridge in east/north.
  const bearing = ((input.ridge_bearing_deg ?? longAxisBearing(input.ring)) * Math.PI) / 180;
  const a = Math.sin(bearing);
  const c = Math.cos(bearing);
  const U = ([x, y]: [number, number]) => x * a + y * c;
  const V = ([x, y]: [number, number]) => y * a - x * c;
  const u = points.map(U);
  const v = points.map(V);
  const left = Math.min(...u);
  const right = Math.max(...u);
  const low = Math.min(...v);
  const high = Math.max(...v);
  const half = (high - low) / 2;
  if (half < 1) return prism(points, top);
  const slope = rise / half;
  // A hip whose ridge runs along the shorter axis: the end hips are steeper so they still reach the top.
  const endSlope = rise / Math.min(half, (right - left) / 2);
  const sides = [(p: [number, number]) => V(p) - low, (p: [number, number]) => high - V(p)];
  const ends = [(p: [number, number]) => U(p) - left, (p: [number, number]) => right - U(p)];
  let planes: Plane[];
  if (input.roof === "shed") planes = [(p) => eave + (rise / (2 * half)) * sides[0]!(p)];
  else if (input.roof === "hip")
    planes = [
      ...sides.map((d) => (p: [number, number]) => eave + slope * d(p)),
      ...ends.map((d) => (p: [number, number]) => eave + endSlope * d(p)),
    ];
  else planes = sides.map((d) => (p: [number, number]) => eave + slope * d(p));
  // The ridge reaches the measured top. Hip and shed roofs may not, so clamp to it.
  planes.push(() => top);
  const area = polygonArea(points);
  const clipped = clippedRoof(points, planes, top, 0.5 * area);
  return clipped ?? { ...prism(points, top), fellBack: true };
}

function polygonArea(points: [number, number][]): number {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const q = points[(i + 1) % points.length]!;
    s += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(s) / 2;
}

/** The long axis of the minimum-area enclosing rectangle, degrees clockwise from north in [0, 180). */
export function longAxisBearing(ring: [number, number][]): number {
  let best: { area: number; bearing: number } | null = null;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % n]!;
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const len = Math.hypot(dx, dy);
    if (len < 0.3) continue;
    const a = dx / len;
    const c = dy / len;
    const along = ring.map(([x, y]) => x * a + y * c);
    const across = ring.map(([x, y]) => y * a - x * c);
    const sa = Math.max(...along) - Math.min(...along);
    const sc = Math.max(...across) - Math.min(...across);
    const area = sa * sc;
    if (!best || area < best.area - 1e-6) {
      const deg = (Math.atan2(a, c) * 180) / Math.PI + (sa >= sc ? 0 : 90);
      best = { area, bearing: ((deg % 180) + 180) % 180 };
    }
  }
  return best?.bearing ?? 0;
}
