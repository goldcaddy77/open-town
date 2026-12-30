// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type TerrainField } from '../../core/lib/terrain-field'

/**
 * Crossings per segment, as a backstop only.
 *
 * A real segment produces at most ~3 × the field's sample count along it — a few
 * hundred at 257². The cap exists so a caller that passes a segment spanning a
 * degenerate field (tiny `spacing`, huge extent) cannot allocate unboundedly.
 */
const MAX_CROSSINGS_PER_SEGMENT = 4096

/** Two crossings closer than this (in segment parameter) are the same vertex. */
const PARAM_EPSILON = 1e-9

/**
 * Parameters in `(0, 1)` where the segment crosses a crease of the rendered
 * surface, sorted and deduplicated.
 *
 * Exported for tests: the crease convention is the load-bearing part, and
 * asserting it on the parameter list is far sharper than inferring it from
 * vertex positions.
 */
export function creaseCrossings(
  field: TerrainField,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number[] {
  const u0 = (ax - field.origin[0]) / field.spacing
  const v0 = (az - field.origin[1]) / field.spacing
  const u1 = (bx - field.origin[0]) / field.spacing
  const v1 = (bz - field.origin[1]) / field.spacing

  const crossings: number[] = []
  // Families are clamped to the index range the surface actually creases over.
  // Outside the field the surface is the border cell's plane extruded outward, so
  // crossings out there would add vertices to a stretch that is already flat —
  // harmless geometrically, but an edge far from a fine grid would emit thousands.
  addFamily(crossings, u0, u1, 0, field.cols - 1)
  addFamily(crossings, v0, v1, 0, field.rows - 1)
  addFamily(crossings, u0 + v0, u1 + v1, 0, field.cols - 1 + (field.rows - 1))

  crossings.sort((a, b) => a - b)
  const unique: number[] = []
  for (const t of crossings) {
    const previous = unique.at(-1)
    if (previous !== undefined && t - previous <= PARAM_EPSILON) continue
    unique.push(t)
  }
  return unique
}

/**
 * Push the parameters where an affine coordinate `from → to` passes an integer in
 * `[loBound, hiBound]`.
 */
function addFamily(
  out: number[],
  from: number,
  to: number,
  loBound: number,
  hiBound: number,
): void {
  const delta = to - from
  // Parallel to this family: no crossing, whether or not it lies *on* a crease.
  // A segment running along a grid line is already inside the planes on both
  // sides, so it needs no extra vertex.
  if (Math.abs(delta) < 1e-12) return

  const lo = Math.max(loBound, Math.ceil(Math.min(from, to)))
  const hi = Math.min(hiBound, Math.floor(Math.max(from, to)))
  let emitted = 0
  for (let k = lo; k <= hi; k++) {
    const t = (k - from) / delta
    if (t <= PARAM_EPSILON || t >= 1 - PARAM_EPSILON) continue
    out.push(t)
    emitted += 1
    if (emitted >= MAX_CROSSINGS_PER_SEGMENT) return
  }
}
