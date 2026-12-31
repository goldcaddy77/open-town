// Porches and decks: a floor out from the wall, posts, a railing or an enclosing wall, a skirt, and for a
// porch a roof that meets the wall at its stated height. Posts stand evenly along the outer edge.
// A porch's `h` is the roof's upper surface at the wall, above the porch floor; a deck's `h` is its railing height.
import { vertexShade } from "../../materials";
import { placeOnWall, sideAxes } from "../frame";
import { glassAt, rgb } from "../materials";
import type { P3 } from "../mesh";
import { bar, box, type Color, type Local, localOf, railLine, solid, world } from "./solid";
import { MAX_RISER_M, TREAD_M } from "./steps";
import type { Builder, PartCtx } from "./types";

export const FLOOR_M = 0.15;
export const POST_M = 0.14;
export const ROOF_M = 0.1;
const ROOF_OVERHANG_M = 0.15;
const SIDE_OVERHANG_M = 0.1;
const SHED_DROP = 0.12;
const GABLE_SLOPE = 0.5;
const GABLE_MAX_FRACTION = 0.3;
const SKIRT_M = 0.02;
const KNEE_M = 0.9;
/** The width of a deck's stair, and the least floor height that needs one. */
const DECK_STAIR_M = 1;
const DECK_STAIR_MIN_RISE_M = 0.1;
export const ROOF_FORMS = ["shed", "flat", "gable"] as const;

/** Centres of `n` posts, evenly spaced from one end of a width to the other, each inside it. */
export function postCentres(width: number, n: number, size = POST_M): number[] {
  if (n < 1) return [];
  if (n === 1) return [0];
  const span = width - size;
  return Array.from({ length: n }, (_, i) => -span / 2 + (span * i) / (n - 1));
}

/** How far a gable roof falls from its ridge to the eave of a porch `hw` out each side and `h` high. */
export const gableDrop = (hw: number, h: number): number =>
  Math.min(GABLE_SLOPE * hw, GABLE_MAX_FRACTION * h);

/**
 * The roof's upper surface at lateral `x` and outward `z`, with its high edge at `wallTop` on the wall. A
 * gable falls at most 30% of the porch's height `h` over its half-width `hw`, so a wide one never meets the floor.
 */
export function roofTop(form: string, wallTop: number, x: number, z: number, hw = 1, h = 2.6): number {
  if (form === "gable") return wallTop - (gableDrop(hw, h) / hw) * Math.abs(x);
  if (form === "shed") return wallTop - SHED_DROP * z;
  return wallTop;
}

type PorchPart = Parameters<Builder<"porch">>[0];
type DeckPart = Parameters<Builder<"deck">>[0];

