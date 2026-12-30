// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { objectId } from './base'
import { constructionPipe } from './construction'
import { ClassElementNode, ElementBaseShape, checkElementInvariants } from './nodes/element'
import { z } from 'zod'

const { position: _position, rotation: _rotation, ...shared } = ElementBaseShape

/** A native constructor supplies the recipe. At ingress the same shape requires the marker. */
export function structuralFields<const K extends string>(slug: K) {
  const { shapeSource: _source, ...fields } = shared
  return {
    ...fields,
    bimClass: z.never().optional(),
    containedIn: fields.containedIn.default(null),
    shapeSource: z
      .strictObject({ kind: z.literal('native'), recipeId: z.literal(slug) })
      .default(() => ({ kind: 'native' as const, recipeId: slug })),
  }
}

export function projectStructuralParent<
  T extends {
    parentId: string | null
    containedIn: z.infer<typeof shared.containedIn>
    supportSlabId?: string
    supportedBy?: { nodeId: string }
  },
>(node: T): T {
  if (node.parentId && !node.containedIn) {
    const spatial = shared.containedIn.safeParse(node.parentId)
    if (spatial.success) node.containedIn = spatial.data
  }
  if (node.supportSlabId && !node.supportedBy) node.supportedBy = { nodeId: node.supportSlabId }
  return node
}

export function projectOpeningParent<
  T extends {
    parentId: string | null
    containedIn: z.infer<typeof shared.containedIn>
    hostedBy?: z.infer<typeof shared.hostedBy>
    wallId?: string
    dormerId?: string
    dormerFace?: string
    roofSegmentId?: string
    roofFace?: string
    side?: string
  },
>(node: T): T {
  projectStructuralParent(node)
  const hostId = node.wallId ?? node.dormerId ?? node.roofSegmentId
  const surfaceId =
    node.dormerFace ?? node.roofFace ?? (node.wallId && (node.side === 'back' ? 'b' : 'a'))
  if (!node.hostedBy && hostId && surfaceId && hostId === node.parentId)
    node.hostedBy = { hostId, surfaceId, cutMode: 'through' }
  return node
}

// Structural native objects have field-local constraints and exactly one
// cross-field invariant, the relationship between parent and containment.
// Consumers may validate fields independently while those links are unchanged.
export const structuralBranches = new WeakSet<z.ZodObject>()

export function structuralConstruction<
  const K extends string,
  S extends z.ZodRawShape,
  const R extends string = K,
>(slug: K, source: z.ZodObject<S>, recipe?: R) {
  const { type: _type, containedIn: _container, shapeSource: _source, ...fields } = source.shape
  const type = z.literal(slug)
  const native = z
    .object({
      ...fields,
      type,
      containedIn: shared.containedIn,
      shapeSource: structuralFields(recipe ?? (slug as string as R)).shapeSource.unwrap(),
    })
    .superRefine((node, ctx) =>
      checkElementInvariants(node as Parameters<typeof checkElementInvariants>[0], ctx),
    )
  const general = z
    .object({
      ...ClassElementNode.shape,
      type,
      id: z.union([objectId(slug), objectId('element').unwrap()]),
    })
    .superRefine(checkElementInvariants)
  structuralBranches.add(native)
  const pipe = constructionPipe(slug, native, general)
  const meta = z.globalRegistry.get(source)
  if (meta) {
    z.globalRegistry.add(native, meta)
    z.globalRegistry.add(pipe, meta)
  }
  return pipe
}
