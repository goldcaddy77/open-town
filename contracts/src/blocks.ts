// `form.blocks`: a house written as a few overlapping blocks, each with its own walls, height and roof.
// What the estimator and the engine must agree on lives here.

export const BLOCK_ROOFS = ["flat", "shed", "gable", "hip"] as const;
export type BlockRoof = (typeof BLOCK_ROOFS)[number];

/** One block as a pack writes it: `ring` is longitude and latitude; heights are above the building's base. */
export interface HouseBlock {
  ring: [number, number][];
  eave_m: number;
  top_m: number;
  roof: BlockRoof;
  ridge_bearing_deg: number | null;
}

/** A building whose eave is under this (metres above its base) and has blocks gets its floor lowered. */
export const LOW_EAVE_M = 2.8;
/** The wall a lowered floor leaves under the eave, metres. */
export const LOW_WALL_M = 2.2;
/** A lowered floor never goes below this, metres. */
export const LOW_FLOOR_MIN_M = 0.15;

/** Whether a `form.blocks` value holds at least one entry (a refused entry still counts: the engine lists it). */
export const hasBlocks = (value: unknown): boolean => Array.isArray(value) && value.length > 0;

/**
 * The first floor height above the base for a building: the set foundation height, lowered on a low house with
 * blocks until `LOW_WALL_M` of wall is left under its eave, but never below `LOW_FLOOR_MIN_M` and never raised.
 */
export function floorHeightM(setM: number, eaveAboveBaseM: number, blocks: boolean): number {
  if (!blocks || !(eaveAboveBaseM < LOW_EAVE_M)) return setM;
  // To the millimetre, so the estimator and the engine land on the same number.
  return Math.min(setM, Math.max(LOW_FLOOR_MIN_M, Math.round((eaveAboveBaseM - LOW_WALL_M) * 1000) / 1000));
}
