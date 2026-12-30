// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { isNativeStairSegment } from '../../schema/element-base-kinds'
import { StairNode } from '../../schema/nodes/stair'
import { StairSegmentNode } from '../../schema/nodes/stair-segment'
import { AnyNode } from '../../schema/types'
import { resolveStairArcDimensions } from './stair-layout'
import { resolveStairWinder } from './stair-winder'

type SegmentTransform = {
  position: [number, number, number]
  rotation: number
}

/**
 * XZ rotation in the stair geometry convention (equivalent to rotating by
 * `-angle` in standard math): positive `angle` turns local +Z toward +X. Every
 * stair helper — slab openings, floor-plan emitter, this footprint — shares it,
 * so anchors line up with the rendered stair.
 */
export function rotateXZ(x: number, z: number, angle: number): [number, number] {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  return [x * cos + z * sin, -x * sin + z * cos]
}

/**
 * Cumulative per-segment transforms for a straight (segment-chained) stair.
 * Each flight attaches to the previous segment's end; `attachmentSide` rotates
 * the chain ±90° (left / right) or continues straight (front). Positions are in
 * the stair's local frame (before the stair's own `position` / `rotation`).
 */
export function computeSegmentTransforms(
  segments: readonly (Pick<StairSegmentNode, 'width' | 'length' | 'height' | 'attachmentSide'> &
    Partial<Pick<StairSegmentNode, 'stepCount' | 'winder'>>)[],
): SegmentTransform[] {
  const transforms: SegmentTransform[] = []
  let currentX = 0
  let currentY = 0
  let currentZ = 0
  let currentRot = 0

  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]
    if (!segment) continue

    if (index === 0) {
      transforms.push({ position: [currentX, currentY, currentZ], rotation: currentRot })
      continue
    }

    const previous = segments[index - 1]
    if (!previous) continue

    let attachX = 0
    let attachZ = 0
    let rotationDelta = 0

    const winder = previous.winder
      ? resolveStairWinder({ ...previous, stepCount: previous.stepCount ?? 1 })
      : null
    if (winder) {
      attachX = winder.exit.position[0]
      attachZ = winder.exit.position[2]
      rotationDelta = winder.exit.rotation
    } else
      switch (segment.attachmentSide) {
        case 'front':
          attachX = 0
          attachZ = previous.length
          break
        case 'left':
          attachX = previous.width / 2
          attachZ = previous.length / 2
          rotationDelta = Math.PI / 2
          break
        case 'right':
          attachX = -previous.width / 2
          attachZ = previous.length / 2
          rotationDelta = -Math.PI / 2
          break
      }

    const [deltaX, deltaZ] = rotateXZ(attachX, attachZ, currentRot)
    currentX += deltaX
    currentY += previous.height
    currentZ += deltaZ
    currentRot += rotationDelta

    transforms.push({ position: [currentX, currentY, currentZ], rotation: currentRot })
  }

  return transforms
}

export function stairSegments(stair: StairNode, nodes: Readonly<Record<string, AnyNode>>) {
  return (stair.children ?? [])
    .map((id) => nodes[id])
    .filter((segment) => isNativeStairSegment(segment))
}

export function stairArrivalOpening(
  stair: StairNode,
  nodes: Readonly<Record<string, AnyNode>>,
): [number, number][] {
  let start: [number, number]
  let end: [number, number]
  if (stair.stairType === 'straight') {
    const segments = stairSegments(stair, nodes)
    const segment = segments.at(-1)
    const transform = computeSegmentTransforms(segments).at(-1)
    if (!segment || !transform) return []
    const winder = resolveStairWinder(segment)
    const point = (x: number): [number, number] => {
      const [localX, localZ] = winder
        ? (() => {
            const [dx, dz] = rotateXZ(x, 0, winder.exit.rotation)
            return [winder.exit.position[0] + dx, winder.exit.position[2] + dz]
          })()
        : [x, segment.length]
      const [dx, dz] = rotateXZ(localX!, localZ!, transform.rotation)
      return [transform.position[0] + dx, transform.position[2] + dz]
    }
    start = point(-segment.width / 2)
    end = point(segment.width / 2)
  } else {
    const layout = resolveStairArcDimensions(stair, 0)
    const inner = layout.innerRadius
    const outer = layout.outerRadius
    const angle = layout.sweepAngle / 2 + layout.landingSweep
    start = [Math.cos(angle) * inner, Math.sin(angle) * inner]
    end = [Math.cos(angle) * outer, Math.sin(angle) * outer]
  }
  // Straddle the arrival line so wall-face clipping and edge tolerances do not close the gap.
  const length = Math.hypot(end[0] - start[0], end[1] - start[1])
  const nx = (-(end[1] - start[1]) / length) * 0.15
  const nz = ((end[0] - start[0]) / length) * 0.15
  return [
    [start[0] + nx, start[1] + nz],
    [end[0] + nx, end[1] + nz],
    [end[0] - nx, end[1] - nz],
    [start[0] - nx, start[1] - nz],
  ].map(([x, z]) => {
    const [dx, dz] = rotateXZ(x!, z!, stair.rotation)
    return [stair.position[0] + dx, stair.position[2] + dz]
  })
}
