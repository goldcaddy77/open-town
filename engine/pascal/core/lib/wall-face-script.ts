// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { WallFaceScript, type WallFace } from '../schema/nodes/wall'
import { type WallSlabSupport } from '../systems/slab/slab-support'

const EPS = 1e-6

/** How far the face's frame stands above the wall's own origin: its lowest floor, wall-local. */
export function wallFaceBaseOffset(support: WallSlabSupport, face: WallFace): number {
  const runs = support.faceDatum[face]
  if (!runs.length) return 0
  const lowest = Math.min(
    ...runs.map((run) => Math.min(run.elevation, run.endElevation ?? run.elevation)),
  )
  return lowest - support.elevation
}

/**
 * Where a face's skirting gives way to its script, as it does at a door: the build's span along
 * the wall when the build comes down into the skirting's band (its bottom below `bandTop`, in the
 * face's frame), else null. The script wins visually where it covers the band; a splashback above
 * the skirting leaves it whole.
 */
export function wallFaceScriptSkirtingGap(
  script: WallFaceScript,
  bandTop: number,
): [number, number] | null {
  const { min, max } = script.manifest.bounds
  if (min[1] >= bandTop - EPS) return null
  return [
    Math.max(min[0], script.u0 ?? Number.NEGATIVE_INFINITY),
    Math.min(max[0], script.u1 ?? Number.POSITIVE_INFINITY),
  ]
}
