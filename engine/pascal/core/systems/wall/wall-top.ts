// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { RAILING_GUARD_HEIGHT } from '../../schema/nodes/railing-wall'
import { WallNode, WallTopProfilePoint } from '../../schema/nodes/wall'

/**
 * Minimum wall body height in meters. Governs both the wall height
 * arrow's lower drag bound and the slab-elevation clamp: a slab may not
 * rise past `storeyHeight - MIN_WALL_HEIGHT` while a plane-bound wall
 * elects it as its base, or the wall's extrusion (plane minus base)
 * would collapse below this minimum.
 */
export const MIN_WALL_HEIGHT = 0.5

export const MIN_WALL_END_HEIGHT = 0.01

/**
 * Clamps a wall's end-height offset so the lower end of the wall never
 * collapses below `minEndHeight` (0.01 m by default).
 */
export function clampWallEndHeightOffset(
  endHeightOffset: number | undefined,
  bodyHeight: number,
  minEndHeight = MIN_WALL_END_HEIGHT,
): number {
  if (!endHeightOffset) return 0
  const maxNegativeOffset = -(Math.max(minEndHeight, bodyHeight) - minEndHeight)
  const clamped = Math.max(endHeightOffset, maxNegativeOffset)
  return clamped === 0 ? 0 : clamped
}

export function wallFollowsStorey(
  wall: Pick<WallNode, 'height' | 'supportSlabId' | 'wallType' | 'top' | 'topProfile'>,
  authoredStoreyHeight: number | null,
): boolean {
  // A railing is a guard as tall as itself, never the storey (36 in when it says nothing).
  if (wall.top !== undefined || wall.topProfile || wall.wallType === 'railing') return false
  return (
    wall.height == null ||
    (authoredStoreyHeight !== null &&
      wall.supportSlabId !== 'ground' &&
      Math.abs(wall.height - authoredStoreyHeight) <= 1e-6)
  )
}

/**
 * The top edge of a wall along its own line: heights above its base at chord fractions `t`, from its
 * start to its end, straight between two. A flat or sloped top is its two ends; a shaped one has a
 * point wherever it turns. The one form every reader of a top that is not flat goes by.
 */
export type WallTopLine = readonly WallTopProfilePoint[]

/** The fields of a wall's top that are worked out while it follows something. */
export const wallTopShown = ['height', 'topProfile'] as const

/** A wall as what works out its top is given it: without the top it shows, which it cannot read. */
export type WallFollower = Omit<WallNode, (typeof wallTopShown)[number]>

export type WallTopFields = Partial<Pick<WallNode, 'height' | 'endHeightOffset' | 'topProfile'>>

/** The height of a top line at `t`; `beyond` carries its first and last pieces on past the ends. */
export function wallTopAt(line: WallTopLine, t: number, beyond = false): number {
  const next = line.findIndex((point) => point.t >= t)
  const to = Math.max(1, next < 0 ? line.length - 1 : next)
  const [a, b] = [line[to - 1]!, line[to]!]
  const along = (t - a.t) / Math.max(b.t - a.t, 1e-9)
  const height = a.height + (b.height - a.height) * (beyond ? along : clamp01(along))
  return beyond ? Math.max(height, Math.min(MIN_WALL_END_HEIGHT, a.height, b.height)) : height
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value))

/** The part of a top line between `from` and `to`, measured anew from 0 to 1. */
export function wallTopPiece(line: WallTopLine, from: number, to: number): WallTopProfilePoint[] {
  return [
    { t: 0, height: wallTopAt(line, from) },
    ...line
      .filter(({ t }) => t > from + 1e-7 && t < to - 1e-7)
      .map(({ t, height }) => ({ t: (t - from) / (to - from), height })),
    { t: 1, height: wallTopAt(line, to) },
  ]
}

export const highestWallTop = (line: WallTopLine): number =>
  Math.max(...line.map(({ height }) => height))

/** Whether a wall's top takes a shape of its own, a gable's say: no roof stands on one. */
export const hasOwnShape = (wall: WallTopFields): boolean =>
  !!wall.topProfile && !wallTopIsLevel(wall)

