// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { ColumnNode } from '../schema/nodes/column'
import { DoorNode } from '../schema/nodes/door'
import { ItemNode } from '../schema/nodes/item'
import { WindowNode } from '../schema/nodes/window'

/** A node built from a script: an authored item, or a window, door or column with a script source. */
export type ScriptedNode = (ItemNode | WindowNode | DoorNode | ColumnNode) & {
  source: NonNullable<ItemNode['source']>
}

export const isScriptedNode = (
  node: { type: string; source?: unknown } | undefined,
): node is ScriptedNode =>
  Boolean(node?.source) &&
  (node!.type === 'item' ||
    node!.type === 'window' ||
    node!.type === 'door' ||
    node!.type === 'column')
