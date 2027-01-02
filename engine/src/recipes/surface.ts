// The `surface` recipe: flat paving over a polygon, for driveways, walks and patios, and level water. A `cut` driveway draws
// no paving here: the ground draws its floor and walls (see `Ground`). On real ground (`groundPaves`) the ground draws
// all flat paving too, split along the outline (`pavingsOf`); this recipe then draws water only. Same ring, same triangles.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { planDriveway, ringCcw, triangulate, triangulateWithHoles } from "../driveway";
import { polygonArea } from "../ground";
import { featurePaint, lieOnRoad, PAINT_FIT_M, PAINT_HEX, PAINT_LIFT_M, roadHeight } from "./line";
import { geometrySteps } from "./slices";
import {
  type Built,
  defineSteppedRecipe,
  polygonsOf,
  type RecipeContext,
  type RecipeStep,
  ringsOf,
} from "./types";
import { buildWater, WATER_LOOK_NAME } from "./water";

/** Paving sits this far above the ground so it never fights it, metres. */
export const SURFACE_LIFT_M = 0.02;

/** Longest triangle side kept on ground that is not a plane, metres. */
const MAX_SIDE_M = 2.5;
/** Ground within this of a plane over a triangle's corners counts as flat, metres: paving is cut only where the land bends by more. */
const FLAT_M = 0.03;

type P = readonly [number, number];

/** How closely paving follows the height under it: how far above it, how far off a plane it may be, and the longest side kept. */
interface Fit {
  liftM: number;
  flatM: number;
  maxSideM: number;
}
/** Paving on the ground. */
const LOOSE: Fit = { liftM: SURFACE_LIFT_M, flatM: FLAT_M, maxSideM: MAX_SIDE_M };
/** Paving on the road: 3 cm above its top, cut to within 6 mm of the crown. */
const ON_ROAD: Fit = { liftM: PAINT_LIFT_M, flatM: PAINT_FIT_M, maxSideM: 1 };

/** Whether the ground over a triangle is a plane, tested on a lattice of 15 points. */
function planar(t: readonly [P, P, P], ground: (e: number, n: number) => number, flatM = FLAT_M): boolean {
  const h = t.map((v) => ground(v[0], v[1])) as [number, number, number];
  for (let i = 0; i <= 4; i++)
    for (let j = 0; i + j <= 4; j++) {
      const [u, v] = [i / 4, j / 4];
      const w = 1 - u - v;
      const e = t[0][0] * w + t[1][0] * u + t[2][0] * v;
      const n = t[0][1] * w + t[1][1] * u + t[2][1] * v;
      if (Math.abs(ground(e, n) - (h[0] * w + h[1] * u + h[2] * v)) > flatM) return false;
    }
  return true;
}

/** A triangle, split in four while it is long and the ground under it is not a plane. */
function split(
  t: readonly [P, P, P],
  ground: (e: number, n: number) => number,
  fit: Fit = LOOSE,
): (readonly [P, P, P])[] {
  const side = Math.max(
    Math.hypot(t[1][0] - t[0][0], t[1][1] - t[0][1]),
    Math.hypot(t[2][0] - t[1][0], t[2][1] - t[1][1]),
    Math.hypot(t[0][0] - t[2][0], t[0][1] - t[2][1]),
  );
  if (side <= fit.maxSideM || planar(t, ground, fit.flatM)) return [t];
  const m = (a: P, b: P): P => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const [ab, bc, ca] = [m(t[0], t[1]), m(t[1], t[2]), m(t[2], t[0])];
  return [
    [t[0], ab, ca],
    [ab, t[1], bc],
    [ca, bc, t[2]],
    [ab, bc, ca],
  ].flatMap((x) => split(x as [P, P, P], ground, fit));
}

/** An outline bigger than this is a body of water, not paving, whatever the layer says, square metres. */
export const LEVEL_AREA_M2 = 2000;

/** The height of a level body: a low quantile of the ground along its shore, so one stray low vertex does not sink it. */
export function shoreLevel(ring: readonly P[], ground: (e: number, n: number) => number): number {
  const h = ring.map((v) => ground(v[0], v[1])).sort((a, b) => a - b);
  return h[Math.floor((h.length - 1) * 0.1)] ?? 0;
}

