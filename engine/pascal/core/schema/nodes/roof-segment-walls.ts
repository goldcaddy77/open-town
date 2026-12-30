// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { getWallFaceOffsets } from '../../systems/wall/wall-offsets'
import { getBarrelRoofProfile } from './barrel-roof'
import { RoofSegmentNode, getDutchRoofMetrics, getSegmentSlopeFrame } from './roof-segment'

/**
 * Wall-face math for roof segments — the vertical surfaces a wall-mounted
 * opening (door / window) can attach to. A segment's generated volume has
 * four vertical faces; on gable-family roofs the end faces extend past the
 * eave line into the gable (rect + triangle/pentagon, coplanar with the
 * base wall). These helpers describe each face as a 2D frame
 * (`u` along the face, `v` height above the segment base) plus the
 * placeable profile polygon, so placement tools, renderers, and CSG cut
 * builders all share one definition of "the wall under the roof".
 *
 * The numbers MUST mirror the outer wall volume built by
 * `getRoofSegmentBrushes` in the viewer's roof system
 * (`getVol(wallThickness / 2, 0, 0, …)`): the volume is the segment
 * footprint extended outward by `wallThickness / 2`, which drops the eave
 * line by `(wallThickness / 2) · tanθ` and raises the ridge by the same
 * amount so the apex stays at `wallHeight + activeRh` unless the eave
 * hits the CSG minimum. The base stays at 0; the eave is raised to at
 * least 0.05 above it to avoid sinking the shell into the supporting wall.
 */

export type RoofWallFaceId = 'front' | 'back' | 'right' | 'left'

export type RoofSegmentWallFace = {
  id: RoofWallFaceId
  /** Outward normal in segment-local space. */
  normal: [number, number, number]
  /**
   * Yaw (radians, rotation-y) mapping opening-local +Z to the outward
   * normal and opening-local +X to the face's +U direction — the same
   * frame a wall-hosted door/window uses relative to its wall mesh.
   */
  yaw: number
  /** Face length along U. */
  length: number
  /**
   * Placeable region, CCW polygon in face coords. `u ∈ [0, length]`,
   * `v` is height above the segment base (segment-local Y).
   */
  profile: [number, number][]
}

type SegmentWallInputs = Pick<
  RoofSegmentNode,
  'roofType' | 'width' | 'depth' | 'wallHeight' | 'wallThickness' | 'pitch'
> &
  Partial<
    Pick<
      RoofSegmentNode,
      | 'barrelRise'
      | 'barrelSegments'
      | 'gambrelLowerWidthRatio'
      | 'gambrelLowerHeightRatio'
      | 'mansardSteepWidthRatio'
      | 'mansardSteepHeightRatio'
      | 'dutchHipWidthRatio'
      | 'dutchHipHeightRatio'
      | 'dutchWaistLengthRatio'
    >
  >

type WallVolumeFrame = {
  /** Outer wall plane extents (footprint + wallThickness). */
  wV: number
  dV: number
  /** Eave height of the outer volume. */
  eaveY: number
  /** Ridge/peak height of the outer volume. */
  peakY: number
  /** tan(pitch) of the primary slope. */
  tanTheta: number
  hasSlope: boolean
}

function getWallVolumeFrame(node: SegmentWallInputs): WallVolumeFrame {
  const { activeRh, tanTheta } = getSegmentSlopeFrame(node)
  if (node.roofType === 'barrel')
    return {
      wV: node.width + (node.wallThickness ?? 0.1),
      dV: node.depth + (node.wallThickness ?? 0.1),
      eaveY: node.wallHeight,
      peakY: node.wallHeight + activeRh,
      tanTheta,
      hasSlope: true,
    }
  const wallThickness = node.wallThickness ?? 0.1
  const autoDrop = getWallFaceOffsets({ thickness: wallThickness }).a * tanTheta
  const wV = Math.max(0.01, node.width + wallThickness)
  const dV = Math.max(0.01, node.depth + wallThickness)
  const eaveY = Math.max(0.05, node.wallHeight - autoDrop)
  let rh = activeRh
  if (activeRh > 0) {
    rh = activeRh + autoDrop
    if (node.roofType === 'shed') rh = activeRh + 2 * autoDrop
  }
  return {
    wV,
    dV,
    eaveY,
    peakY: eaveY + Math.max(0.001, rh),
    tanTheta,
    hasSlope: activeRh > 0,
  }
}

