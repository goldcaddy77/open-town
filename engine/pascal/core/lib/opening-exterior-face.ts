// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { isNativeWall } from '../schema/element-base-kinds'
import { type WallFace } from '../schema/nodes/wall'
import { WindowNode } from '../schema/nodes/window'
import { AnyNode } from '../schema/types'
import { roomSideFaces } from '../systems/wall/wall-room-sides'

type Opening = Pick<
  WindowNode,
  'parentId' | 'wallId' | 'roofSegmentId' | 'dormerId' | 'side' | 'rotation'
>

/** The unoccupied face; ambiguous walls retain the placement face. Generated roof faces face out on a. */
export function openingExteriorFace(
  opening: Opening,
  nodes: Readonly<Record<string, AnyNode>>,
): WallFace {
  if (opening.roofSegmentId || opening.dormerId) return 'a'
  const wallId = opening.wallId ?? opening.parentId
  if (wallId && isNativeWall(nodes[wallId])) {
    const outside = roomSideFaces(nodes, wallId).outside
    if (outside) return outside
  }
  if (opening.side) return opening.side === 'front' ? 'a' : 'b'
  return Math.cos(opening.rotation?.[1] ?? 0) >= 0 ? 'a' : 'b'
}