/** Whether a wall's top is one height all along it. */
export const wallTopIsLevel = ({ topProfile, endHeightOffset = 0 }: WallTopFields): boolean =>
  topProfile
    ? highestWallTop(topProfile) - lowestWallTop(topProfile) <= 1e-4
    : Math.abs(endHeightOffset) <= 1e-5

/** The lowest height of a top line between two places on it. */
export const lowestWallTop = (line: WallTopLine, from = 0, to = 1): number =>
  Math.min(...wallTopPiece(line, from, to).map(({ height }) => height))

/** A top line no lower than `floor`: it turns where it comes up from it. */
export const raisedLine = (line: WallTopLine, floor: number): WallTopProfilePoint[] =>
  line.flatMap((point, i) => {
    const next = line[i + 1]
    const kept = { t: point.t, height: Math.max(floor, point.height) }
    if (!next || point.height < floor === next.height < floor) return [kept]
    const along = (floor - point.height) / (next.height - point.height)
    return [kept, { t: point.t + (next.t - point.t) * along, height: floor }]
  })

/** The stored shape at the wall's height, which is its highest point; undefined for a plain top. */
function shapedTop(wall: Pick<WallNode, 'height' | 'topProfile'>): WallTopLine | undefined {
  const shape = wall.topProfile
  if (!shape) return undefined
  const lift = (wall.height ?? highestWallTop(shape)) - highestWallTop(shape)
  if (Math.abs(lift) < 1e-9) return shape
  return raisedLine(
    shape.map(({ t, height }) => ({ t, height: height + lift })),
    MIN_WALL_END_HEIGHT,
  )
}

/**
 * Wall-top inversion (vertical building model): a wall with no stored
 * `height` is plane-bound — its top sits at the storey plane (level-local
 * Y = the level's stored height), so a slab lifting the wall's base makes
 * the wall shorter, never taller, and no gap can open at the top of a
 * level. An explicit height equal to the authored storey height expresses the
 * same storey-top intent, even when the resolved plane is clamped or lifted.
 * Other explicit walls stand on their elected support; ground-hosted walls
 * always retain their authored body height.
 *
 * Returns the top in level-local Y (same frame as `electedBase`) at chord fraction `t`
 * ($t = 0$ is the start, $t = 1$ the end); a sloped or raked top differs along the wall.
 */
export function resolveWallTop(
  wall: Pick<
    WallNode,
    'height' | 'supportSlabId' | 'wallType' | 'top' | 'topProfile' | 'endHeightOffset'
  >,
  storeyHeight: number,
  electedBase: number,
  authoredStoreyHeight: number | null = storeyHeight,
  t = 0,
  coveringTop = Number.POSITIVE_INFINITY,
): number {
  const shape = shapedTop(wall)
  if (shape) return electedBase + wallTopAt(shape, t)
  // Only a railing reaches the fallback with no height of its own.
  const top = wall.top
    ? Math.min(wall.top.value ?? electedBase + (wall.height ?? 0), coveringTop)
    : wallFollowsStorey(wall, authoredStoreyHeight)
      ? storeyHeight
      : electedBase + (wall.height ?? RAILING_GUARD_HEIGHT)
  if (!wall.endHeightOffset) return top
  return top + clampWallEndHeightOffset(wall.endHeightOffset, top - electedBase) * t
}

/** {@link resolveWallTop} all along the wall, as heights over the elected base. */
export function resolveWallTopLine(
  wall: Parameters<typeof resolveWallTop>[0],
  storeyHeight: number,
  electedBase: number,
  authoredStoreyHeight: number | null = storeyHeight,
  coveringTop = Number.POSITIVE_INFINITY,
): WallTopLine {
  return (
    shapedTop(wall) ??
    [0, 1].map((t) => ({
      t,
      height:
        resolveWallTop(wall, storeyHeight, electedBase, authoredStoreyHeight, t, coveringTop) -
        electedBase,
    }))
  )
}