const FACE_NORMALS: Record<RoofWallFaceId, [number, number, number]> = {
  front: [0, 0, 1],
  back: [0, 0, -1],
  right: [1, 0, 0],
  left: [-1, 0, 0],
}

const FACE_YAWS: Record<RoofWallFaceId, number> = {
  front: 0,
  back: Math.PI,
  right: Math.PI / 2,
  left: -Math.PI / 2,
}

function rectProfile(length: number, top: number): [number, number][] {
  return [
    [0, 0],
    [length, 0],
    [length, top],
    [0, top],
  ]
}

function buildFaceProfile(
  node: SegmentWallInputs,
  frame: WallVolumeFrame,
  id: RoofWallFaceId,
): [number, number][] {
  const { wV, dV, eaveY, peakY, tanTheta, hasSlope } = frame
  const isEnd = id === 'right' || id === 'left'
  const length = isEnd ? dV : wV

  if (!hasSlope) return rectProfile(length, eaveY)

  switch (node.roofType) {
    case 'barrel': {
      if (!isEnd) return rectProfile(length, node.wallHeight)
      const profile = getBarrelRoofProfile(
        node.depth,
        getSegmentSlopeFrame(node).activeRh,
        node.barrelSegments ?? 12,
      )
      // The arch springs from the eaves' centre lines, inside the walls' outer faces; the placeable
      // region stays convex by leaving out the walls' outer halves above their base corners.
      return [
        [0, 0],
        [length, 0],
        ...profile
          .reverse()
          .map(([z, y]): [number, number] => [z + length / 2, y + node.wallHeight]),
      ]
    }
    case 'gable': {
      if (!isEnd) return rectProfile(length, eaveY)
      return [
        [0, 0],
        [length, 0],
        [length, eaveY],
        [length / 2, peakY],
        [0, eaveY],
      ]
    }
    case 'gambrel': {
      if (!isEnd) return rectProfile(length, eaveY)
      // Kink ring sits at z = ±mz on the nominal footprint (see
      // getModuleFaces); both end faces are symmetric about u = length/2.
      const ratio = node.gambrelLowerWidthRatio ?? 0.5
      const mz = Math.min((node.depth / 2) * ratio, length / 2)
      const kinkY = eaveY + (length / 2 - mz) * tanTheta
      return [
        [0, 0],
        [length, 0],
        [length, eaveY],
        [length / 2 + mz, kinkY],
        [length / 2, peakY],
        [length / 2 - mz, kinkY],
        [0, eaveY],
      ]
    }
    case 'shed': {
      // Slope falls toward +Z: 'back' is the full-height wall, the end
      // faces are right trapezoids rising toward the back edge.
      if (id === 'front') return rectProfile(length, eaveY)
      if (id === 'back') return rectProfile(length, peakY)
      if (id === 'right') {
        return [
          [0, 0],
          [length, 0],
          [length, peakY],
          [0, eaveY],
        ]
      }
      return [
        [0, 0],
        [length, 0],
        [length, eaveY],
        [0, peakY],
      ]
    }
    case 'dutch': {
      const metrics = getDutchRoofMetrics(node)
      const isDutchGableFace =
        (metrics.axis === 'x' && isEnd) ||
        (metrics.axis === 'z' && (id === 'front' || id === 'back'))
      if (!isDutchGableFace) return rectProfile(length, eaveY)

      const shoulderInset =
        metrics.axis === 'x' ? metrics.shoulderInsetAlongDepth : metrics.shoulderInsetAlongWidth
      if (!(shoulderInset > 0.001)) return rectProfile(length, eaveY)

      const shoulderLo = Math.max(0, shoulderInset)
      const shoulderHi = Math.min(length, length - shoulderInset)
      if (!(shoulderHi - shoulderLo > 0.02)) return rectProfile(length, eaveY)

      return [
        [0, 0],
        [length, 0],
        [length, eaveY],
        [shoulderHi, eaveY],
        [length / 2, peakY],
        [shoulderLo, eaveY],
        [0, eaveY],
      ]
    }
    default:
      return rectProfile(length, eaveY)
  }
}

