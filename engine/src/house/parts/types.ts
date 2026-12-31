import type { FinishRole, Part, PartKind, Side } from "@opentown/contracts";
import type { BuildingFrame } from "../frame";
import type { Finish } from "../materials";
import type { Mesher } from "../mesh";
import type { RoofModel } from "../roof";

/** A bay a part may sit on: its place on the side and its shape. */
export interface BayHost {
  id: string;
  side: Side;
  u: number;
  w: number;
  y0: number;
  y1: number;
  depth_m: number;
  form: "square" | "canted" | "round";
}

/** What a part builder is given. Colours are looked up by role; nothing here names a colour. */
export interface PartCtx {
  frame: BuildingFrame;
  /** The home's first floor above the building's base, metres. */
  first_floor_m: number;
  /** Eave height above the building's base, metres. */
  wall_height_m: number;
  /** The highest point of the roof above the base, metres: nothing but a chimney rises past it. */
  top_m: number;
  /** The drawn main roof. */
  roof: RoofModel;
  /** The roof part's eave and rake overhang, metres (0 with no roof part). */
  overhang_m: number;
  /** The home's share of the part's side as `u` from its left end, or null when it holds the whole side. */
  span: [number, number] | null;
  /** Whether a wall point (with its outward normal) lies in this home's share of the front axis. */
  owns(p: readonly [number, number], normal: readonly [number, number]): boolean;
  /** Doors and garage doors already placed on the part's side, in `u` and height above the base. */
  doors: { id: string; u0: number; u1: number; y0: number; y1: number }[];
  /** Windows on the part's side, in `u` and height above the base. */
  windows: { id: string; u0: number; u1: number; y0: number; y1: number; shutters: boolean; self: boolean }[];
  /** Bays on the part's side, in `u` and height above the base. */
  bays: BayHost[];
  finishes: Record<FinishRole, Finish>;
  mesh: Mesher;
  /** A phone: raised pieces are drawn flat, one face each, and cast no shadow of their own. */
  lowPower: boolean;
  /** A builder may refuse a part; the reason is listed as an issue. */
  issue(code: string, message: string): void;
}

export type Builder<K extends PartKind> = (part: Extract<Part, { kind: K }>, ctx: PartCtx) => void;
