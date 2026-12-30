// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { isNativeSlab } from '../schema/element-base-kinds'
import { CeilingNode } from '../schema/nodes/ceiling'
import { SlabNode } from '../schema/nodes/slab'
import { AnyNode } from '../schema/types'

export type OpeningSurface = SlabNode | CeilingNode

export function isOpeningSurface(node: AnyNode | undefined): node is OpeningSurface {
  return isNativeSlab(node) || node?.type === 'ceiling'
}
