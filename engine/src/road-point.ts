// The nearest street to a point, found from walkway centrelines: where a visitor is put to see a house straight on,
// and the name a saved spot starts with.
import { createNavigator } from "../oc/navigation.mjs";
import { ringToTenths, toEngine, toMetres } from "./adapters/frame";
import { insideArea } from "./bounds";
import type { Walkway } from "./recipes/types";

export interface RoadPoint {
  e: number;
  n: number;
  bearing_deg: number;
  name: string;
}

/** A finder over these walkways, in local metres; a stretch outside the area's rings is not offered. Null with none. */
export function roadFinder(
  walkways: Walkway[],
  areaRings: [number, number][][],
): ((e: number, n: number) => RoadPoint | null) | null {
  if (!walkways.length) return null;
  const nodes = new Map<string, number>();
  const node = (p: [number, number]) => {
    const k = `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`;
    if (!nodes.has(k)) nodes.set(k, nodes.size);
    return nodes.get(k)!;
  };
  const nav = createNavigator(
    walkways.map((w) => [w.name, ringToTenths(w.line), 0, node(w.line[0]!), node(w.line.at(-1)!)]),
  );
  return (e, n) => {
    const at = nav.nearest(toEngine(e), toEngine(n));
    if (!at) return null;
    const s = nav.sample({ i: at.i, d: at.d, dir: 1 });
    // A street stretch drawn past the area's edge is not a place to put a visitor.
    if (areaRings.length && !insideArea([toMetres(s.x), toMetres(s.y)], areaRings)) return null;
    return {
      e: toMetres(s.x),
      n: toMetres(s.y),
      bearing_deg: (Math.atan2(s.dx, s.dy) * 180) / Math.PI,
      name: s.name,
    };
  };
}

/** A building's footprint as a box, local metres: east and north. */
export interface Footprint {
  minE: number;
  minN: number;
  maxE: number;
  maxN: number;
}

/** The lens a visitor looks through: vertical field of view, degrees, and width over height of the screen. */
export interface Lens {
  vfovDeg: number;
  aspect: number;
}

/** A visitor stands at least this far from every building, metres. */
export const CLEAR_OF_BUILDINGS_M = 1;
/** A street farther than this from a house is not the one in front of it. */
const STREET_NEAR_M = 40;
/** The part of the screen's height the front is fitted in, as shares from the top: the card covers what is below. */
const FRONT_TOP = 0.04;
const FRONT_BOTTOM = 0.5;
/** Room left beside the front in the picture. */
const FRONT_MARGIN = 1.2;
/** Degrees each side of the street's direction a spot on the street may be, in steps of `SIDE_STEP_DEG`. */
const SIDE_MAX_DEG = 60;
const SIDE_STEP_DEG = 10;
/** Tries at each angle: the distance that fits the front, then farther when something is in the way. */
const DISTANCES = [1, 1.3, 1.7];

const unit = (deg: number): [number, number] => [
  Math.sin((deg * Math.PI) / 180),
  Math.cos((deg * Math.PI) / 180),
];
const bearingOf = (de: number, dn: number) => (Math.atan2(de, dn) * 180) / Math.PI;

/** How far the box reaches from its middle toward the eye (unit step `u`): its nearest corner, not the face on the ray. */
function reaches(b: Footprint, u: [number, number]): number {
  return (Math.abs(u[0]) * (b.maxE - b.minE) + Math.abs(u[1]) * (b.maxN - b.minN)) / 2;
}

/** The angles above the middle of the screen, radians, between which the front is fitted. */
function frontAngles(vfovDeg: number): { top: number; bottom: number } {
  const halfV = Math.tan((vfovDeg * Math.PI) / 360);
  return { top: Math.atan(halfV * (1 - 2 * FRONT_TOP)), bottom: Math.atan(halfV * (1 - 2 * FRONT_BOTTOM)) };
}

/**
 * The pitch, degrees, that puts a building's whole front between the top of the screen and the card: what is left over
 * is shared above and below. `topM` and `bottomM` are its heights over the eye, `at` the eye's place.
 */
export function frontPitch(
  target: Footprint,
  topM: number,
  bottomM: number,
  at: { e: number; n: number },
  vfovDeg: number,
): number {
  const [de, dn] = [at.e - (target.minE + target.maxE) / 2, at.n - (target.minN + target.maxN) / 2];
  const d = Math.hypot(de, dn) || 1;
  const near = reaches(target, [de / d, dn / d]);
  // The edges nearest the eye and farthest from it: a roof over the eye is highest at the near one, one under it at the far one.
  const runs = [Math.max(d - near, 0.1), d + near];
  const angles = (m: number) => runs.map((run) => Math.atan2(m, run));
  const want = frontAngles(vfovDeg);
  const pitch = (Math.max(...angles(topM)) - want.top + Math.min(...angles(bottomM)) - want.bottom) / 2;
  return (pitch * 180) / Math.PI;
}

/** Whether the segment a to b touches the box grown by `grow` metres. */
function crosses(a: [number, number], b: [number, number], box: Footprint, grow: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const axes: [number, number, number, number][] = [
    [a[0], b[0] - a[0], box.minE - grow, box.maxE + grow],
    [a[1], b[1] - a[1], box.minN - grow, box.maxN + grow],
  ];
  for (const [from, d, lo, hi] of axes) {
    if (Math.abs(d) < 1e-12) {
      if (from < lo || from > hi) return false;
      continue;
    }
    const [x, y] = [(lo - from) / d, (hi - from) / d];
    t0 = Math.max(t0, Math.min(x, y));
    t1 = Math.min(t1, Math.max(x, y));
    if (t0 > t1) return false;
  }
  return true;
}

