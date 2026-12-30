// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

/**
 * The terrain heightfield: one regular grid of quantized heights, and the
 * only place terrain geometry is read from.
 *
 * Two invariants carry the whole design:
 *
 * 1. **Quantized to `Int16` multiples of `step`.** Heights are integers, so
 *    "is this ground flat?" is exact integer equality rather than an epsilon
 *    comparison. That is what lets the support election treat terrain as one
 *    discrete candidate (see `slab-support.ts`) instead of a float soup that
 *    never ties. `step` is metres per unit; at 0.01 the Int16 range covers
 *    ±327 m of relief, far past any building site.
 * 2. **Every read goes through `heightAt`.** Consumers never index `heights`
 *    directly. One authority means the mesh, the raycast, the placement
 *    predicate, and the tests cannot disagree about where the ground is.
 *
 * Pure data — no Three.js, per the core layer rule. The mesh built from this
 * lives in `@pascal-app/nodes`.
 */

/**
 * A regular grid of heights over the XZ plane.
 *
 * `origin` is the world XZ of sample [0,0]; sample [c,r] sits at
 * `(origin[0] + c * spacing, origin[1] + r * spacing)`. Row-major, so index
 * `r * cols + c`.
 *
 * Sized `2ⁿ+1` per side by convention (33, 65, 129, …) so a future LOD halving
 * lands on existing samples and shares edge vertices with its neighbour rather
 * than interpolating a seam.
 */
export type TerrainField = {
  /** World XZ of sample [0,0]. */
  readonly origin: readonly [number, number]
  /** Metres between adjacent samples. */
  readonly spacing: number
  readonly cols: number
  readonly rows: number
  /** Metres per `heights` unit — the quantization ladder. */
  readonly step: number
  /** Row-major quantized heights, length `cols * rows`. */
  readonly heights: Int16Array
}

/** Sample [c,r] in metres. Out-of-range indices clamp to the edge, so a
 * consumer reading just past the boundary gets the border height rather than
 * a hole — the same clamp-don't-ask rule the vertical model uses. */
export function heightAtSample(field: TerrainField, col: number, row: number): number {
  const c = Math.max(0, Math.min(field.cols - 1, Math.trunc(col)))
  const r = Math.max(0, Math.min(field.rows - 1, Math.trunc(row)))
  return (field.heights[r * field.cols + c] ?? 0) * field.step
}

/**
 * The ground height in metres at a world XZ, on the rendered triangle plane.
 *
 * This is the single read authority named in the plan. Each cell uses the same
 * `(c+1,r)`–`(c,r+1)` diagonal as `nodes/src/site/terrain-geometry.ts`, so
 * placement, picking, collision, draping, and pixels all answer the same height.
 */
export function heightAt(field: TerrainField, x: number, z: number): number {
  if (field.cols < 2 || field.rows < 2) return heightAtSample(field, 0, 0)

  const u = Math.min(field.cols - 1, Math.max(0, (x - field.origin[0]) / field.spacing))
  const v = Math.min(field.rows - 1, Math.max(0, (z - field.origin[1]) / field.spacing))
  const col = Math.min(field.cols - 2, Math.floor(u))
  const row = Math.min(field.rows - 2, Math.floor(v))
  const tc = u - col
  const tr = v - row

  const h00 = heightAtSample(field, col, row)
  const h10 = heightAtSample(field, col + 1, row)
  const h01 = heightAtSample(field, col, row + 1)
  const h11 = heightAtSample(field, col + 1, row + 1)

  if (tc + tr <= 1) return h00 + (h10 - h00) * tc + (h01 - h00) * tr
  return h11 + (h01 - h11) * (1 - tc) + (h10 - h11) * (1 - tr)
}

/**
 * Compatibility name for callers that explicitly describe a rendered surface.
 * There is intentionally no second interpolation model: `heightAt` is the
 * rendered triangle plane.
 */
export function surfaceHeightAt(field: TerrainField, x: number, z: number): number {
  return heightAt(field, x, z)
}
