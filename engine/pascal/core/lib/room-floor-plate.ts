// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { SlabNode } from '../schema/nodes/slab'
import { ZoneNode } from '../schema/nodes/zone'
import { AnyNode, type AnyNodeId } from '../schema/types'

export function roomFloorPlate(slabs: readonly SlabNode[], zoneId: string): SlabNode | undefined {
  const owned = slabs.filter((slab) => slab.zoneIds?.includes(zoneId))
  return owned.find((slab) => slab.plateRole !== 'base') ?? owned[0]
}

/** A dedicated plate's room; shared base plates do not inherit one room's outdoor type. */
export function floorPlateRoom(
  slab: Pick<SlabNode, 'zoneIds' | 'plateRole'>,
  resolve: (id: AnyNodeId) => AnyNode | undefined,
): ZoneNode | undefined {
  if (slab.plateRole === 'base' || slab.zoneIds?.length !== 1) return undefined
  const zone = resolve(slab.zoneIds[0]! as AnyNodeId)
  return zone?.type === 'zone' ? zone : undefined
}
