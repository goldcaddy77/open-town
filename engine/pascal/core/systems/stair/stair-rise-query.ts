// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { containsPoint } from '../../lib/polygon-boolean'
import { levelById, queryNodes, roomsOf } from '../../runtime/node-queries'
import { isNativeSlab, nativeRecord } from '../../schema/element-base-kinds'
import { LevelNode } from '../../schema/nodes/level'
import { SlabNode } from '../../schema/nodes/slab'
import { StairNode } from '../../schema/nodes/stair'
import { AnyNode, type AnyNodeId } from '../../schema/types'
import { DEFAULT_LEVEL_HEIGHT } from '../../services/level-height'
import { findLevelAboveId, getLevelElevations, getLevelFloorToFloorHeight } from '../../services/storey'
import { stairBaseElevation } from './stair-base-elevation'
import { stairArrivalOpening } from './stair-footprint'

/** The level a stair rises from: the one it names, else the one holding it. */
function stairSourceLevel(stair: StairNode, nodes: Record<string, AnyNode>): LevelNode | undefined {
  return (
    levelById(nodes, stair.fromLevelId) ??
    levelById(nodes, stair.parentId) ??
    queryNodes<LevelNode>(nodes, { type: 'level' }).find((node) =>
      (node.children ?? []).includes(stair.id),
    )
  )
}

export function resolveStairTotalRise(
  stair: StairNode,
  nodes: Record<string, AnyNode>,
  baseElevationFor = stairBaseElevation,
  legacyArrival = false,
): number {
  if (stair.totalRise !== undefined) return stair.totalRise

  const level = stairSourceLevel(stair, nodes)

  // Both destinations are absolute level-local heights, while the stair's own
  // base may be lifted onto a floor slab by the floor-stack
  // (`FloorElevationSystem` / `syncStairGroupElevation` put the group at
  // `position[1] + elected slab elevation`). The rise is measured from that
  // base, so subtract it — electing the base exactly the way the visual
  // systems do (persisted `supportSlabId` honored, uncapped election
  // otherwise) keeps base + rise landing precisely on the destination surface.
  const baseElevation = baseElevationFor(stair, nodes, level?.id ?? null)

  if (stair.deckSlabId) {
    // The deck's `elevation` IS its walking surface (level-local). A stale
    // reference (deck gone) falls through to the level-derived rise.
    const deck = nodes[stair.deckSlabId]
    if (isNativeSlab(deck))
      return (deck.elevation ?? 0.05) + (stair.top?.offset ?? 0) - baseElevation
  }

  if (!level) return DEFAULT_LEVEL_HEIGHT
  if (legacyArrival)
    return getLevelFloorToFloorHeight(level.id, nodes as Record<AnyNodeId, AnyNode>) - baseElevation
  const elevations = getLevelElevations(nodes as Record<AnyNodeId, AnyNode>)
  const requestedDestination = stair.toLevelId ? elevations.get(stair.toLevelId) : undefined
  const sourceElevation = elevations.get(level.id)
  const destinationId =
    requestedDestination &&
    sourceElevation &&
    requestedDestination.buildingId === sourceElevation.buildingId &&
    requestedDestination.ordinal > sourceElevation.ordinal
      ? stair.toLevelId!
      : findLevelAboveId(level.id, elevations)
  if (!destinationId)
    return getLevelFloorToFloorHeight(level.id, nodes as Record<AnyNodeId, AnyNode>) - baseElevation
  const opening = stairArrivalOpening(stair, nodes)
  const point: [number, number] = opening.length
    ? [
        opening.reduce((sum, vertex) => sum + vertex[0], 0) / opening.length,
        opening.reduce((sum, vertex) => sum + vertex[1], 0) / opening.length,
      ]
    : [stair.position[0], stair.position[2]]
  const covers = (polygon: [number, number][], holes: [number, number][][]) =>
    containsPoint([{ outer: polygon, holes }], point)
  const room = roomsOf(nodes, destinationId).find(
    (node) =>
      node.spaceRole === 'room' &&
      node.enclosureStatus !== 'open' &&
      node.hasFloor !== false &&
      node.floor?.support !== 'open' &&
      node.floor?.elevation !== undefined &&
      covers(node.polygon, node.holes ?? []),
  )
  const plate = queryNodes<SlabNode>(nodes, { type: 'slab', parentId: destinationId })
    .filter(nativeRecord)
    .find(
      (node) =>
        node.parentId === destinationId && node.plateRole === 'base' && covers(node.polygon, []),
    )
  const top = room?.floor?.elevation ?? plate?.elevation ?? 0
  return (
    elevations.get(destinationId)!.baseY -
    elevations.get(level.id)!.baseY +
    top +
    (stair.top?.offset ?? 0) -
    baseElevation
  )
}
