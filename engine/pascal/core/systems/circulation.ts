// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { hasNativeTrait, isNativeConstruction } from '../schema/element-base-kinds'
import { ElevatorNode } from '../schema/nodes/elevator'
import { StairNode } from '../schema/nodes/stair'
import { AnyNode } from '../schema/types'
import { resolveElevatorLevels, resolveElevatorServiceLevels } from './elevator/elevator-service'
import { stairBaseElevation } from './stair/stair-base-elevation'
import { resolveStairTotalRise } from './stair/stair-rise-query'

type Member = StairNode | ElevatorNode

type Nodes = Record<string, AnyNode>

export function ownsVerticalExtent(node: unknown): node is Member {
  return isNativeConstruction(node) && hasNativeTrait(node as AnyNode, 'verticalTravel')
}

export function circulationTargets(node: AnyNode): string[] {
  if (!ownsVerticalExtent(node)) return []
  return [
    node.fromLevelId,
    node.toLevelId,
    ...(hasNativeTrait(node, 'assembly')
      ? [node.deckSlabId, node.supportSlabId, node.destinationSurfaceId]
      : [
          node.defaultLevelId,
          ...(node.servedLevelIds ?? []),
          ...(node.disabledLevelIds ?? []),
          ...(node.serviceOnlyLevelIds ?? []),
        ]),
  ].filter((id): id is string => !!id && id !== 'ground')
}

/** The stored Y is the placement offset. The binding cache records the actual limits. */
export function circulationExtent(node: Member, nodes: Nodes, baseFor = stairBaseElevation) {
  if (hasNativeTrait(node, 'assembly')) {
    const base = baseFor(node, nodes, node.parentId)
    return { base, top: base + resolveStairTotalRise(node, nodes, () => base) }
  }
  const { shaftBaseY, shaftTopY } = resolveElevatorLevels(node, nodes)
  return { base: shaftBaseY, top: shaftTopY }
}

/** A building-owned shaft already resolves in the building frame. A flight's
 * base and arrival are local to the stair's support storey. */
export function circulationMembership(node: Member, nodes: Nodes) {
  const extent = circulationExtent(node, nodes)
  if (hasNativeTrait(node, 'assembly'))
    return { ...extent, level: node.parentId, origin: undefined }
  return {
    ...extent,
    level: resolveElevatorServiceLevels(node, nodes)[0]?.id,
    origin: node.position[1],
  }
}
