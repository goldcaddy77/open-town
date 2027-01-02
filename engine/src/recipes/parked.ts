// Parked cars: made-up cars along the curbs and in the driveways of a `ribbon` layer that says `parked: true`, so the
// town looks lived in. Where a whole car fits is worked out by rule (`../parked.ts`) from the roads, driveways,
// house outlines, trees and poles the town has, so the same town always gets the same rows of spaces; which of them hold
// a car, and which car, is Open Cambridge's own draw (`../render/parked-cars.ts`). What stands in the way is read from the
// features of the layers, so the order of the layers does not matter. Every car is an illustration: none is a car anyone saw.
//
// Settings of the town: `parked.fill` is the share of spaces taken, 0 to 1 (0 draws none, and loads nothing); and
// `parked.drives_on` is `right` or `left`, which way the cars on each side face.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import {
  type Box,
  type Clearances,
  clipRows,
  type ParkedRoad,
  type ParkingRow,
  planParking,
  type Side,
} from "../parked";
import { CURB_W_M } from "../way";
import { roadHeight } from "./line";
import { linesOf, num, type RecipeContext } from "./types";

/** The share of spaces taken when the town's setting says nothing. */
export const DEFAULT_FILL = 0.5;
/** A road with no width of its own, metres (as the `ribbon` recipe takes it). */
const DEFAULT_WIDTH_M = 7;

/** The town's fill: a number from 0 to 1; a number outside it is cut to it, and anything that is no number is the default. */
export function fillOf(settings: Record<string, unknown>): number {
  const v = settings["parked.fill"];
  if (v === undefined || v === null || v === "" || typeof v === "boolean") return DEFAULT_FILL;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : DEFAULT_FILL;
}

/** The side of the road the town drives on: `left`, or else `right`. */
export function drivesOnOf(settings: Record<string, unknown>): Side {
  return settings["parked.drives_on"] === "left" ? "left" : "right";
}

/** The roads of a layer that can have cars along them: every line of every feature, but a bridge or a road over another. */
export function parkedRoadsOf(
  features: readonly ChunkFeature[],
  spec: RenderSpec,
  ctx: RecipeContext,
): ParkedRoad[] {
  const roads: ParkedRoad[] = [];
  for (const f of features) {
    const layer = f.properties["road.layer"];
    if (f.properties["road.bridge"] === true || (typeof layer === "number" && layer > 0)) continue;
    const half =
      (num(f, spec, "width", "road.surface_width_m") ?? Number(spec.default_width_m ?? DEFAULT_WIDTH_M)) / 2;
    const walk = Math.max(
      num(f, spec, "sidewalk_left", "road.sidewalk_left_m") ?? 0,
      num(f, spec, "sidewalk_right", "road.sidewalk_right_m") ?? 0,
    );
    const name = f.properties["road.name"];
    linesOf(f, ctx.frame).forEach((line, k) => {
      if (line.length > 1 && half > 0)
        roads.push({
          id: `${f.properties._id}#${k}`,
          name: typeof name === "string" ? name : "",
          line,
          half,
          reach: half + CURB_W_M + walk,
        });
    });
  }
  return roads;
}

/** Whether a `ribbon` layer asks for cars along its roads. */
export const wantsParked = (spec: RenderSpec): boolean => spec.parked === true;

/** What is to be drawn: the rows of spaces, the share of them taken, and the height of the road at a point, metres. */
export interface ParkedPlan {
  rows: ParkingRow[];
  fill: number;
  heightAt(e: number, n: number): number;
}

/**
 * The cars a layer of roads takes, or null when the town's fill is 0 or no car fits. `roads` are whole roads (a road that
 * runs into the next square is not cut), `clear` is what stands in the way, from every square that reaches these roads, and
 * `inside` keeps only the cars standing in one square, so each car is drawn by one square and only one.
 */
export function parkedPlanOf(
  roads: readonly ChunkFeature[],
  spec: RenderSpec,
  ctx: RecipeContext,
  clear: Clearances,
  inside?: Box,
): ParkedPlan | null {
  const fill = fillOf(ctx.settings);
  // A fill of 0 draws nothing and never asks for Open Cambridge's code.
  if (!(fill > 0)) return null;
  const parkedRoads = parkedRoadsOf(roads, spec, ctx);
  const planned = planParking(parkedRoads, clear, drivesOnOf(ctx.settings));
  const rows = inside ? clipRows(planned, inside) : planned;
  if (!rows.length) return null;
  const height = roadHeight(
    ctx,
    parkedRoads.flatMap((r) => r.line),
  );
  return { rows, fill, heightAt: height };
}
