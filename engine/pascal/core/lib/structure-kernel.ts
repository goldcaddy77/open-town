// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { AnyNode, type AnyNodeId } from '../schema/types'

export type SceneNodes = Readonly<Record<string, AnyNode>>

export type NodePatch =
  | { op: 'create'; node: AnyNode }
  | { op: 'update'; id: AnyNodeId; data: Partial<AnyNode> }
  | { op: 'delete'; id: AnyNodeId }
