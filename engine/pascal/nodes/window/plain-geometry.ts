// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { WindowNode } from '../../core/schema/nodes/window'
import { AnyNode } from '../../core/schema/types'
import { resolveWindowGeometryDependencies, type WindowGeometryDeps } from '../../viewer/systems/window/window-recipe'

export function resolveWindowGeometryDependenciesForNodes(
  node: WindowNode,
  nodes: Readonly<Record<string, AnyNode>>,
): WindowGeometryDeps {
  return resolveWindowGeometryDependencies(node, nodes)
}
