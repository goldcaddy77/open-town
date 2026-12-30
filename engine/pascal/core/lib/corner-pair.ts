// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { isNativeWall, isNativeWindow } from '../schema/element-base-kinds'
import { WallNode } from '../schema/nodes/wall'
import { WindowNode } from '../schema/nodes/window'
import { PortLink } from '../schema/port-link'
import { AnyNode } from '../schema/types'

type Nodes = Readonly<Record<string, AnyNode>>

export type WallEnd = 'start' | 'end'

/** How close a wall's end must be to a point to meet there (m). */
const AT = 1e-3

/** How close a window's edge must be to its wall's end to be one side of a corner pair (m). */
const REACHES = 0.01

/** A corner this close to folded back or to straight is no corner (degrees). */
export const DEGENERATE_CORNER_DEG = 10

/** Whether two walls meeting at `angle` (degrees) make a corner a window can wrap. */
export const isWrappableAngle = (angle: number) =>
  angle >= DEGENERATE_CORNER_DEG && angle <= 180 - DEGENERATE_CORNER_DEG

/**
 * Whether the glass of a window fuses at a corner: a fixed, rectangular, framed window's does. The
 * other families keep their frames, so their sides meet at the frames as at a post.
 */
export const fusesAtCorner = (
  window: Pick<WindowNode, 'windowType' | 'openingShape' | 'openingKind' | 'source'>,
) =>
  !window.source &&
  window.openingKind !== 'opening' &&
  (window.windowType ?? 'fixed') === 'fixed' &&
  (window.openingShape ?? 'rectangle') === 'rectangle'

const distance = (a: readonly number[], b: readonly number[]) =>
  Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!)

export const wallLengthOf = (wall: WallNode) => distance(wall.start, wall.end)

export const wallEndPoint = (wall: WallNode, end: WallEnd) =>
  end === 'start' ? wall.start : wall.end

/** The angle two walls make at the corner they share, between their directions away from it. */
export function cornerAngle(
  a: { wall: WallNode; end: WallEnd },
  b: { wall: WallNode; end: WallEnd },
) {
  const away = ({ wall, end }: { wall: WallNode; end: WallEnd }) => {
    const [from, to] = end === 'start' ? [wall.start, wall.end] : [wall.end, wall.start]
    const length = distance(from, to)
    return [(to[0] - from[0]) / length, (to[1] - from[1]) / length]
  }
  const [u, v] = [away(a), away(b)]
  const cos = Math.max(-1, Math.min(1, u[0]! * v[0]! + u[1]! * v[1]!))
  return (Math.acos(cos) * 180) / Math.PI
}

/** Whether a window's edge reaches `end` of its wall. */
export function windowReachesEnd(nodes: Nodes, window: WindowNode, end: WallEnd): boolean {
  const wall = nodes[window.parentId ?? '']
  return isNativeWall(wall) && Math.abs(windowEndGap(wall as WallNode, window, end)) <= REACHES
}

/** How far a window's edge is from an end of its wall (m); negative past it. */
export function windowEndGap(wall: WallNode, window: WindowNode, end: WallEnd): number {
  return end === 'start'
    ? window.position[0] - window.width / 2
    : wallLengthOf(wall) - (window.position[0] + window.width / 2)
}

/**
 * A window's corner pair: its wall, the end it runs to, the partner on the other wall and the
 * angle between the walls; null when it has none. A `corner` that no longer makes one is no pair:
 * the partner gone or not naming it back, either side moved off its corner, or the walls no longer
 * meeting there on one level at an angle a window wraps.
 */
export function cornerPair(nodes: Nodes, window: WindowNode) {
  const corner = window.corner
  const partner = corner ? nodes[corner.partnerId] : undefined
  if (!corner || !isNativeWindow(partner)) return null
  const other = partner as WindowNode
  if (other.corner?.partnerId !== window.id) return null
  if (
    !windowReachesEnd(nodes, window, corner.end) ||
    !windowReachesEnd(nodes, other, other.corner.end)
  )
    return null
  const [wall, partnerWall] = [nodes[window.parentId ?? ''], nodes[other.parentId ?? '']]
  if (!isNativeWall(wall) || !isNativeWall(partnerWall) || wall.id === partnerWall.id) return null
  if (
    wall.parentId !== partnerWall.parentId ||
    distance(
      wallEndPoint(wall as WallNode, corner.end),
      wallEndPoint(partnerWall as WallNode, other.corner.end),
    ) > AT
  )
    return null
  // Legacy walls have no authored incidences. Once present, coincident
  // geometry alone cannot keep a deliberately unlinked corner wrapped.
  const links = (wall as { links?: PortLink[] }).links
  const back = (partnerWall as { links?: PortLink[] }).links
  if (links || back) {
    const connected = (row: PortLink[] | undefined, port: WallEnd, target: string, end: WallEnd) =>
      row?.some(
        (link) =>
          link.mode === 'linked' &&
          link.port === port &&
          link.target === target &&
          link.targetPort === end,
      )
    if (
      !connected(links, corner.end, partnerWall.id, other.corner.end) ||
      !connected(back, other.corner.end, wall.id, corner.end)
    )
      return null
  }
  const angle = cornerAngle(
    { wall: wall as WallNode, end: corner.end },
    { wall: partnerWall as WallNode, end: other.corner.end },
  )
  if (!isWrappableAngle(angle)) return null
  return {
    wall: wall as WallNode,
    end: corner.end,
    partner: other,
    partnerWall,
    angle,
    post: corner.post,
  }
}
