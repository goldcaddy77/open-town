// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type SceneNodes } from '../agent-operations/types'
import { nodeRegistry } from '../registry/registry'
import { roofFaceShapes } from '../registry/roofs'
import { levelById, queryNodes } from '../runtime/node-queries'
import { isNativeRoof, isNativeRoofSegment } from '../schema/element-base-kinds'
import { LevelNode } from '../schema/nodes/level'
import { RoofNode } from '../schema/nodes/roof'
import { AnyNode } from '../schema/types'
import { roofPlateOf } from '../systems/roof/roof-plate'
import { getLevelElevations } from './storey'

/**
 * Roofs and levels, one rule for every path that writes a roof (the editor's roof tool, the
 * agents' create_roof, plugins): a roof lives on the level directly above the storey whose walls
 * carry it. Over a building's top storey that is the building's roof level, kept above every
 * storey, so exploded and solo level views lift the roof off the plan.
 */

type Nodes = Readonly<Record<string, AnyNode>>

/** What a storey holds and a roof level must not: its structure and rooms. */
const STOREY_CONTENT: ReadonlySet<string> = new Set([
  'wall',
  'zone',
  'slab',
  'ceiling',
  'item',
  'stair',
])

/**
 * Whether a node of this kind belongs on a storey, never on a roof level: a storey's structure and
 * rooms, and every kind that stands on a floor (`capabilities.floorPlaced`: cabinets, shelves,
 * columns, …).
 */
export const isStoreyContent = (
  type: string | undefined,
  metadata: Record<string, unknown> | undefined,
): boolean =>
  type !== undefined &&
  !(type === 'item' && (metadata?.role === 'roof' || metadata?.role === 'ceiling')) &&
  (STOREY_CONTENT.has(type) || nodeRegistry.get(type)?.capabilities?.floorPlaced !== undefined)

/** Retained roof geometry participates in level presentation without becoming parametric. */
export const isRoofGeometry = (node: AnyNode | undefined): boolean =>
  isNativeRoof(node) || (node?.type === 'item' && node.metadata?.role === 'roof')

/** A level declared for its building's roofs (`metadata.role: 'roof'`). */
export function isRoofLevel(node: AnyNode | undefined): boolean {
  return (node?.type === 'level' ? node : undefined)?.metadata?.role === 'roof'
}

/** A level declared to carry structure, not rooms (`metadata.role: 'support'`). */
const isSupportLevel = (level: LevelNode) => level.metadata?.role === 'support'

const childrenOf = (nodes: Nodes, level: LevelNode) =>
  level.children.map((id) => nodes[id]).filter((child): child is AnyNode => child !== undefined)

/** A level holding roofs and nothing a storey holds, unless declared a support. */
const holdsOnlyRoofs = (nodes: Nodes, level: LevelNode) => {
  if (isSupportLevel(level)) return false
  const children = childrenOf(nodes, level)
  return (
    children.some(isRoofGeometry) &&
    !children.some((child) => isStoreyContent(child.type, child.metadata))
  )
}

/** A building's levels: those it lists, and those naming it as their parent. */
function levelsOf(nodes: Nodes, buildingId: string | null | undefined): LevelNode[] {
  const building = buildingId ? nodes[buildingId] : undefined
  const listed = new Set<string>(
    (building?.type === 'building' ? building : undefined)?.children ?? [],
  )
  return queryNodes<LevelNode>(nodes as SceneNodes, { type: 'level' }).filter(
    (node) => node.parentId === (buildingId ?? null) || listed.has(node.id),
  )
}

/**
 * A level that is its building's roof level: declared, whatever it holds (`verify_scene` reports a
 * declared one someone walled); or, in a building that declares none, a level holding roofs and
 * nothing a storey holds (a roof level written before levels declared it) with only such levels
 * above it. Never the lowest level, a carport's roof on its posts being its ground floor. A level
 * holding only roofs under a storey, or beside a declared roof level, is a storey still to be built
 * with a lower wing's roof on it: it takes walls. The one rule every reader of a level's role goes
 * by (`list_levels`, `verify_scene`, the agents' refusals, the editor's level stack and tools).
 */
