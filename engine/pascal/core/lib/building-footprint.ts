// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { BuildingNode } from '../schema/nodes/building'

type Pt = readonly [number, number]

/** A three.js Y rotation of a plan point: local (x, z) turned by `yaw`. */
export function turnPlanPoint(x: number, z: number, yaw: number): Pt {
  const c = Math.cos(yaw)
  const s = Math.sin(yaw)
  return [c * x + s * z, -s * x + c * z]
}

/** Site metres → the building's level-local plan (x, z): `siteFrame` inverted. */
export function levelFrame(
  building: Pick<BuildingNode, 'position' | 'rotation'> | null,
): (x: number, z: number) => Pt {
  const yaw = building?.rotation?.[1] ?? 0
  const ox = building?.position?.[0] ?? 0
  const oz = building?.position?.[2] ?? 0
  return (x, z) => turnPlanPoint(x - ox, z - oz, -yaw)
}
