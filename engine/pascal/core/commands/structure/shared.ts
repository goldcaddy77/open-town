// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { roomPolygonKey } from '../../lib/floor-room-faces'
import { area, intersection } from '../../lib/polygon-boolean'
import { extractRooms } from '../../lib/room-graph'
import { type BoundaryNode } from '../../lib/room-topology-index'
import { type SceneNodes } from '../../lib/structure-kernel'
import { isRoomBoundary } from '../../registry/room-boundaries'
import { queryNodes } from '../../runtime/node-queries'
import { ZoneNode } from '../../schema/nodes/zone'

export type StructureNodes = SceneNodes

/** What bounds the rooms of a storey and stands on it: those a command may move, cut or replace. */
export function boundaries(nodes: StructureNodes, levelId: string): BoundaryNode[] {
  return queryNodes(nodes, { parentId: levelId }).filter(isRoomBoundary)
}

/** A mezzanine, and a room that stands open: the walls round them are of other rooms, or of none. */
export const ownsOnlySurfaces = (zone: ZoneNode) =>
  zone.floor?.support === 'open' || zone.enclosureStatus === 'open'

const faceMatches = new WeakMap<
  object,
  Map<string, ReturnType<typeof extractRooms>[number] | undefined>
>()

export function roomFace(
  nodes: StructureNodes,
  zone: ZoneNode,
  faces = extractRooms(boundaries(nodes, zone.parentId!)),
) {
  if (ownsOnlySurfaces(zone)) return undefined
  let matches = faceMatches.get(faces)
  if (!matches) {
    matches = new Map()
    faceMatches.set(faces, matches)
  }
  const key = roomPolygonKey(zone.polygon, zone.holes)
  if (matches.has(key)) return matches.get(key)
  const exact = faces.find((face) => roomPolygonKey(face.referencePolygon, face.holes) === key)
  if (exact) {
    matches.set(key, exact)
    return exact
  }
  const scored = faces.map((face) => ({
    face,
    overlap: area(
      intersection(
        { outer: zone.polygon, holes: zone.holes },
        { outer: face.referencePolygon, holes: face.holes },
      ),
    ),
  }))
  const result = scored.sort((a, b) => b.overlap - a.overlap)[0]?.overlap
    ? scored[0]!.face
    : undefined
  matches.set(key, result)
  return result
}
