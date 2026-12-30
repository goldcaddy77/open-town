// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { CeilingNode } from '../../core/schema/nodes/ceiling'
import { AnyNode } from '../../core/schema/types'
import { resolveCeilingGeometryDependencies, type CeilingGeometryDeps } from '../../viewer/systems/ceiling/ceiling-recipe'

export function resolveCeilingGeometryDependenciesForNodes(
  node: CeilingNode,
  nodes: Readonly<Record<string, AnyNode>>,
): CeilingGeometryDeps {
  return resolveCeilingGeometryDependencies(node, nodes)
}
