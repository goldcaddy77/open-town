// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { AnyNode } from '../schema/types'
import { terrainFieldOf } from './terrain-source'
import { terrainSupportLift as queryTerrainSupportLift } from './terrain-support-query'

export function terrainSupportLift(
  nodes: Record<string, AnyNode>,
  levelId: string,
  x: number,
  z: number,
): number | null {
  return queryTerrainSupportLift(nodes, levelId, x, z, terrainFieldOf)
}

export function levelBaseElevationAt(
  nodes: Record<string, AnyNode>,
  levelId: string,
  x: number,
  z: number,
): number {
  return terrainSupportLift(nodes, levelId, x, z) ?? 0
}
