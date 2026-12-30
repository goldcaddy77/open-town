// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { ELEMENT_BASE_KINDS, elementBaseKind, type ElementBaseKinds } from './element-base-kinds'
import { ELEMENT_CLASS_NAMES, FREE_ELEMENT_CLASS_SET, HELD_OR_PROXY_CLASSES, type FreeElementClass } from './element-class-names'
import { ElementTypeNode } from './nodes/element'
import { z } from 'zod'

export const BimClass = z.enum(ELEMENT_CLASS_NAMES)

export type BimClass = z.infer<typeof BimClass>

export const HeldOrProxyClass = z.enum(HELD_OR_PROXY_CLASSES)

export type HeldOrProxyClass = z.infer<typeof HeldOrProxyClass>

export function bimClassOf(
  node: { type: string; bimClass?: BimClass },
  kinds: ElementBaseKinds = ELEMENT_BASE_KINDS,
): BimClass {
  const entry = elementBaseKind(node.type, kinds)
  if (entry) {
    const variant = entry.classVariant
    return variant && (node as Record<string, unknown>)[variant.field] === variant.value
      ? variant.bimClass
      : entry.bimClass
  }
  return FREE_ELEMENT_CLASS_SET.has(node.type) ? (node.type as FreeElementClass) : node.bimClass!
}

const ELEMENT_TYPE_KIND = 'element-type'

export function isElementType(
  node: { type?: unknown } | null | undefined,
): node is ElementTypeNode {
  return node?.type === ELEMENT_TYPE_KIND
}
