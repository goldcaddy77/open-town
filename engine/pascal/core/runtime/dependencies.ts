// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { AnyNode } from '../schema/types'

/** Nodes a query selects: every node, or those of a kind and/or under a parent (`null`: roots). */
export type NodePredicate = { type?: string | readonly string[]; parentId?: string | null }

/** Collections a query selects: by name (case-insensitive) and/or template. */
export type CollectionPredicate = { name?: string; template?: string }

export function matchesNodePredicate(
  node: AnyNode,
  predicate: NodePredicate | null,
  kinds?: ReadonlySet<string>,
): boolean {
  if (!predicate) return true
  const { type, parentId } = predicate
  if (
    type !== undefined &&
    !(typeof type === 'string' ? node.type === type : (kinds ?? new Set(type)).has(node.type))
  )
    return false
  if (parentId !== undefined && (node.parentId ?? null) !== parentId) return false
  return true
}
