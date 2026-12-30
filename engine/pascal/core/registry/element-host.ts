// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { ELEMENT_BASE_KINDS, isNativeConstruction } from '../schema/element-base-kinds'
import { isElementIn } from '../schema/element-class-names'
import { isElementType } from '../schema/element-classes'
import { ElementContracts, HostedByRef, Vec3, type ElementLike } from '../schema/nodes/element'
import { AnyNode } from '../schema/types'
import { surfaceHostOf } from './surface-host'

const spatialContainers = { site: 'site', building: 'building', storey: 'level' } as const

type SpatialRole = keyof typeof spatialContainers

const spatialKinds = new Map<unknown, SpatialRole>(
  Object.entries(spatialContainers).map(([role, kind]) => [kind, role as SpatialRole]),
)

export function spatialAncestry(get: (id: string) => AnyNode | undefined, node?: AnyNode) {
  const path: Partial<Record<SpatialRole, string>> = {}
  const seen = new Set<string>()
  while (node && !seen.has(node.id)) {
    const role = spatialKinds.get(node.type)
    if (role) path[role] ??= node.id
    seen.add(node.id)
    node = node.parentId ? get(node.parentId) : undefined
  }
  return path
}

export function readElementType(reader: { get: (id: string) => AnyNode | undefined }, id: string) {
  const type = reader.get(id)
  return isElementType(type) ? type : undefined
}

export function elementContracts(
  reader: { get: (id: string) => AnyNode | undefined },
  node: Pick<ElementLike, 'contracts' | 'typeId'>,
): ElementContracts | undefined {
  return (
    node.contracts ?? (node.typeId ? readElementType(reader, node.typeId)?.contracts : undefined)
  )
}

/** Host capability, including non-element ancestors such as a dormer. Charts are host local. */
export function resolveElementHost(
  get: (id: string) => AnyNode | undefined,
  ref: HostedByRef,
  kinds = ELEMENT_BASE_KINDS,
): {
  host: AnyNode
  frame: { origin: Vec3; uAxis: Vec3; normal: Vec3 }
  surfaceId: string
  cutMode: 'analytic-2d' | 'none'
  thickness?: number
  polygon?: [number, number][]
  fields: Record<string, unknown>
} {
  const host = get(ref.hostId)
  if (!host) throw new Error(`Missing element host: ${ref.hostId}`)
  const element = isElementIn(host, kinds) ? host : undefined
  if (
    ref.hostPlacementId !== undefined &&
    !element?.placements?.rows.some(
      (row) => row.placementId === ref.hostPlacementId && !row.suppressed,
    )
  )
    throw new Error(`Missing host placement: ${ref.hostPlacementId}`)
  const contract =
    element &&
    elementContracts({ get }, element)?.hostsOpening?.find(
      (surface) => surface.surfaceId === ref.surfaceId,
    )
  if (contract) {
    if (ref.cutMode !== 'none' && contract.cutMode !== 'analytic-2d')
      throw new Error(`Surface ${ref.surfaceId} does not accept opening cuts`)
    return { host, ...contract, fields: {} }
  }
  const declaration = !element || isNativeConstruction(host) ? surfaceHostOf(host) : undefined
  const opening = declaration?.opening
  const feature = ref.surfaceId
  const chart = opening?.features(host).includes(feature)
  if (!chart && !declaration?.features?.(host, get).includes(feature))
    throw new Error(`Unknown element surface: ${feature}`)
  const aperture = chart || declaration?.acceptsCut?.(host, feature)
  if (ref.cutMode !== 'none' && !aperture)
    throw new Error(`Surface ${feature} does not accept opening cuts`)
  const local =
    (chart ? opening?.evaluate?.(host, feature, 0, 0) : undefined) ??
    declaration?.evaluate?.(host, feature, 0, 0, get)
  if (!local) throw new Error(`Missing host chart: ${feature}`)
  const frame = {
    origin: local.position as Vec3,
    uAxis: local.axes[0] as Vec3,
    normal: local.axes[1] as Vec3,
  }
  return {
    host,
    frame,
    surfaceId: feature,
    fields: ref.cutMode === 'none' ? {} : (opening?.fields?.(host, feature) ?? {}),
    cutMode: aperture ? 'analytic-2d' : 'none',
    thickness: 'thickness' in host ? host.thickness : undefined,
  }
}
