// The main roof as a height function, in metres above the building's base. It mirrors `buildingSolid`
// (the roof of the carried shell), so a part that must meet the roof meets the roof that is drawn.
// Also the `roof` part's override of the estimated form and ridge. Pure.
import { House } from "@opentown/contracts";
import { toEngine } from "../adapters/frame";
import { longAxisBearing } from "../recipes/building-form";
import type { V2 } from "./frame";

export const ROOF_FORMS = ["flat", "gable", "hip", "shed"] as const;
export type RoofFormName = (typeof ROOF_FORMS)[number];
export const isRoofForm = (f: unknown): f is RoofFormName => ROOF_FORMS.includes(f as RoofFormName);

export interface RoofModel {
  form: RoofFormName;
  eave_m: number;
  top_m: number;
  /** False for a flat roof, or one too shallow to build as pitched. */
  pitched: boolean;
  /** Roof surface above the base at a point (east, north); extends past the footprint on the same planes. */
  height(p: V2): number;
  /**
   * The polygon cut by every roof plane, as `clippedRoof` in `engine/oc/residential.mjs` does: one piece for
   * each plane, holding the part of the polygon where that plane is the lowest. Each piece lies on one plane.
   */
  clip(poly: readonly V2[]): V2[][];
  /**
   * Fractions strictly between 0 and 1 along p to q where the lowest roof plane changes (ridge, hip and
   * valley creases, the top cap): the same pairwise plane intersections `buildingSolid` splits its edges at.
   */
  breaks(p: V2, q: V2): number[];
}

/** Sorted fractions strictly inside (0, 1), with those within 1e-9 of each other (or of an end) dropped. */
export function uniqueFractions(fs: readonly number[]): number[] {
  const out: number[] = [];
  for (const f of [...fs].sort((a, b) => a - b))
    if (f > 1e-9 && f < 1 - 1e-9 && (out.length === 0 || f - out[out.length - 1]! > 1e-9)) out.push(f);
  return out;
}

/** The part of the polygon where `fn` is not negative (one Sutherland-Hodgman step). */
function halfPlane(poly: readonly V2[], fn: (p: V2) => number): V2[] {
  const cut: V2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const [s, t] = [poly[i]!, poly[(i + 1) % poly.length]!];
    const [m, n] = [fn(s), fn(t)];
    if (m >= 0) cut.push(s);
    if (m >= 0 !== n >= 0)
      cut.push([s[0] + ((t[0] - s[0]) * m) / (m - n), s[1] + ((t[1] - s[1]) * m) / (m - n)]);
  }
  return cut;
}

function area(poly: readonly V2[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [p, q] = [poly[i]!, poly[(i + 1) % poly.length]!];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) / 2;
}

/** The same decisions as `buildingSolid`: the same minimum eave, flat below 0.4 m of rise, flat when narrow. */
export function roofModel(
  ring: readonly V2[],
  form: RoofFormName,
  eave_m: number,
  top_m: number,
  ridge_bearing_deg: number | null,
): RoofModel {
  const eave = Math.max(0.5, eave_m);
  const top = Math.max(top_m, eave_m);
  const flat: RoofModel = {
    form,
    eave_m: eave,
    top_m: top,
    pitched: false,
    height: () => top,
    clip: (poly) => [[...poly]],
    breaks: () => [],
  };
  const rise = top - eave;
  if (form === "flat" || rise < 0.4 || ring.length < 3) return flat;
  const bearing = (((ridge_bearing_deg ?? longAxisBearing(ring as V2[])) % 360) * Math.PI) / 180;
  const a = Math.sin(bearing);
  const c = Math.cos(bearing);
  const U = ([x, y]: V2) => x * a + y * c;
  const V = ([x, y]: V2) => y * a - x * c;
  const us = ring.map(U);
  const vs = ring.map(V);
  const [left, right] = [Math.min(...us), Math.max(...us)];
  const [low, high] = [Math.min(...vs), Math.max(...vs)];
  const half = (high - low) / 2;
  // `buildingSolid` makes the same test, in its own unit.
  if (toEngine(half) < 1) return flat;
  const slope = rise / half;
  const endSlope = rise / Math.min(half, (right - left) / 2);
  const sides = [(p: V2) => V(p) - low, (p: V2) => high - V(p)];
  const ends = [(p: V2) => U(p) - left, (p: V2) => right - U(p)];
  const planes: ((p: V2) => number)[] =
    form === "shed"
      ? [(p) => eave + (rise / (2 * half)) * sides[0]!(p)]
      : form === "hip"
        ? [
            ...sides.map((d) => (p: V2) => eave + slope * d(p)),
            ...ends.map((d) => (p: V2) => eave + endSlope * d(p)),
          ]
        : sides.map((d) => (p: V2) => eave + slope * d(p));
  const height = (p: V2) => Math.min(top, ...planes.map((f) => f(p)));
  const all = [...planes, () => top];
  return {
    form,
    eave_m: eave,
    top_m: top,
    pitched: true,
    height,
    breaks: (p, q) => {
      const out: number[] = [];
      for (let j = 0; j < all.length; j++)
        for (let k = 0; k < j; k++) {
          const m = all[j]!(p) - all[k]!(p);
          const n = all[j]!(q) - all[k]!(q);
          if (m * n >= 0) continue;
          const f = m / (m - n);
          const pt: V2 = [p[0] + f * (q[0] - p[0]), p[1] + f * (q[1] - p[1])];
          if (Math.abs(all[j]!(pt) - height(pt)) < 1e-6) out.push(f);
        }
      return uniqueFractions(out);
    },
    clip: (poly) => {
      const pieces: V2[][] = [];
      for (const f of all) {
        let cell: V2[] = [...poly];
        for (const g of all) if (g !== f && cell.length > 2) cell = halfPlane(cell, (p) => g(p) - f(p));
        if (area(cell) > 1e-9) pieces.push(cell);
      }
      return pieces;
    },
  };
}

export interface RoofOverride {
  id: string;
  form: RoofFormName;
  ridge_bearing_deg: number;
  overhang_m: number;
}

/**
 * The first `roof` part's form and ridge, or null when the house has none (or its form is not one the
 * engine draws): the building then keeps the estimated roof. `front_bearing_deg` is the snapped bearing of
 * the front. A ridge `along` the front runs parallel to the front wall; `across` runs at right angles to it.
 */
export function roofOverride(house: unknown, front_bearing_deg: number): RoofOverride | null {
  const parsed = House.safeParse(house);
  if (!parsed.success) return null;
  for (const { part } of parsed.data.parts) {
    if (part.kind !== "roof") continue;
    if (!isRoofForm(part.form)) return null;
    const turn = part.ridge === "along" ? 90 : 0;
    return {
      id: part.id,
      form: part.form,
      ridge_bearing_deg: (((front_bearing_deg + turn) % 180) + 180) % 180,
      overhang_m: part.overhang_m,
    };
  }
  return null;
}
