// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { CeilingNode } from '../schema/nodes/ceiling'
import { SlabNode } from '../schema/nodes/slab'

/** Older scenes mark generated boundaries with autoFromWalls. */
export const automaticBoundary = (node: SlabNode | CeilingNode) =>
  node.boundary === 'auto' || node.autoFromWalls === true
