// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { SITE_GROUND_DEPENDENCY_TYPES } from '../../core/lib/ground-read'
import { AnyNode } from '../../core/schema/types'

const SITE_LANDSCAPE_DEPENDENCY_TYPES = new Set<string>([
  ...SITE_GROUND_DEPENDENCY_TYPES,
  'planting',
  'rock',
  'lawn',
  'hedge',
])

/** Minimal JSON node slice for site-hosted ground, obstacle, and elevation queries. */
export function collectSiteLandscapeNodes(
  node: AnyNode,
  nodes: Readonly<Record<string, AnyNode>>,
): Record<string, AnyNode> {
  const slice: Record<string, AnyNode> = { [node.id]: node }
  const site = node.parentId ? nodes[node.parentId] : undefined
  if (site?.type !== 'site') return slice
  const pending: AnyNode[] = [site]
  const visited = new Set<string>()
  while (pending.length) {
    const current = pending.pop()!
    if (visited.has(current.id)) continue
    visited.add(current.id)
    if (SITE_LANDSCAPE_DEPENDENCY_TYPES.has(current.type) || current.id === node.id) {
      slice[current.id] = current
    }
    if ('children' in current && Array.isArray(current.children)) {
      for (const childId of current.children) {
        const child = nodes[childId]
        if (child) pending.push(child)
      }
    }
  }
  return slice
}
