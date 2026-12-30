// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { isNativeWall } from '../../schema/element-base-kinds'
import { ItemNode } from '../../schema/nodes/item'
import { WallNode } from '../../schema/nodes/wall'
import { AnyNode } from '../../schema/types'
import { getWallArcData, isCurvedWall } from './wall-curve'
import { type Point2D } from './wall-mitering'
import { getWallBodyCenterOffset, getWallFaceOffsets, type WallJustification } from './wall-offsets'

type WallFrame = Pick<WallNode, 'thickness' | 'justification'>

type WallLine = WallFrame & Pick<WallNode, 'start' | 'end'>

function offsetLine(wall: WallLine, offset: number): { start: Point2D; end: Point2D } {
  const start = { x: wall.start[0], y: wall.start[1] }
  const end = { x: wall.end[0], y: wall.end[1] }
  const dx = end.x - start.x
  const dy = end.y - start.y
  const length = Math.hypot(dx, dy)
  if (offset === 0 || length < 1e-9) return { start, end }
  const nx = (-dy / length) * offset
  const ny = (dx / length) * offset
  return {
    start: { x: start.x + nx, y: start.y + ny },
    end: { x: end.x + nx, y: end.y + ny },
  }
}

export function getWallBodyLine(wall: WallLine): { start: Point2D; end: Point2D } {
  return offsetLine(wall, getWallBodyCenterOffset(wall))
}

export function getWallLocalFaceZ(wall: WallFrame, face: WallJustification): number {
  // The viewer rotates XZ by -atan2(dy, dx), mapping the left normal to +z.
  return getWallFaceOffsets(wall)[face]
}

/**
 * The local z the viewer seats a wall-mounted item at in its host's frame, or null when the host
 * leaves the stored `position[2]` alone. A wall item stands that far off the wall body's mid-plane;
 * a wall-side item sits on the face it hangs from (`side`), of a wall or a roof segment's wall,
 * whose face frame shares the wall's mid-plane convention.
 */
export function getWallMountedItemZ(
  item: Pick<ItemNode, 'asset' | 'position' | 'side' | 'surfaceBinding'>,
  host: AnyNode | null | undefined,
): number | null {
  if (item.asset.attachTo === 'wall') {
    return isNativeWall(host) ? item.position[2] + getWallBodyCenterOffset(host) : null
  }
  if (item.asset.attachTo !== 'wall-side') return null
  const face = item.side === 'front' ? 'a' : 'b'
  if (isNativeWall(host))
    // The face of a curved wall is at another place in its frame all along it; a binding knows where.
    return item.surfaceBinding && isCurvedWall(host) ? null : getWallLocalFaceZ(host, face)
  if (host?.type === 'roof-segment') {
    return getWallLocalFaceZ({ thickness: host.wallThickness }, face)
  }
  return null
}

/**
 * Which physical face a point on the wall mesh lies on, from wall-local
 * coordinates (x along the chord, z toward its left) — never from the material
 * a face happens to draw with. Curved walls use the arc's own frame, so a point
 * near an arc end is judged against the curve, not the chord. Returns null for
 * caps and tops (the surface normal is not across the wall) and for points too
 * close to the body centre to call.
 */
export function getWallFaceAtLocalPoint(
  wall: WallLine & Pick<WallNode, 'curveOffset'>,
  localPosition: readonly [number, number, number],
  localNormal?: readonly [number, number, number],
): WallJustification | null {
  const dx = wall.end[0] - wall.start[0]
  const dz = wall.end[1] - wall.start[1]
  const length = Math.hypot(dx, dz)
  if (length < 1e-9) return null
  const tangent = { x: dx / length, y: dz / length }
  const left = { x: -tangent.y, y: tangent.x }
  const toWorld = (x: number, z: number) => ({
    x: tangent.x * x + left.x * z,
    y: tangent.y * x + left.y * z,
  })
  const [localX, , localZ] = localPosition
  let across = localZ
  let faceNormal = left
  const arc = getWallArcData(wall)
  if (arc) {
    const offset = toWorld(localX, localZ)
    const px = wall.start[0] + offset.x - arc.center.x
    const py = wall.start[1] + offset.y - arc.center.y
    const radius = Math.hypot(px, py)
    if (radius < 1e-9) return null
    // Left of a counter-clockwise arc points at its centre.
    const inward = arc.direction > 0
    across = inward ? arc.radius - radius : radius - arc.radius
    faceNormal = inward ? { x: -px / radius, y: -py / radius } : { x: px / radius, y: py / radius }
  }
  if (localNormal) {
    const normal = toWorld(localNormal[0], localNormal[2])
    if (Math.abs(normal.x * faceNormal.x + normal.y * faceNormal.y) < 0.65) return null
  }
  const fromCentre = across - getWallBodyCenterOffset(wall)
  const thickness = wall.thickness ?? 0.1
  if (Math.abs(fromCentre) < Math.max(thickness * 0.2, 0.01)) return null
  return fromCentre >= 0 ? 'a' : 'b'
}
