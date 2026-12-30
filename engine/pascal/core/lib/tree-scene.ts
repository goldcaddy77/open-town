// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { TreeNode } from '../schema/nodes/tree'
import { AnyNode } from '../schema/types'
import { resolveSiteGround, type GroundRead } from './ground-read'

type Nodes = Readonly<Record<string, AnyNode>>

export function resolveTreeGround(node: Pick<TreeNode, 'parentId'>, nodes: Nodes): GroundRead {
  return resolveSiteGround(node.parentId, nodes)
}