/** How far a water's skirt reaches under its edge at the least, metres. */
const WATER_SKIRT_M = 0.5;
/** How far out from its edge the ground is looked at for the skirt, metres. */
const WATER_LOOK_M = [0, 0.5, 1, 1.5];

/**
 * A level body of water as the ground and the surface both see it: its outline, as `surfaceTriangles` draws it,
 * and the height of its low shore on the scan (`scan`, not the land after the water has set it).
 */
export function waterOf(
  ring: readonly [number, number][],
  scan: (e: number, n: number) => number,
  /** The level the release carries for this outline; without one (an older release) it is worked out from `scan`. */
  published?: number,
): { polygon: P[]; level: number } {
  const polygon = planDriveway(ring, {}).ring;
  return { polygon, level: published ?? shoreLevel(polygon, scan) };
}

/** The property that carries the one level a water outline stands at, metres above the datum. */
export const WATER_LEVEL_KEY = "water.level_m";

/** The level a feature carries, when it carries one. */
export function publishedLevel(f: ChunkFeature): number | undefined {
  const v = f.properties[WATER_LEVEL_KEY];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/**
 * Flat triangle list [e, h, -n] for one outline; on sloping ground the triangles are cut to follow it.
 * A `level` outline (water) is not cut: its triangles are the outline's own, all at the one height of its low
 * shore (`ground` is then the scan), so a pond of any size is a few triangles and lies level. With `land` (the ground
 * as drawn, which gives way to the water) a skirt hangs under its edge down to that ground, so no gap shows at the shore.
 */
export function surfaceTriangles(
  ring: readonly [number, number][],
  ground: (e: number, n: number) => number,
  level = false,
  land?: (e: number, n: number) => number,
  onRoad = false,
  holes: readonly (readonly [number, number][])[] = [],
  /** The level a level body stands at when the release carries one; otherwise its low shore on `ground`. */
  published?: number,
) {
  const fit = onRoad ? ON_ROAD : LOOSE;
  const pos: number[] = [];
  const q = planDriveway(ring, {}).ring;
  const flatAt = level ? (published ?? shoreLevel(q, ground)) : 0;
  // A level body with islands is cut around them, so nothing floats on an island.
  const tris: (readonly [P, P, P])[] =
    level && holes.length
      ? triangulateWithHoles(q, holes)
      : triangulate(q).map((t) => [q[t[0]]!, q[t[1]]!, q[t[2]]!] as const);
  for (const tri of tris) {
    if (level) {
      for (const v of tri) pos.push(v[0], flatAt + SURFACE_LIFT_M, -v[1]);
      continue;
    }
    for (const piece of split(tri, ground, fit))
      for (const v of piece) pos.push(v[0], ground(v[0], v[1]) + fit.liftM, -v[1]);
  }
  if (level && land) {
    const top = flatAt + SURFACE_LIFT_M;
    // The ring as ccw: outside is on the right of each edge.
    const hang = (v: P, out: P) => {
      let low = Number.POSITIVE_INFINITY;
      for (const d of WATER_LOOK_M) low = Math.min(low, land(v[0] + out[0] * d, v[1] + out[1] * d));
      return Math.min(top - WATER_SKIRT_M, low - 0.1);
    };
    // Each island ring is walked the other way round, so `out` points into the island.
    const islands = holes.map((h) => ringCcw(h)).filter((h) => h.length >= 3);
    const rings = [q, ...islands.map((h) => h.reverse() as P[])];
    for (const ring of rings)
      for (let i = 0; i < ring.length; i++) {
        const [a, b] = [ring[i]!, ring[(i + 1) % ring.length]!];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 1e-9) continue;
        const out: P = [(b[1] - a[1]) / len, -(b[0] - a[0]) / len];
        const [la, lb] = [hang(a, out), hang(b, out)];
        for (const [v, y] of [
          [a, la],
          [b, lb],
          [b, top],
          [a, la],
          [b, top],
          [a, top],
        ] as const)
          pos.push(v[0], y, -v[1]);
      }
  }
  return pos;
}

