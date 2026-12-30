// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type PlainGeometryBuilder } from '../../core/geometry/types'
import { isNativeWall } from '../../core/schema/element-base-kinds'
import { DoorNode } from '../../core/schema/nodes/door'
import { isRailingWall } from '../../core/schema/nodes/railing-wall'
import { WallNode } from '../../core/schema/nodes/wall'
import { AnyNode } from '../../core/schema/types'
import { buildPlainDoorGeometry as buildViewerPlainDoorGeometry, resolveDoorGeometryDependencies, type DoorGeometryDeps } from '../../viewer/systems/door/door-recipe'

export function resolveDoorGeometryDependenciesForNodes(
  node: DoorNode,
  nodes: Readonly<Record<string, AnyNode | undefined>>,
): DoorGeometryDeps {
  return resolveDoorGeometryDependencies(node, nodes, {
    renderOpeningContent: (parent) =>
      isNativeWall(parent) ? !isRailingWall(parent as WallNode) : undefined,
  })
}

export const buildPlainDoorGeometry: PlainGeometryBuilder<DoorNode> = (input) =>
  buildViewerPlainDoorGeometry(input)
