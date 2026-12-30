// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { WallNode } from '../../schema/nodes/wall'
import { calculateWallMiters } from './wall-joins'
import { type WallMiterData } from './wall-mitering'

/** Every document field read by the miter solver, including its curve/frame helpers. */
function miterInputs(wall: WallNode) {
  return [
    wall.id,
    ...wall.start,
    ...wall.end,
    wall.thickness,
    wall.curveOffset,
    wall.justification,
    wall.frontSide,
    wall.backSide,
    wall.links?.length,
    ...(wall.links ?? []).flatMap((l) => [l.port, l.target, l.targetPort]),
  ]
}

const levels = new Map<
  string,
  { revision: ReturnType<typeof miterInputs>[]; data: WallMiterData }
>()

/** Shared by document daylight and the live wall builder; headless records may be mutable. */
export function getCachedLevelMiters(levelId: string, walls: WallNode[]): WallMiterData {
  const cached = levels.get(levelId)
  // Capture scalar values so an in-place headless edit still invalidates the solution.
  const revision = walls.map(miterInputs)
  if (
    cached &&
    cached.revision.length === revision.length &&
    revision.every(
      (values, i) =>
        values.length === cached.revision[i]!.length &&
        values.every((value, j) => cached.revision[i]![j] === value),
    )
  )
    return cached.data
  const data = calculateWallMiters(walls)
  levels.set(levelId, { revision, data })
  if (levels.size > 128) levels.delete(levels.keys().next().value!)
  return data
}
