// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { liftedManualSlab } from '../../core/lib/floor-construction-lift'
import { pointInPolygon as pointInPolygon2D } from '../../core/lib/polygon-relations'
import { SlabNode } from '../../core/schema/nodes/slab'
import { AnyNode } from '../../core/schema/types'

export function slabSupportHeightAt(
  slab: SlabNode,
  x: number,
  z: number,
  nodes: Readonly<Record<string, AnyNode>>,
): number | null {
  if (
    slab.polygon.length < 3 ||
    !pointInPolygon2D([x, z], slab.polygon, { includeBoundary: true }) ||
    slab.holes.some(
      (hole) => hole.length >= 3 && pointInPolygon2D([x, z], hole, { includeBoundary: false }),
    )
  ) {
    return null
  }
  return liftedManualSlab(nodes, slab).elevation
}
