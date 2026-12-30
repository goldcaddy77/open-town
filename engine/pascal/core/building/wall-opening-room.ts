// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { getDoorOpeningSize } from '../lib/door-opening'
import { openingHostFacing } from '../lib/opening-casing'
import { type WallRect } from '../registry/wall-opening'
import { hasNativeTrait, isNativeDoor } from '../schema/element-base-kinds'
import { getScaledDimensions } from '../schema/nodes/item'
import { WallNode } from '../schema/nodes/wall'
import { AnyNode } from '../schema/types'
import { wallOpeningFaceBand } from './wall-opening-of'

type Nodes = Readonly<Record<string, AnyNode>>

/** 1 µm: below any buildable difference, above floating-point noise. */
export const TOUCHING = 1e-6

// Edges that meet are not an overlap, even when a decimal position lands them a hair apart.
const rectsOverlap = (a: WallRect, b: WallRect) =>
  a.left < b.right - TOUCHING &&
  a.right > b.left + TOUCHING &&
  a.bottom < b.top - TOUCHING &&
  a.top > b.bottom + TOUCHING

/**
 * What a placement hits on its wall: the child, and, when what a face-mounted door carries over
 * its head (its rail, an operator box) is what collides, whose (the child's, or that of the door
 * being placed) and its span along the wall. When a child's band and its cutout both collide, the
 * band is the one quoted: it is the wider.
 */
export type WallChildOverlap = {
  node: AnyNode
  operatorBox?: { of: 'blocking' | 'placed'; left: number; right: number }
}

/**
 * The first child of the wall (door, window, or wall-mounted item) that a rectangle centred on
 * (`clampedX`, `clampedY`) would overlap. Items store their bottom Y; doors and windows their
 * centre Y. The band a kind's `wallOpening.faceBand` gives (a face-mounted door's rail and box)
 * counts with its cutout: a child's, and that of `placed`, the node being placed, at its placement.
 */
export function findWallChildOverlap(
  wallId: string,
  nodes: Nodes,
  clampedX: number,
  clampedY: number,
  width: number,
  height: number,
  ignoreId?: string | readonly string[],
  placed?: AnyNode,
): AnyNode | null {
  return (
    findWallChildCollision(wallId, nodes, clampedX, clampedY, width, height, ignoreId, placed)
      ?.node ?? null
  )
}

/**
 * What a wall's child takes of it, as rectangles in the wall's own frame: its cutout or its body,
 * then the band it carries over that on the face, if any. Null for what takes nothing.
 */
export function wallChildSpace(child: AnyNode): [WallRect, WallRect?] | null {
  if (child.type === 'item') {
    if (child.asset.attachTo !== 'wall' && child.asset.attachTo !== 'wall-side') return null
    const [w, h] = getScaledDimensions(child)
    const [x, bottom] = child.position
    return [{ left: x - w / 2, right: x + w / 2, bottom, top: bottom + h }]
  }
  if (!hasNativeTrait(child, 'wallCut')) return null
  const size = isNativeDoor(child) ? getDoorOpeningSize(child) : { ...child, leafOffsetX: 0 }
  const centre = child.position[0] - size.leafOffsetX * openingHostFacing(child)
  const bottom = child.position[1] - child.height / 2
  const cutout = {
    left: centre - size.width / 2,
    right: centre + size.width / 2,
    bottom,
    top: bottom + size.height,
  }
  const band = wallOpeningFaceBand(child)
  return band ? [cutout, band] : [cutout]
}

/** `findWallChildOverlap`, saying whether a face band (`faceBand`) is what collides, for a refusal. */
export function findWallChildCollision(
  wallId: string,
  nodes: Nodes,
  clampedX: number,
  clampedY: number,
  width: number,
  height: number,
  ignoreId?: string | readonly string[],
  placed?: AnyNode,
): WallChildOverlap | null {
  const wallNode = nodes[wallId] as WallNode | undefined
  if (!wallNode) return null
  const cutout: WallRect = {
    left: clampedX - width / 2,
    right: clampedX + width / 2,
    bottom: clampedY - height / 2,
    top: clampedY + height / 2,
  }
  const band = placed ? wallOpeningFaceBand(placed) : null
  const rects = band ? [cutout, band] : [cutout]

  for (const childId of Array.isArray(wallNode.children) ? wallNode.children : []) {
    if (typeof ignoreId === 'string' ? childId === ignoreId : ignoreId?.includes(childId)) continue
    const child = nodes[childId]
    if (!child || child.metadata.isTransient) continue

    const own = wallChildSpace(child)
    if (!own) continue
    const [taken, childBand] = own
    if (childBand && rects.some((rect) => rectsOverlap(rect, childBand)))
      return { node: child, operatorBox: { of: 'blocking', ...alongWall(childBand) } }
    if (rectsOverlap(cutout, taken)) return { node: child }
    if (band && rectsOverlap(band, taken))
      return { node: child, operatorBox: { of: 'placed', ...alongWall(band) } }
  }
  return null
}

const alongWall = (rect: WallRect) => ({ left: rect.left, right: rect.right })

/** Whether a placement collides; a missing wall counts as blocked, as in the editor's tools. */
export function hasWallChildOverlap(
  wallId: string,
  nodes: Nodes,
  clampedX: number,
  clampedY: number,
  width: number,
  height: number,
  ignoreId?: string | readonly string[],
  placed?: AnyNode,
): boolean {
  if (!nodes[wallId]) return true
  return (
    findWallChildOverlap(wallId, nodes, clampedX, clampedY, width, height, ignoreId, placed) !==
    null
  )
}