/** How far the eye must be from the front, metres, for the whole front to fit the upper part of the screen. */
function fitGap(target: Footprint, heightM: number, u: [number, number], lens: Lens): number {
  const across = Math.abs(u[1]) * (target.maxE - target.minE) + Math.abs(u[0]) * (target.maxN - target.minN);
  const halfV = Math.tan((lens.vfovDeg * Math.PI) / 360);
  const wide = (across * FRONT_MARGIN) / 2 / (halfV * lens.aspect);
  // Seen from its own middle height a front takes the widest angle, so this is far enough from any height of the eye.
  const { top, bottom } = frontAngles(lens.vfovDeg);
  const tall = heightM / (2 * Math.tan((top - bottom) / 2));
  return Math.max(wide, tall, CLEAR_OF_BUILDINGS_M);
}

export interface StandingInput {
  /** The building's footprint and height. */
  target: Footprint;
  heightM: number;
  /** Every other building near it. */
  others: Footprint[];
  /** The nearest street point to the building's middle, when one is loaded. */
  road: { e: number; n: number } | null;
  /** The nearest street point to a spot: keeps a spot on the street while sliding along it. */
  snap?: (e: number, n: number) => { e: number; n: number } | null;
  lens: Lens;
}

/**
 * Where a visitor stands to see a building straight on: on the nearest street when one is near, far enough off that
 * the whole front fits the screen, outside every building by `CLEAR_OF_BUILDINGS_M`, with nothing between the eye and the
 * building's middle. With no street near, the clearest side at the same distance (south when all are as clear).
 */
export function standingPlace(i: StandingInput): { e: number; n: number; onStreet: boolean } {
  const { target, others, road, lens } = i;
  const c: [number, number] = [(target.minE + target.maxE) / 2, (target.minN + target.maxN) / 2];
  const need = (p: [number, number]) => {
    const [de, dn] = [p[0] - c[0], p[1] - c[1]];
    const d = Math.hypot(de, dn);
    const u: [number, number] = d > 1e-9 ? [de / d, dn / d] : [0, -1];
    return { d, want: reaches(target, u) + fitGap(target, i.heightM, u, lens) };
  };
  const near = road && Math.hypot(road.e - c[0], road.n - c[1]) <= STREET_NEAR_M ? road : null;
  const toward =
    near && Math.hypot(near.e - c[0], near.n - c[1]) > 1e-6 ? bearingOf(near.e - c[0], near.n - c[1]) : 180;
  const open = (p: [number, number]) =>
    crosses(p, p, target, CLEAR_OF_BUILDINGS_M) === false &&
    others.every((o) => !crosses(p, p, o, CLEAR_OF_BUILDINGS_M)) &&
    others.every((o) => !crosses(p, c, o, 0));
  // On the street: points on it at the angles round the street's direction, as far as the front needs.
  if (near) {
    const sides = [0];
    for (let a = SIDE_STEP_DEG; a <= SIDE_MAX_DEG; a += SIDE_STEP_DEG) sides.push(a, -a);
    for (const scale of DISTANCES)
      for (const side of sides) {
        const u = unit(toward + side);
        const ring = reaches(target, u) + fitGap(target, i.heightM, u, lens);
        const at: [number, number] = [c[0] + u[0] * ring * scale, c[1] + u[1] * ring * scale];
        const on = i.snap?.(at[0], at[1]) ?? (side === 0 && scale === 1 ? near : null);
        if (!on) continue;
        const p: [number, number] = [on.e, on.n];
        const { d, want } = need(p);
        if (d >= want - 0.25 && d <= want * 2.2 && open(p)) return { e: p[0], n: p[1], onStreet: true };
      }
  }
  // No spot on the street is far enough for the whole front: straight across it, or the nearest angle to that (or to
  // south) that is clear; with no street, the clearest side.
  const clearance = (p: [number, number]) =>
    Math.min(
      10,
      ...others.map((o) =>
        Math.hypot(Math.max(o.minE - p[0], 0, p[0] - o.maxE), Math.max(o.minN - p[1], 0, p[1] - o.maxN)),
      ),
    );
  for (const scale of DISTANCES) {
    const found: { p: [number, number]; side: number }[] = [];
    for (let side = 0; side < 360; side += 15) {
      const u = unit(toward + (side > 180 ? side - 360 : side));
      const dist = reaches(target, u) + fitGap(target, i.heightM, u, lens);
      const p: [number, number] = [c[0] + u[0] * dist * scale, c[1] + u[1] * dist * scale];
      if (open(p)) found.push({ p, side: Math.abs(side > 180 ? side - 360 : side) });
    }
    if (!found.length) continue;
    found.sort((a, b) => (near ? a.side - b.side : clearance(b.p) - clearance(a.p) || a.side - b.side));
    return { e: found[0]!.p[0], n: found[0]!.p[1], onStreet: false };
  }
  // Boxed in on every side: the same distance on the street's side, whatever is there.
  const u = unit(toward);
  const dist = reaches(target, u) + fitGap(target, i.heightM, u, lens);
  return { e: c[0] + u[0] * dist, n: c[1] + u[1] * dist, onStreet: false };
}
