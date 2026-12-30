// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { WallNode } from '../../schema/nodes/wall'
import { calculateJunctionIntersections, calculateLevelMiters, pointOnWallSegment, type Junction, type WallIntersections, type WallMiterData, wallEndKey } from './wall-mitering'

type End = 'start' | 'end'

type Port = End | 'through'

export interface WallPort {
  wall: WallNode
  port: Port
  order: number
}

function isPort(port: string): port is Port {
  return port === 'start' || port === 'end' || port === 'through'
}

/** Walls stand where no one join can hold them all. */
export class WallJoinError extends Error {}

function withinMillimetre(min: number, max: number) {
  return max - min <= 0.001 + Number.EPSILON * Math.max(Math.abs(min), Math.abs(max))
}

export function wallJunction(
  members: WallPort[],
  projection?: { retainThrough?: string },
): Junction | undefined {
  members.sort((a, b) => a.order - b.order)
  const first = members[0]
  if (!first || first.port === 'through') return
  const [x, y] = first.wall[first.port]
  const meetingPoint = { x, y }
  let minX = x,
    maxX = x,
    minY = y,
    maxY = y
  const ends = new Set<string>()
  const connectedWalls: Junction['connectedWalls'] = []
  for (const { wall, port } of members) {
    if (port === 'through') {
      if (ends.has(wall.id)) throw Error('Wall cannot pass through its own junction')
      if (!pointOnWallSegment(meetingPoint, wall)) {
        if (projection && projection.retainThrough !== wall.id) continue
        throw Error(
          'The junction must stay on the wall it meets. Move the junction or detach the end first.',
        )
      }
      connectedWalls.push({ wall, endType: 'passthrough' })
    } else {
      const [px, py] = wall[port]
      minX = Math.min(minX, px)
      maxX = Math.max(maxX, px)
      minY = Math.min(minY, py)
      maxY = Math.max(maxY, py)
      ends.add(wall.id)
      connectedWalls.push({ wall, endType: port })
    }
  }
  if (!(withinMillimetre(minX, maxX) && withinMillimetre(minY, maxY))) {
    throw new WallJoinError('Wall ends span more than 1 mm on an axis')
  }
  if (connectedWalls.length >= 2) return { meetingPoint, connectedWalls }
}

// A revision can replace the level or a neighbouring record without changing the
// other junctions. Retain their individual solutions, including the treatment offset.
const solved = new WeakMap<
  WallNode,
  Map<string, Map<number, { inputs: unknown[]; result: WallIntersections }>>
>()

function solveMembers(junction: Junction, padding: number) {
  const first = junction.connectedWalls[0]!
  let ends = solved.get(first.wall)
  if (!ends) {
    ends = new Map()
    solved.set(first.wall, ends)
  }
  let cache = ends.get(first.endType)
  if (!cache) {
    cache = new Map()
    ends.set(first.endType, cache)
  }
  const inputs = junction.connectedWalls.flatMap(({ wall, endType }) => [
    wall.id,
    endType,
    ...wall.start,
    ...wall.end,
    wall.thickness,
    wall.curveOffset,
    wall.justification,
    wall.frontSide,
    wall.backSide,
  ])
  const old = cache.get(padding)
  if (
    old &&
    old.inputs.length === inputs.length &&
    inputs.every((value, i) => value === old.inputs[i])
  )
    return old.result
  const result = calculateJunctionIntersections(junction, padding)
  if (cache.size >= 16) cache.clear()
  cache.set(padding, { inputs, result })
  return result
}

// Several consumers read the same ordered document projection in a single
// revision. Retain one immutable projection per first wall. Mutable previews
// still take the scalar-checked junction path.
const projections = new WeakMap<
  WallNode,
  { walls: WallNode[]; padding: number; data: WallMiterData }
>()

function frozenPath(wall: WallNode) {
  return (
    Object.isFrozen(wall) &&
    Object.isFrozen(wall.start) &&
    Object.isFrozen(wall.end) &&
    Object.isFrozen(wall.links) &&
    (!wall.links || wall.links.every(Object.isFrozen))
  )
}

/** Render a projection, which may omit hidden walls or overlay a moving end.
 * Only unversioned paths (fences, legacy migration and isolated drafts) infer joints. */
export function calculateWallMiters(walls: WallNode[], padding = 0): WallMiterData {
  if (!walls.some((w) => Array.isArray(w.links))) return calculateLevelMiters(walls, padding)
  const first = walls[0]!
  const cached = projections.get(first)
  if (
    cached &&
    cached.padding === padding &&
    cached.walls.length === walls.length &&
    walls.every((w, i) => w === cached.walls[i])
  )
    return cached.data
  const endKeys = new Map<string, string>()
  const data: WallMiterData = { endKeys, junctions: new Map(), junctionData: new Map() }
  const lookup = new Map(walls.map((wall, i) => [wall.id as string, { wall, i }]))
  for (const [i, wall] of walls.entries()) {
    if (!wall.links?.length) continue
    for (const end of ['start', 'end'] as const) {
      const key = wallEndKey(wall.id, end)
      if (endKeys.has(key)) continue
      const members: WallPort[] = [{ wall, port: end, order: 2 * i + Number(end === 'end') }]
      for (const link of wall.links) {
        if (link.port !== end || !isPort(link.targetPort)) continue
        const peer = lookup.get(link.target)
        if (!peer || wall.parentId !== peer.wall.parentId) continue
        const port = link.targetPort
        if (
          port !== 'through' &&
          !wall[end].every((v, axis) =>
            withinMillimetre(
              Math.min(v, peer.wall[port][axis]!),
              Math.max(v, peer.wall[port][axis]!),
            ),
          )
        )
          continue
        members.push({
          wall: peer.wall,
          port,
          order:
            port === 'through' ? 2 * walls.length + peer.i : 2 * peer.i + Number(port === 'end'),
        })
      }
      const junction = wallJunction(members, {})
      if (!junction) continue
      for (const member of junction.connectedWalls)
        if (member.endType !== 'passthrough')
          endKeys.set(wallEndKey(member.wall.id, member.endType), key)
      data.junctions.set(key, junction)
      data.junctionData.set(key, solveMembers(junction, padding))
    }
  }
  if (walls.every(frozenPath)) projections.set(first, { walls: walls.slice(), padding, data })
  return data
}