/** Whether an outline is a body of water: the layer names the water look or says `level`, or it is over 2,000 m² and the layer does not say otherwise. */
export function isWater(ring: readonly [number, number][], spec: RenderSpec): boolean {
  if (lieOnRoad(spec)) return false;
  return (
    spec.look === WATER_LOOK_NAME ||
    spec.level === true ||
    (spec.level !== false && polygonArea(ring) > LEVEL_AREA_M2)
  );
}

/** The bodies of water a layer of `surface` features draws, as the ground must open and set itself to them. */
export function watersOf(
  features: readonly ChunkFeature[],
  spec: RenderSpec,
  frame: RecipeContext["frame"],
  scan: (e: number, n: number) => number,
): { polygon: P[]; level: number; holes?: [number, number][][] }[] {
  const out: { polygon: P[]; level: number; holes?: [number, number][][] }[] = [];
  for (const f of features)
    for (const { ring, holes } of polygonsOf(f, frame))
      if (
        !planDriveway(ring, {
          kind: f.properties["driveway.kind"],
          garage_drop_m: f.properties["driveway.garage_drop_m"],
        }).cut &&
        isWater(ring, spec)
      )
        out.push({ ...waterOf(ring, scan, publishedLevel(f)), ...(holes.length ? { holes } : {}) });
  return out;
}

/** Which paving wins where outlines overlap, by the kind of thing the layer holds: a driveway over a walk over a patio. */
export const PAVING_RANK: Readonly<Record<string, number>> = { driveway: 0, walk: 1, patio: 2 };
/** The rank of a layer's kind that is not listed: after the patios. */
export const PAVING_RANK_OTHER = 3;

/**
 * The flat paving a layer of `surface` features lays on the ground: every outline that is not water and not a cut
 * driveway (the ground draws that one), as the ground splits itself along it. `index` is the feature's place in the layer.
 */
export function pavingsOf(
  features: readonly ChunkFeature[],
  spec: RenderSpec,
  frame: RecipeContext["frame"],
): { polygon: P[]; index: number }[] {
  // Paint on the road lies on the road's top, which the ground does not know: the recipe draws it.
  if (lieOnRoad(spec)) return [];
  const out: { polygon: P[]; index: number }[] = [];
  features.forEach((f, index) => {
    // A feature with its own paint is drawn by the recipe in that paint, not paved into the ground.
    if (featurePaint(f, spec)) return;
    for (const { ring } of polygonsOf(f, frame)) {
      const plan = planDriveway(ring, {
        kind: f.properties["driveway.kind"],
        garage_drop_m: f.properties["driveway.garage_drop_m"],
      });
      if (!plan.cut && !isWater(ring, spec)) out.push({ polygon: plan.ring, index });
    }
  });
  return out;
}

