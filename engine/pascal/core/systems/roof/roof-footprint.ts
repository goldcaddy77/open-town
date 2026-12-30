// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { spacesWithin, type Space } from '../../lib/detected-spaces'
import { pointInPolygon as pointInPolygon2D } from '../../lib/polygon-relations'
import { levelById } from '../../runtime/node-queries'
import { isNativeWall } from '../../schema/element-base-kinds'
import { LevelNode } from '../../schema/nodes/level'
import { WallNode } from '../../schema/nodes/wall'
import { AnyNode } from '../../schema/types'

export type RoofFootprintTarget = {
  id: string
  polygon: Array<[number, number]>
  /** The walls it stands on: a room's walls; a porch's, deck's or patio's house walls. */
  wallIds: WallNode['id'][]
  /**
   * A porch's, deck's or patio's invisible walls and railings along its outside edge: the edge the
   * roof's outer face stands on, not walls it stands on (`outdoorRoomRoofOutline`).
   */
  edgeIds?: string[]
  /** The level the room is on. */
  levelId?: LevelNode['id']
  center: [number, number]
  width: number
  depth: number
  rotation: number
  rectangular: boolean
}

function polygonArea(polygon: ReadonlyArray<readonly [number, number]>): number {
  return Math.abs(
    polygon.reduce((area, point, index) => {
      const next = polygon[(index + 1) % polygon.length]
      return next ? area + point[0] * next[1] - next[0] * point[1] : area
    }, 0) / 2,
  )
}

export function fitRoofFootprint(
  id: string,
  polygon: Array<[number, number]>,
  wallIds: WallNode['id'][],
): RoofFootprintTarget | null {
  if (polygon.length < 3) return null

  let best:
    | {
        center: [number, number]
        width: number
        depth: number
        rotation: number
        area: number
      }
    | undefined

  for (let index = 0; index < polygon.length; index++) {
    const point = polygon[index]
    const next = polygon[(index + 1) % polygon.length]
    if (!(point && next)) continue
    const rotation = Math.atan2(next[1] - point[1], next[0] - point[0])
    const cos = Math.cos(rotation)
    const sin = Math.sin(rotation)
    const rotated = polygon.map(([x, z]) => [x * cos + z * sin, -x * sin + z * cos] as const)
    const xs = rotated.map(([x]) => x)
    const zs = rotated.map(([, z]) => z)
    const minX = Math.min(...xs)
    const maxX = Math.max(...xs)
    const minZ = Math.min(...zs)
    const maxZ = Math.max(...zs)
    const width = maxX - minX
    const depth = maxZ - minZ
    const area = width * depth
    if (area <= 0 || (best && best.area <= area)) continue
    const localCenterX = (minX + maxX) / 2
    const localCenterZ = (minZ + maxZ) / 2
    best = {
      center: [localCenterX * cos - localCenterZ * sin, localCenterX * sin + localCenterZ * cos],
      width,
      depth,
      rotation: -rotation,
      area,
    }
  }

  if (!best) return null
  return {
    id,
    polygon,
    wallIds,
    center: best.center,
    width: best.width,
    depth: best.depth,
    rotation: best.rotation,
    rectangular: polygonArea(polygon) / best.area >= 0.96,
  }
}

type DetectedSpaces = Space[]

const spacesMemo = new WeakMap<LevelNode, { walls: WallNode[]; spaces: DetectedSpaces }>()

/** A level's enclosed spaces, detected again only when its walls change: a hovered pick asks every move. */
function levelSpaces(level: LevelNode, walls: WallNode[]): DetectedSpaces {
  const cached = spacesMemo.get(level)
  if (cached?.walls.length === walls.length && cached.walls.every((wall, i) => wall === walls[i]))
    return cached.spaces
  const spaces = spacesWithin(level.id, walls)
  spacesMemo.set(level, { walls, spaces })
  return spaces
}

export function resolveRoomRoofFootprintOnLevel(
  levelId: LevelNode['id'],
  nodes: Readonly<Record<string, AnyNode>>,
  point: [number, number],
): RoofFootprintTarget | null {
  const level = levelById(nodes, levelId)
  if (!level) return null
  const walls = level.children
    .map((id) => nodes[id])
    .filter((node): node is WallNode => isNativeWall(node))
  const spaces = levelSpaces(level, walls)
    .filter((space) => !space.isExterior && pointInPolygon2D(point, space.polygon))
    .sort((left, right) => polygonArea(left.polygon) - polygonArea(right.polygon))
  const space = spaces[0]
  return space ? fitRoofFootprint(space.id, space.polygon, space.wallIds) : null
}
