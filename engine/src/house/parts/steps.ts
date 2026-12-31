// Steps: solid treads from the door's floor down to the ground, straight or turning, with an optional
// platform at the door and railings. `stairLayout` is the whole geometry as numbers, so a test can ask where
// a run ends. The stair stays off every door on its wall: one that would cover a door is dropped and listed.
import { MAX_RISER_M } from "@opentown/contracts";
import { placeOnWall, sideAxes } from "../frame";
import { rgb } from "../materials";
import { bar, box, type Color, type Local, localOf, railLine } from "./solid";
import type { Builder } from "./types";

export { MAX_RISER_M };
export const TREAD_M = 0.28;
export const RAIL_M = 0.9;
const STEP_TOL_M = 0.01;
const RAIL_POST_M = 0.09;

export interface Tread {
  /** Along `u` from the stair's centre, and out from the wall. */
  x: [number, number];
  z: [number, number];
  /** Top of the tread above the ground the run starts from. */
  top: number;
}

export interface Flight {
  /** The way up the flight goes, as (x, z) unit vector, and where its lowest tread edge starts. */
  up: [number, number];
  treads: Tread[];
}

export interface Layout {
  rise: number;
  risers: number;
  riser_m: number;
  /** The platform at the door: depth out from the wall, at the top height. */
  platform: Tread | null;
  /** A turning run's square landing, between its two flights; null on a straight run. */
  turn: Tread | null;
  /** Which way the run turns, as -1 (left) or 1 (right), or 0 when straight. */
  turnSign: number;
  /** The sloped flights, each a run of treads from the top down; the landing is not one of them. */
  flights: Flight[];
  /** The middle of the outer edge of the last tread. */
  end: [number, number];
  /** Every solid piece, in order from the door down. */
  all: Tread[];
}

/**
 * The run of a stair `width` wide dropping `rise` metres, its top at height `top`. A straight run is one
 * flight out from the wall. A turning run goes out, crosses a square landing and turns `left` or `right`
 * (as seen from outside facing the wall); the landing is one of the treads. Under three treads it cannot
 * turn, and runs straight. A single riser with no platform is one tread, so it still has something to stand on.
 */
export function stairLayout(
  width: number,
  rise: number,
  run: "straight" | "left" | "right",
  landing: number,
  top = rise,
): Layout {
  const risers = Math.max(1, Math.ceil(rise / MAX_RISER_M - 1e-9));
  const riser = rise / risers;
  const count = risers - 1;
  const hw = width / 2;
  const platform: Tread | null = landing > 0 ? { x: [-hw, hw], z: [0, landing], top } : null;
  const flights: Flight[] = [];
  const all: Tread[] = platform ? [platform] : [];
  const h = (i: number) => top - i * riser;
  const turning = run !== "straight" && count >= 3;
  let end: [number, number] = [0, landing];
  let turn: Tread | null = null;
  let turnSign = 0;
  if (!turning) {
    const f: Flight = { up: [0, -1], treads: [] };
    for (let i = 1; i <= count; i++)
      f.treads.push({ x: [-hw, hw], z: [landing + (i - 1) * TREAD_M, landing + i * TREAD_M], top: h(i) });
    if (!f.treads.length && !platform) f.treads.push({ x: [-hw, hw], z: [0, TREAD_M], top });
    if (f.treads.length) flights.push(f);
    all.push(...f.treads);
    end = [0, landing + f.treads.length * TREAD_M];
  } else {
    const a = Math.ceil((count - 1) / 2);
    const b = count - 1 - a;
    const s = run === "left" ? -1 : 1;
    const f1: Flight = { up: [0, -1], treads: [] };
    for (let i = 1; i <= a; i++)
      f1.treads.push({ x: [-hw, hw], z: [landing + (i - 1) * TREAD_M, landing + i * TREAD_M], top: h(i) });
    const z0 = landing + a * TREAD_M;
    turn = { x: [-hw, hw], z: [z0, z0 + width], top: h(a + 1) };
    turnSign = s;
    const f2: Flight = { up: [-s, 0], treads: [] };
    for (let j = 1; j <= b; j++) {
      const x0 = s * (hw + (j - 1) * TREAD_M);
      const x1 = s * (hw + j * TREAD_M);
      f2.treads.push({ x: [Math.min(x0, x1), Math.max(x0, x1)], z: [z0, z0 + width], top: h(a + 1 + j) });
    }
    for (const f of [f1, f2]) if (f.treads.length) flights.push(f);
    all.push(...f1.treads, turn, ...f2.treads);
    end = [s * (hw + b * TREAD_M), z0 + width / 2];
  }
  return { rise, risers, riser_m: riser, platform, turn, turnSign, flights, end, all };
}

/**
 * Whether a stair's solids block a door: any piece touching the wall, within the door's width, whose solid
 * span (from `bottom` up to its top) overlaps the door's span from sill to head.
 */