function build(kind: "porch" | "deck", part: PorchPart | DeckPart, ctx: PartCtx) {
  const placed = placeOnWall(ctx.frame, {
    side: part.side,
    u: part.u,
    v: part.v,
    w: part.w,
    h: part.h,
    first_floor_m: ctx.first_floor_m,
  });
  if (!placed.ok) return ctx.issue(`${kind}_${placed.code}`, `${kind} ${part.id}: ${placed.message}`);
  const l: Local = localOf(placed, sideAxes(ctx.frame, part.side).dir);
  const floor = rgb(ctx.finishes[part.finish].color);
  const rail = rgb(ctx.finishes.railing.color) as Color;
  const foundation = rgb(ctx.finishes.foundation.color) as Color;
  const roofColor = rgb(ctx.finishes.roof.color) as Color;
  const glass = glassAt(0.6) as Color;
  const y0 = placed.y0;
  const hw = part.w / 2;
  const d = part.depth_m;
  const enclosed = kind === "porch" && (part as PorchPart).enclosed === true;
  const form = kind === "porch" ? ((part as PorchPart).roof_form ?? "shed") : "";
  const roofOk = kind === "porch" && (ROOF_FORMS as readonly string[]).includes(form);
  if (kind === "porch" && !roofOk)
    ctx.issue(
      "porch_roof_form_unsupported",
      `porch ${part.id}: roof form ${form} is not drawn, so it has no roof`,
    );
  const wallTop = y0 + part.h;
  const roof = (x: number, z: number) => roofTop(form, wallTop, x, z, hw, part.h);
  const under = (x: number, z: number) => roof(x, z) - ROOF_M;

  box(ctx.mesh, l, [-hw, hw], [y0 - FLOOR_M, y0], [0, d], floor as Color);
  if (part.skirt && y0 - FLOOR_M > 0.05) {
    const lo = 0;
    const hi = y0 - FLOOR_M;
    box(ctx.mesh, l, [-hw, hw], [lo, hi], [d - SKIRT_M, d], foundation);
    box(ctx.mesh, l, [-hw, -hw + SKIRT_M], [lo, hi], [0, d - SKIRT_M], foundation);
    box(ctx.mesh, l, [hw - SKIRT_M, hw], [lo, hi], [0, d - SKIRT_M], foundation);
  }
  const zp = d - POST_M / 2;
  const xs = postCentres(part.w, part.posts);
  for (const x of xs) {
    if (kind === "deck") {
      if (y0 - FLOOR_M > 0.05) bar(ctx.mesh, l, [x, 0, zp], [x, y0 - FLOOR_M, zp], POST_M, rail);
    } else if (roofOk) bar(ctx.mesh, l, [x, y0, zp], [x, Math.max(y0 + 0.1, under(x, zp)), zp], POST_M, rail);
  }
  const top = kind === "deck" ? part.h : KNEE_M;
  if (enclosed) {
    // A knee wall, then glazing up to the roof, on the outer edge and both sides.
    const edges: { a: [number, number]; b: [number, number]; out: P3 }[] = [
      { a: [-hw, d], b: [hw, d], out: [0, 0, 1] },
      { a: [-hw, 0], b: [-hw, d], out: [-1, 0, 0] },
      { a: [hw, 0], b: [hw, d], out: [1, 0, 0] },
    ];
    for (const e of edges) {
      const alongX = e.a[1] === e.b[1];
      const x = alongX ? ([e.a[0], e.b[0]] as const) : ([e.a[0] - 0.02, e.a[0] + 0.02] as const);
      const z = alongX ? ([e.a[1] - 0.02, e.a[1] + 0.02] as const) : ([e.a[1], e.b[1]] as const);
      box(ctx.mesh, l, x, [y0, y0 + KNEE_M], z, floor as Color);
      if (!roofOk) continue;
      const lo = (p: [number, number]): P3 => world(l, p[0], y0 + KNEE_M, p[1]);
      const hi = (p: [number, number]): P3 => world(l, p[0], Math.max(y0 + KNEE_M, under(p[0], p[1])), p[1]);
      const o = world(l, e.out[0], 0, e.out[2]);
      const o0 = world(l, 0, 0, 0);
      // A gable's front is glazed to the ridge: split it at the ridge so each half is flat.
      const cuts: [number, number][][] =
        form === "gable" && alongX
          ? [
              [e.a, [0, e.a[1]]],
              [[0, e.a[1]], e.b],
            ]
          : [[e.a, e.b]];
      for (const [a, b] of cuts as [[number, number], [number, number]][]) {
        const from = ctx.mesh.col.length;
        ctx.mesh.quad(lo(a), lo(b), hi(b), hi(a), [o[0] - o0[0], 0, o[2] - o0[2]], glass);
        // Sky glass, lighter toward the head: each corner takes its height up the pane.
        const y0g = y0 + KNEE_M;
        const span = Math.max(0.01, Math.max(hi(a)[1], hi(b)[1]) - y0g);
        for (let i = from; i < ctx.mesh.col.length; i += 3) {
          const c = glassAt((ctx.mesh.pos[i + 1]! - y0g) / span);
          ctx.mesh.col[i] = c[0];
          ctx.mesh.col[i + 1] = c[1];
          ctx.mesh.col[i + 2] = c[2];
        }
      }
    }
  } else if (part.railing) {
    // The stair's edge: its centre along that edge (x on the front, z on a side) and its width; the rail leaves a gap there.
    const stair = kind === "deck" ? deckStair(part as DeckPart, y0) : null;
    const edge = (e: "front" | "left" | "right", a: [number, number], b: [number, number], k: 0 | 1) => {
      const lo = Math.min(a[k], b[k]);
      const hi = Math.max(a[k], b[k]);
      const cuts =
        stair && stair.edge === e
          ? [
              [lo, stair.at - stair.w / 2],
              [stair.at + stair.w / 2, hi],
            ]
          : [[lo, hi]];
      for (const [from, to] of cuts as [number, number][])
        if (to - from > 0.01)
          railLine(
            ctx.mesh,
            l,
            k === 0 ? [from, a[1]] : [a[0], from],
            k === 0 ? [to, a[1]] : [a[0], to],
            y0,
            top,
            rail,
          );
    };
    edge("front", [-hw + POST_M / 2, d - POST_M / 2], [hw - POST_M / 2, d - POST_M / 2], 0);
    edge("left", [-hw + POST_M / 2, 0.1], [-hw + POST_M / 2, d - POST_M / 2], 1);
    edge("right", [hw - POST_M / 2, 0.1], [hw - POST_M / 2, d - POST_M / 2], 1);
  }
  if (kind === "deck") deckSteps(ctx, l, part as DeckPart, y0, floor as Color);
  if (!roofOk) return;
  const zs = [0, d + ROOF_OVERHANG_M] as const;
  // The slab's own underside is the ceiling, darker where it meets the wall's top, so a porch reads as roofed.
  // `solid` emits the underside as its third face, six corners of three floats each.
  const slab = (c: P3[]) => {
    const from = ctx.mesh.col.length;
    solid(ctx.mesh, l, c, roofColor);
    const k = vertexShade({ underEave: 0 });
    for (let i = from + 36; i < from + 54; i += 3) {
      ctx.mesh.col[i] = roofColor[0] * k;
      ctx.mesh.col[i + 1] = roofColor[1] * k;
      ctx.mesh.col[i + 2] = roofColor[2] * k;
    }
  };
  if (form === "gable") {
    for (const sgn of [-1, 1]) {
      const xe = sgn * (hw + SIDE_OVERHANG_M);
      const xr = [0, xe] as const;
      const c: P3[] = [];
      for (let i = 0; i < 8; i++) {
        const x = xr[i & 1]!;
        const z = zs[(i >> 2) & 1]!;
        const t = roof(x, z);
        c.push([x, i & 2 ? t : t - ROOF_M, z]);
      }
      slab(c);
    }
  } else {
    const xr = [-hw - SIDE_OVERHANG_M, hw + SIDE_OVERHANG_M] as const;
    const c: P3[] = [];
    for (let i = 0; i < 8; i++) {
      const x = xr[i & 1]!;
      const z = zs[(i >> 2) & 1]!;
      const t = roof(x, z);
      c.push([x, i & 2 ? t : t - ROOF_M, z]);
    }
    slab(c);
  }
}

