// The one place source units are named. Every published value is in metres (lengths) or degrees
// (bearings); a pack declares the unit its source uses and ingest converts at the boundary.

export const LENGTH_UNITS = {
  m: 1,
  ft: 0.3048,
  us_ft: 1200 / 3937,
  cm: 0.01,
  in: 0.0254,
} as const;
export type LengthUnit = keyof typeof LENGTH_UNITS;
export const LENGTH_UNIT_NAMES = Object.keys(LENGTH_UNITS) as LengthUnit[];

export function toMetres(value: number, unit: LengthUnit): number {
  return value * LENGTH_UNITS[unit];
}

/** The tallest one step may rise, metres: the drawing's limit, and the count of steps published beside it. */
export const MAX_RISER_M = 0.19;