export const surface = defineSteppedRecipe({
  name: "surface",
  *steps(
    features: ChunkFeature[],
    spec: RenderSpec,
    ctx: RecipeContext,
  ): Generator<number | RecipeStep, Built> {
    const onRoad = lieOnRoad(spec);
    const lifted = onRoad
      ? roadHeight(
          ctx,
          features.flatMap((f) => ringsOf(f, ctx.frame).flat()),
        )
      : null;
    const pos: number[] = [];
    const owners: number[] = [];
    // The outlines of the bodies of water, for the shore the water look reflects.
    const waters: { ring: [number, number][]; holes: [number, number][][] }[] = [];
    // A layer that names `color_from` draws each paint as its own mesh; one that does not draws one, as always.
    const painted = new Map<string, { pos: number[]; owners: number[] }>();
    // In a streamed town a body of water is drawn once by its id, whichever squares hold it (see `streaming/waters.ts`).
    const shared: { mesh: THREE.Mesh; index: number }[] = [];
    for (const [i, f] of features.entries()) {
      const shareId = ctx.waters && spec.look === WATER_LOOK_NAME ? f.properties._id : undefined;
      const mine: number[] = [];
      // This body's own outlines, for the shore its shared water reflects.
      const outlines: typeof waters = [];
      let sharing = false;
      const paint = featurePaint(f, spec);
      const into = paint ? (painted.get(paint) ?? { pos: [], owners: [] }) : { pos, owners };
      if (paint) painted.set(paint, into);
      for (const { ring, holes } of polygonsOf(f, ctx.frame)) {
        // A cut that Ground takes is drawn by Ground; a cut with no usable drop or outline is flat paving.
        const plan = planDriveway(ring, {
          kind: f.properties["driveway.kind"],
          garage_drop_m: f.properties["driveway.garage_drop_m"],
        });
        if (plan.cut) continue;
        const level = isWater(ring, spec);
        if (level) {
          waters.push({ ring, holes });
          outlines.push({ ring, holes });
        }
        // On real ground the ground draws flat paving, split along the outline, so nothing here can lie above it.
        if (ctx.groundPaves && !level && !onRoad && !paint) continue;
        // Water is level at its low shore on the scan, and its skirt hangs to the land the ground draws.
        const scan = ctx.scanHeight ?? ctx.groundHeight;
        if (level && typeof shareId === "string") {
          sharing = true;
          // A body some square has made is not triangulated again.
          if (ctx.waters!.has(shareId)) continue;
          const own = surfaceTriangles(
            ring,
            scan,
            true,
            ctx.scanHeight ? ctx.groundHeight : undefined,
            false,
            holes,
            publishedLevel(f),
          );
          for (const v of own) mine.push(v);
          continue;
        }
        const tri = level
          ? surfaceTriangles(
              ring,
              scan,
              true,
              ctx.scanHeight ? ctx.groundHeight : undefined,
              false,
              holes,
              publishedLevel(f),
            )
          : surfaceTriangles(ring, lifted ?? ctx.groundHeight, false, undefined, onRoad);
        // A loop, not `push(...tri)`: a spread of a long list overflows the call stack.
        for (const v of tri) into.pos.push(v);
        for (let k = 0; k < tri.length / 9; k++) into.owners.push(i);
      }
      if (sharing && (mine.length || ctx.waters!.has(shareId as string)))
        shared.push({ mesh: ctx.waters!.use(shareId as string, mine, ctx, outlines), index: i });
      yield 1;
    }
    const group = new THREE.Group();
    group.name = "surface";
    if (pos.length && spec.look === WATER_LOOK_NAME) {
      const made = yield* geometrySteps({ position: { values: pos, size: 3 } }, pos.length / 9, "sphere");
      const water = buildWater(pos, ctx, made, waters);
      group.add(water.mesh);
      return {
        object: group,
        pickables: [{ mesh: water.mesh, owner: (face) => owners[face] ?? -1 }],
        features,
        animate: water.animate,
        settle: water.settle,
        waterHeightAt: water.heightAt,
      };
    }
    const pickables: Built["pickables"] = shared.map(({ mesh, index }) => ({ mesh, owner: () => index }));
    const layerColor = typeof spec.color === "string" ? spec.color : "#8d8b86";
    const parts = [
      { pos, owners, color: layerColor },
      ...[...painted].map(([name, p]) => ({ ...p, color: PAINT_HEX[name as keyof typeof PAINT_HEX] })),
    ];
    for (const part of parts) {
      if (!part.pos.length) continue;
      const g = yield* geometrySteps({ position: { values: part.pos, size: 3 } }, part.pos.length / 9);
      const mesh = new THREE.Mesh(
        g,
        new THREE.MeshLambertMaterial({
          color: part.color,
          side: THREE.DoubleSide,
          // Paint on the road is pulled toward the camera in depth, so it does not shimmer against the road far off.
          ...(onRoad ? { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 } : {}),
        }),
      );
      mesh.receiveShadow = true;
      group.add(mesh);
      // Paint on the road is not a tap target: a tap there reaches the road beneath it.
      if (!onRoad) pickables.push({ mesh, owner: (face) => part.owners[face] ?? -1 });
    }
    return { object: group, pickables, features };
  },
});
