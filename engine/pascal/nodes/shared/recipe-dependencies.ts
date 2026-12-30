// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type JsonValue } from '../../core/geometry/types'
import { isNativeWall } from '../../core/schema/element-base-kinds'
import { isElementNode, isGeneralElement } from '../../core/schema/element-class-names'
import { AnyNode, type AnyNodeId } from '../../core/schema/types'
import { type GeometryContext } from '../../stand-ins'
import { hangerSceneNodes, planRunHangers } from './run-hanger-recipe'

export type RecipeDependencies = {
  hangers?: {
    center: [number, number, number]
    anchor: [number, number, number]
    direction: [number, number, number]
  }[]
  nodes?: Record<string, JsonValue>
  children?: string[]
  siblings?: string[]
  parentId?: string | null
}

/** Slice only inputs needed by a recipe before sending work across the buffer boundary. */
export function resolveRecipeDependencies(
  node: AnyNode,
  ctx?: Partial<GeometryContext>,
): RecipeDependencies {
  if (isGeneralElement(node)) {
    const nodes: Record<string, JsonValue> = {}
    const addType = (id?: AnyNodeId) => {
      if (!id || nodes[id]) return
      const type = ctx?.resolve?.<AnyNode>(id)
      if (type?.type !== 'element-type') return
      nodes[id] = type as unknown as JsonValue
      for (const part of type.parts ?? []) addType(part.typeId)
    }
    addType(node.typeId)
    for (const child of ctx?.hosted?.(node.id) ?? ctx?.children ?? []) {
      if (!isElementNode(child) || child.hostedBy?.hostId !== node.id) continue
      nodes[child.id] = child as unknown as JsonValue
      addType(child.typeId)
    }
    return { nodes }
  }
  if (node.type === 'pipe-segment' || node.type === 'duct-segment') {
    return {
      hangers: node.autoHangers
        ? planRunHangers(node, hangerSceneNodes(ctx)).map(({ center, anchor, direction }) => ({
            center: center.toArray(),
            anchor: anchor.toArray(),
            direction: direction.toArray(),
          }))
        : [],
    }
  }
  if (node.type !== 'cabinet' && node.type !== 'cabinet-module') return {}
  const nodes: Record<string, JsonValue> = {}
  const add = (value: AnyNode | undefined | null) => {
    if (value) nodes[value.id] = value as unknown as JsonValue
  }
  add(node)
  for (const child of ctx?.children ?? []) add(child)
  for (const sibling of ctx?.siblings ?? []) {
    add(sibling)
    for (const id of 'children' in sibling ? sibling.children : [])
      add(ctx?.resolve?.<AnyNode>(id as AnyNodeId))
  }
  let parent = ctx?.parent
  while (parent) {
    add(parent)
    if (parent.type === 'level') {
      for (const id of parent.children) {
        const child = ctx?.resolve?.<AnyNode>(id as AnyNodeId)
        if (isNativeWall(child)) add(child)
      }
      break
    }
    parent = parent.parentId ? ctx?.resolve?.<AnyNode>(parent.parentId as AnyNodeId) : undefined
  }
  return {
    nodes,
    children: ctx?.children?.map((child) => child.id) ?? [],
    siblings: ctx?.siblings?.map((sibling) => sibling.id) ?? [],
    parentId: ctx?.parent?.id ?? null,
  }
}