export function getRoofSegmentWallFaces(node: SegmentWallInputs): RoofSegmentWallFace[] {
  const frame = getWallVolumeFrame(node)
  return (['front', 'back', 'right', 'left'] as const).map((id) => ({
    id,
    normal: FACE_NORMALS[id],
    yaw: FACE_YAWS[id],
    length: id === 'right' || id === 'left' ? frame.dV : frame.wV,
    profile: buildFaceProfile(node, frame, id),
  }))
}

/**
 * Segment-local point → face coords. `dist` is the signed offset off the
 * outer wall plane along the face normal (0 = on the plane, positive =
 * outside the volume).
 */
export function segmentPointToRoofWallFace(
  node: SegmentWallInputs,
  id: RoofWallFaceId,
  point: [number, number, number],
): { u: number; v: number; dist: number } {
  const { wV, dV } = getWallVolumeFrame(node)
  const [x, y, z] = point
  switch (id) {
    case 'front':
      return { u: x + wV / 2, v: y, dist: z - dV / 2 }
    case 'back':
      return { u: wV / 2 - x, v: y, dist: -z - dV / 2 }
    case 'right':
      return { u: dV / 2 - z, v: y, dist: x - wV / 2 }
    case 'left':
      return { u: z + dV / 2, v: y, dist: -x - wV / 2 }
  }
}

/**
 * The face's render frame in segment-local space: a group placed at
 * `origin` and yawed by `yaw` maps face coords to segment space —
 * frame X = U (along the face), frame Y = V (height), frame Z = the
 * outward normal, with z = 0 on the WALL MID-PLANE. The mid-plane of
 * the generated wall volume lands exactly on the nominal footprint
 * (`±width/2` / `±depth/2`), so hosted children use the same position
 * conventions as wall children (openings at z = 0, wall-side items
 * pushed +thickness/2 at render time). Renderers derive this from the
 * live-override-merged segment, which is what makes hosted children
 * track segment edits live instead of jumping on commit.
 */
export function getRoofWallFaceFrame(
  node: SegmentWallInputs,
  id: RoofWallFaceId,
): { origin: [number, number, number]; yaw: number } {
  const { wV, dV } = getWallVolumeFrame(node)
  switch (id) {
    case 'front':
      return { origin: [-wV / 2, 0, node.depth / 2], yaw: FACE_YAWS.front }
    case 'back':
      return { origin: [wV / 2, 0, -node.depth / 2], yaw: FACE_YAWS.back }
    case 'right':
      return { origin: [node.width / 2, 0, dV / 2], yaw: FACE_YAWS.right }
    case 'left':
      return { origin: [-node.width / 2, 0, -dV / 2], yaw: FACE_YAWS.left }
  }
}

/** Face-frame point ([u, v, z-from-mid-plane]) → segment-local point. */
export function roofFacePointToSegment(
  node: SegmentWallInputs,
  id: RoofWallFaceId,
  point: [number, number, number],
): [number, number, number] {
  const { origin, yaw } = getRoofWallFaceFrame(node, id)
  const cos = Math.cos(yaw)
  const sin = Math.sin(yaw)
  const [u, v, z] = point
  // rotation-y: +x → (cos, 0, -sin), +z → (sin, 0, cos)
  return [origin[0] + u * cos + z * sin, origin[1] + v, origin[2] - u * sin + z * cos]
}