export function servesAsRoofLevel(nodes: Nodes, level: LevelNode): boolean {
  if (isRoofLevel(level)) return true
  // What a level holds is read last: a storey's children are what concurrent edits add to.
  const stack = levelsOf(nodes, level.parentId)
  return (
    !stack.some(isRoofLevel) &&
    stack.some((other) => other.level < level.level) &&
    holdsOnlyRoofs(nodes, level) &&
    stack.every((other) => other.level <= level.level || holdsOnlyRoofs(nodes, other))
  )
}

const elevationsOf = (nodes: Nodes) =>
  getLevelElevations(nodes as Parameters<typeof getLevelElevations>[0])

/** The other levels of a level's building, in stack order, below it or above it. */
function stackOf(nodes: Nodes, levelId: string, side: 'below' | 'above'): LevelNode[] {
  const elevations = elevationsOf(nodes)
  const own = elevations.get(levelId)
  if (!own) return []
  return [...elevations]
    .filter(
      ([, entry]) =>
        entry.buildingId === own.buildingId &&
        (side === 'above' ? entry.ordinal > own.ordinal : entry.ordinal < own.ordinal),
    )
    .sort(([, a], [, b]) => (side === 'above' ? a.ordinal - b.ordinal : b.ordinal - a.ordinal))
    .map(([id]) => nodes[id])
    .filter((node): node is LevelNode => node?.type === 'level')
}

function storeysBelow(nodes: Nodes, level: LevelNode): LevelNode[] {
  return stackOf(nodes, level.id, 'below').filter(
    (candidate) => !isSupportLevel(candidate) && !servesAsRoofLevel(nodes, candidate),
  )
}

/**
 * The storey whose walls a roof kept on this level covers when it is not on its own: the highest
 * below it that holds something (levels still to be built and support levels between are passed
 * over), else the storey directly below; null with none below.
 */
export function storeyBelowRoof(nodes: Nodes, level: LevelNode): string | null {
  const below = storeysBelow(nodes, level)
  return (below.find((other) => other.children.length > 0) ?? below[0])?.id ?? null
}

/**
 * How high a roof stands over the floor of the level holding it (m): the lowest segment base
 * relative to the level; a roof of faces (`capabilities.roofs`), which carry their own
 * heights, stands at their lowest eave.
 */
function roofStandingHeight(nodes: Nodes, roof: RoofNode): number {
  const eaves = roofFaceShapes(roof, nodes).map((face) => face.low)
  for (const id of roof.children ?? []) {
    const segment = nodes[id]
    if (isNativeRoofSegment(segment)) eaves.push(roof.position[1] + (segment.position?.[1] ?? 0))
  }
  return eaves.length ? Math.min(...eaves) : roof.position[1]
}

/**
 * Whether a roof kept on a storey stands on the storey below. One that follows walls stands at the
 * tops of those that carry it, so it is on the storey whose tops it is nearer; where only its own
 * storey's reach it, on that one unless it is nearer the floor (a porch's roof on posts against the
 * house). Any other stands on the storey below in the lower half of its level.
 */
function standsOnBelow(nodes: Nodes, roof: RoofNode, level: LevelNode, belowId: string): boolean {
  if (roof.support?.kind === 'walls') {
    const [y, own, under] = [
      roof.position[1],
      ...[level.id, belowId].map((id) => roofPlateOf(roof, nodes, [id])),
    ]
    if (own !== undefined || under !== undefined)
      return Math.abs(y - (under ?? 0)) <= Math.abs(y - (own ?? Number.POSITIVE_INFINITY))
  }
  const height = elevationsOf(nodes).get(level.id)?.height ?? 0
  return roofStandingHeight(nodes, roof) < height / 2
}

/**
 * The storey a roof covers. On a roof level, the storey below it (`storeyBelowRoof`). On a storey, the
 * storey below it when the roof stands on its walls or near its own level's floor (a porch's or a lower
 * wing's roof, as the rule places it, `standsOnBelow`); else the storey itself (a roof written on its
 * own walls' level, before roof levels). Null off a level.
 */
export function coveredStoreyId(nodes: Nodes, roof: RoofNode): string | null {
  const level = levelById(nodes, roof.parentId)
  if (!level) return null
  const belowId = storeyBelowRoof(nodes, level)
  return belowId && (servesAsRoofLevel(nodes, level) || standsOnBelow(nodes, roof, level, belowId))
    ? belowId
    : level.id
}
