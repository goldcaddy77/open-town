// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { CeilingNode } from '../schema/nodes/ceiling'
import { ZoneNode } from '../schema/nodes/zone'
import { AnyNode, type AnyNodeId } from '../schema/types'
import { CEILING_CLAMP_MARGIN, builtCeilingHeight, getCeilingClampBound, getStoredLevelHeight } from './storey'

export const DEFAULT_LEVEL_HEIGHT = 2.5

/** The top a person gave a room, or the room it stands in; none where it keeps its storey's. */
export function roomTop(room: ZoneNode, nodes: Readonly<Record<string, AnyNode>>) {
  const host = room.hostZoneId && nodes[room.hostZoneId]
  return room.top ?? (host && host.type === 'zone' ? host.top : undefined)
}

/** That top where it is one height all over, in level-local meters; none where it follows a surface. */
export function roomFlatTop(
  room: ZoneNode,
  nodes: Readonly<Record<string, AnyNode>>,
): number | undefined {
  const top = roomTop(room, nodes)
  if (!top || !('target' in top)) return top?.value
  const level = nodes[top.target]
  return level?.type === 'level' && level.id === room.parentId
    ? getStoredLevelHeight(level) + top.offset
    : undefined
}

/** The flat top the room under a ceiling was given: the ceiling is at it, whatever height it stores. */
export function ceilingRoomTop(
  ceiling: Partial<Pick<CeilingNode, 'boundary' | 'zoneId'>>,
  nodes: Readonly<Record<string, AnyNode>>,
): number | undefined {
  const room = ceiling.boundary === 'auto' && ceiling.zoneId ? nodes[ceiling.zoneId] : undefined
  return room?.type === 'zone' ? roomFlatTop(room, nodes) : undefined
}

/**
 * Effective ceiling height in level-local meters. An explicit stored
 * `height` is the one a person gave and stays as given; what is built never
 * goes into the floor above (see {@link builtCeilingHeight}). Absent height means the ceiling follows the level top —
 * the same bound its write-clamp uses: min(storey plane, lowest
 * covering-slab underside over its polygon) − CEILING_CLAMP_MARGIN (see
 * {@link getCeilingClampBound}). Falls back to the default plane minus
 * the same margin when the owning level is unresolvable. The ceiling of a room given a flat top
 * is at that top.
 */
export function resolveCeilingHeight(
  ceiling: Pick<CeilingNode, 'height' | 'parentId' | 'polygon'> &
    Partial<Pick<CeilingNode, 'boundary' | 'holes' | 'metadata' | 'zoneId'>>,
  nodes: Record<AnyNodeId, AnyNode>,
): number {
  const given = ceilingRoomTop(ceiling, nodes)
  if (given !== undefined) return given
  if (ceiling.height != null)
    return typeof ceiling.parentId === 'string'
      ? builtCeilingHeight(ceiling as CeilingNode & { height: number; parentId: string }, nodes)
      : ceiling.height
  const bound =
    typeof ceiling.parentId === 'string'
      ? getCeilingClampBound(ceiling.parentId, nodes, ceiling.polygon)
      : Number.POSITIVE_INFINITY
  return Number.isFinite(bound) ? bound : DEFAULT_LEVEL_HEIGHT - CEILING_CLAMP_MARGIN
}