export function coversDoor(
  layout: Layout,
  uCentre: number,
  door: { u0: number; u1: number; y0: number; y1: number },
  bottom: number,
): boolean {
  return layout.all.some((t) => {
    const reachesWall = t.z[0] <= STEP_TOL_M;
    const across = uCentre + t.x[0] < door.u1 - STEP_TOL_M && uCentre + t.x[1] > door.u0 + STEP_TOL_M;
    return reachesWall && across && t.top > door.y0 + STEP_TOL_M && bottom < door.y1 - STEP_TOL_M;
  });
}

export const steps: Builder<"steps"> = (part, ctx) => {
  const placed = placeOnWall(ctx.frame, {
    side: part.side,
    u: part.u,
    v: part.v,
    w: part.w,
    h: part.h,
    first_floor_m: ctx.first_floor_m,
  });
  if (!placed.ok) return ctx.issue(`steps_${placed.code}`, `steps ${part.id}: ${placed.message}`);
  const top = placed.y0;
  const uCentre = part.u + part.w / 2;
  const layout = stairLayout(part.w, part.rise_m, part.run, part.landing_m, top);
  const bottom = top - part.rise_m;
  const blocked = ctx.doors.find((d) => coversDoor(layout, uCentre, d, bottom));
  if (blocked)
    return ctx.issue("steps_cover_door", `steps ${part.id} would cover ${blocked.id}, so they are not drawn`);
  const l: Local = localOf(placed, sideAxes(ctx.frame, part.side).dir);
  const color = rgb(ctx.finishes[part.finish].color);
  const rail = rgb(ctx.finishes.railing.color) as Color;
  for (const t of layout.all) box(ctx.mesh, l, t.x, [bottom, t.top], t.z, color);
  if (part.railing === "none") return;
  const want = (hand: "left" | "right") => part.railing === "both" || part.railing === hand;
  const inset = RAIL_POST_M / 2;
  // As seen walking up a flight, right of (dx, dz) is (-dz, dx).
  for (const f of layout.flights) {
    const first = f.treads[0]!;
    const last = f.treads.at(-1)!;
    const alongX = Math.abs(f.up[0]) > 0.5;
    const centre = (t: Tread): [number, number] => [(t.x[0] + t.x[1]) / 2, (t.z[0] + t.z[1]) / 2];
    const depth = (t: Tread) => (alongX ? t.x[1] - t.x[0] : t.z[1] - t.z[0]) / 2;
    const half = (alongX ? first.z[1] - first.z[0] : first.x[1] - first.x[0]) / 2 - inset;
    const [cx, cz] = centre(first);
    const [ex, ez] = centre(last);
    for (const hand of ["left", "right"] as const) {
      if (!want(hand)) continue;
      const sign = hand === "right" ? 1 : -1;
      const sx = -f.up[1] * sign * half;
      const sz = f.up[0] * sign * half;
      // From the upper edge of the first tread to the lower edge of the last.
      const up: [number, number, number] = [
        cx + sx + f.up[0] * depth(first),
        first.top + (layout.risers > 1 ? layout.riser_m : 0) + RAIL_M,
        cz + sz + f.up[1] * depth(first),
      ];
      const low: [number, number, number] = [
        ex + sx - f.up[0] * depth(last),
        last.top + RAIL_M,
        ez + sz - f.up[1] * depth(last),
      ];
      bar(ctx.mesh, l, up, low, 0.06, rail);
      // A platform's own rail ends in the post at the head of the flight.
      if (f !== layout.flights[0] || !layout.platform)
        bar(ctx.mesh, l, [up[0], first.top, up[2]], up, RAIL_POST_M, rail);
      bar(ctx.mesh, l, [low[0], last.top, low[2]], low, RAIL_POST_M, rail);
    }
  }
  // The platform's sides, and the turn's open edges: never the edge a flight enters or leaves by.
  const rim = (t: Tread, a: [number, number], b: [number, number]) =>
    railLine(ctx.mesh, l, a, b, t.top, RAIL_M, rail);
  const hw = part.w / 2 - inset;
  const pf = layout.platform;
  if (pf) {
    const zEnd = pf.z[1];
    if (want("left")) rim(pf, [-hw, inset], [-hw, zEnd]);
    if (want("right")) rim(pf, [hw, inset], [hw, zEnd]);
  }
  const t = layout.turn;
  if (t) {
    const s = layout.turnSign;
    const zFar = t.z[1] - inset;
    // The edge opposite the exit, on the hand that edge lies on (+x is the right hand going up the first flight).
    if (want(s === 1 ? "left" : "right")) {
      rim(t, [-s * hw, t.z[0]], [-s * hw, zFar]);
      rim(t, [-s * hw, zFar], [s * hw, zFar]);
    }
  }
};
