// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { AnyNode, type AnyNodeId } from '../schema/types'

export function resolveLevelId(node: AnyNode, nodes: Record<string, AnyNode>): string {
  // If the node itself is a level
  if (node.type === 'level') return node.id

  // Walk up parent chain to find level
  // This assumes you track parentId or can derive it
  let current: AnyNode | undefined = node
  // A scene loaded for inspection may hold nodes that contain each other. The walk leaves a mark
  // at steps 1, 2, 4, 8…, so a loop comes back to one without a set per call.
  let mark: AnyNode | undefined
  for (let step = 1, next = 1; current && current !== mark; step++) {
    if (current.type === 'level') return current.id
    if (step === next) {
      mark = current
      next *= 2
    }
    // Find parent (you might need to add parentId to your schema or derive it)
    current = current.parentId ? nodes[current.parentId] : undefined
  }

  return 'default' // fallback for orphaned items
}

/**
 * Walks the parent chain of `nodeId` and returns the id of the first ancestor
 * whose `type` is `'level'`, or `null` when no level ancestor exists (orphaned
 * node, top-level building node, etc.). Unlike `resolveLevelId`, this variant:
 *
 * - accepts a node **id** rather than a resolved node, saving the caller a
 *   `nodes[id]` lookup when only the id is at hand.
 * - returns `null` instead of the `'default'` fallback, which lets callers
 *   distinguish "genuinely has no level" from "is a level".
 * - has a loop guard (16 iterations) so a corrupt parent-chain cycle cannot
 *   hang the frame loop.
 */
export function findLevelAncestorId(
  nodeId: AnyNodeId,
  nodes: Record<string, AnyNode>,
): string | null {
  let current: AnyNode | undefined = nodes[nodeId]
  let guard = 0
  while (current && guard < 16) {
    if (current.type === 'level') return current.id
    current = current.parentId ? nodes[current.parentId] : undefined
    guard += 1
  }
  return null
}
