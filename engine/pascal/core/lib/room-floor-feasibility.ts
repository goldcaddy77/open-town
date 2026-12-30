// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { boundaries, roomFace } from '../commands/structure/shared'
import { isRoomBoundary } from '../registry/room-boundaries'
import { queryNodes } from '../runtime/node-queries'
import { isNativeSlab } from '../schema/element-base-kinds'
import { AnyNode } from '../schema/types'
import { floorRoomFaces } from './floor-room-faces'
import { area, intersection, union } from './polygon-boolean'
import { autoRoomVerticalPlacements } from './room-vertical-placement'

const automaticBaseMemo = new Map<string, ReadonlyMap<string, number>>()

export function automaticRoomBaseElevations(
  nodes: Readonly<Record<string, AnyNode>>,
  levelId: string,
): ReadonlyMap<string, number> {
  const own = queryNodes(nodes, { parentId: levelId })
  const signature = JSON.stringify([
    levelId,
    [
      ...queryNodes(nodes, { type: ['site', 'building', 'level'] }),
      ...own.filter(
        (node) =>
          isRoomBoundary(node) ||
          node.type === 'zone' ||
          (isNativeSlab(node) && !node.autoFromWalls && node.boundary !== 'auto'),
      ),
    ].map((node) =>
      node.type === 'zone'
        ? {
            id: node.id,
            type: node.type,
            parentId: node.parentId,
            polygon: node.polygon,
            holes: node.holes,
            seed: node.seed,
            spaceRole: node.spaceRole,
            hasFloor: node.hasFloor,
            enclosureStatus: node.enclosureStatus,
            support: node.floor?.support,
            boundaryWallIds: node.boundaryWallIds,
            boundarySeparatorIds: node.boundarySeparatorIds,
          }
        : node,
    ),
  ])
  const hit = automaticBaseMemo.get(signature)
  if (hit) return hit
  const faces = floorRoomFaces(boundaries(nodes, levelId))
  const manual = union(
    own.flatMap((node) =>
      isNativeSlab(node) && node.boundary !== 'auto' && !node.autoFromWalls
        ? [{ outer: node.polygon, holes: node.holes }]
        : [],
    ),
  )
  const rooms = own.flatMap((zone) => {
    if (
      zone.type !== 'zone' ||
      zone.spaceRole !== 'room' ||
      zone.hasFloor === false ||
      zone.enclosureStatus === 'open' ||
      zone.floor?.support === 'open'
    )
      return []
    const face = roomFace(nodes, zone, faces)
    if (!face) return []
    const polygon = { outer: face.referencePolygon, holes: face.holes }
    return area(intersection(polygon, manual)) >= area([polygon]) * 0.6
      ? []
      : [{ ...face, id: zone.id, polygon: face.referencePolygon, zone }]
  })
  const placements = autoRoomVerticalPlacements(rooms, nodes)
  if (automaticBaseMemo.size >= 32) automaticBaseMemo.delete(automaticBaseMemo.keys().next().value!)
  automaticBaseMemo.set(signature, placements)
  return placements
}