/** Where a deck's stair stands: its edge, its centre along that edge and its width; null when it has none. */
function deckStair(
  part: DeckPart,
  y0: number,
): { edge: "front" | "left" | "right"; at: number; w: number } | null {
  if (!part.steps || y0 < DECK_STAIR_MIN_RISE_M) return null;
  const len = part.steps === "front" ? part.w : part.depth_m;
  return {
    edge: part.steps,
    at: part.steps === "front" ? 0 : part.depth_m / 2,
    w: Math.min(DECK_STAIR_M, len),
  };
}

/** Solid treads from the deck's floor down to the ground on one edge, each at most `MAX_RISER_M` below the last. */
function deckSteps(ctx: PartCtx, l: Local, part: DeckPart, y0: number, color: Color) {
  const stair = deckStair(part, y0);
  if (!stair) return;
  const risers = Math.max(1, Math.ceil(y0 / MAX_RISER_M - 1e-9));
  const hw = part.w / 2;
  for (let i = 1; i < risers; i++) {
    const top = y0 - (i * y0) / risers;
    const out: [number, number] = [(i - 1) * TREAD_M, i * TREAD_M];
    const across: [number, number] = [stair.at - stair.w / 2, stair.at + stair.w / 2];
    if (stair.edge === "front")
      box(ctx.mesh, l, across, [0, top], [part.depth_m + out[0], part.depth_m + out[1]], color);
    else {
      const sgn = stair.edge === "left" ? -1 : 1;
      const x: [number, number] = [sgn * (hw + out[0]), sgn * (hw + out[1])];
      box(ctx.mesh, l, [Math.min(...x), Math.max(...x)], [0, top], across, color);
    }
  }
}

export const porch: Builder<"porch"> = (part, ctx) => build("porch", part, ctx);
export const deck: Builder<"deck"> = (part, ctx) => build("deck", part, ctx);
