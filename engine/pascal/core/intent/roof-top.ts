// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { roofSegmentPlace, turned } from '../node-behaviors/roof-segment-surfaces'
import { isNativeRoof, isNativeWall } from '../schema/element-base-kinds'
import { RoofSegmentNode } from '../schema/nodes/roof-segment'
import { WallNode } from '../schema/nodes/wall'
import { AnyNode } from '../schema/types'
import { coveredStoreyId } from '../services/roof-level'
import { attachedWalls } from '../systems/roof/roof-plate'
import { type IntentGet } from './derived'

type Nodes = Readonly<Record<string, AnyNode>>

type Point = readonly [number, number]

/** Whether a node's top is attached to a roof. */
export const underRoof = (node: AnyNode | undefined): node is WallNode & { top: object } =>
  isNativeWall(node) && node.top?.feature === 'underside'

/** How near (m) a wall comes to a roof's underside where it stands in for the roof's own wall. */
const FILLS = 0.01

const fills = (wall: AnyNode | undefined, roofId: string) =>
  underRoof(wall) && wall.top.target === roofId && wall.top.offset >= -FILLS

/** The sides of a segment that a straight line in the building's plan runs along, in its frame. */
function sidesAlong(segment: RoofSegmentNode, line: { start: Point; end: Point }, get: IntentGet) {
  const place = roofSegmentPlace(segment, get)
  const reach = Math.max(segment.wallThickness, 0.01)
  const local = ([x, z]: Point) => turned(x - place.x, z - place.z, -place.yaw)
  const [a, b] = [local(line.start), local(line.end)]
  return ([0, 1] as const).flatMap((across) =>
    [-1, 1].flatMap((side) => {
      const at = (side * (across ? segment.depth : segment.width)) / 2
      if (Math.max(Math.abs(a[across] - at), Math.abs(b[across] - at)) > reach) return []
      const ends = [a[1 - across]!, b[1 - across]!].sort((p, q) => p - q) as [number, number]
      return [{ axis: across ? ('z' as const) : ('x' as const), at, from: ends[0], to: ends[1] }]
    }),
  )
}

/** The stretches of a segment's own walls whose place a wall attached to its roof fills. */
export function roofWallsFilled(segment: RoofSegmentNode, nodes: Nodes) {
  const roof = nodes[segment.parentId ?? '']
  if (!isNativeRoof(roof)) return []
  return [...new Set([roof.parentId, coveredStoreyId(nodes, roof)])]
    .flatMap((id) => attachedWalls(roof, nodes, id ?? ''))
    .filter((wall) => fills(wall, roof.id))
    .flatMap((wall) => sidesAlong(segment, wall, (id) => nodes[id]))
}
