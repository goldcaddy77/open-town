// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { queryNodes, roomById } from '../runtime/node-queries'
import { nodeRecordVersion } from '../runtime/record-edits'
import { isNativeSlab, isNativeWall } from '../schema/element-base-kinds'
import { SlabNode } from '../schema/nodes/slab'
import { AnyNode } from '../schema/types'
import { getAuthoredLevelElevations } from '../services/storey'
import { footprintLift, footprintSupportsNode } from './floor-foundation-datum'
import { area } from './polygon-boolean'

export function isMeaningfulFloorFootprint(
  nodes: Readonly<Record<string, AnyNode>>,
  plate: SlabNode,
): boolean {
  return (
    area([{ outer: plate.polygon, holes: plate.holes }]) >= 1.5 &&
    !!plate.zoneIds?.some((id) => roomById(nodes, id)?.spaceRole === 'room')
  )
}

const supportMemo = new WeakMap<
  object,
  { version?: number; sources?: AnyNode[]; result: Map<string, SlabNode[]> }
>()

export function upperStoreyFootprints(
  nodes: Readonly<Record<string, AnyNode>>,
): ReadonlyMap<string, SlabNode[]> {
  const version = nodeRecordVersion(nodes)
  const cached = supportMemo.get(nodes)
  if (cached && version !== undefined && cached.version === version) return cached.result
  const values = queryNodes(nodes, {
    type: ['building', 'level', 'slab', 'zone', 'wall', 'ceiling', 'site', 'roof'],
  })
  if (
    version === undefined &&
    cached?.sources &&
    cached.sources.length === values.length &&
    values.every((node, index) => node === cached.sources![index])
  )
    return cached.result
  const elevations = getAuthoredLevelElevations(nodes)
  const bases = values.filter(
    (node): node is SlabNode =>
      isNativeSlab(node) && node.plateRole === 'base' && isMeaningfulFloorFootprint(nodes, node),
  )
  const basesByLevel = new Map<string, SlabNode[]>()
  for (const base of bases)
    if (base.parentId) {
      const group = basesByLevel.get(base.parentId) ?? []
      group.push(base)
      basesByLevel.set(base.parentId, group)
    }
  const contentsByLevel = new Map<string, AnyNode[]>()
  for (const node of values)
    if (
      node.parentId &&
      (isNativeSlab(node) || node?.type === 'zone' || node.type === 'ceiling' || isNativeWall(node))
    ) {
      const group = contentsByLevel.get(node.parentId) ?? []
      group.push(node)
      contentsByLevel.set(node.parentId, group)
    }
  const result = new Map<string, SlabNode[]>()
  for (const [id, upper] of elevations) {
    const lowerLevels = [...elevations]
      .filter(([, entry]) => entry.buildingId === upper.buildingId && entry.ordinal < upper.ordinal)
      .sort((a, b) => b[1].ordinal - a[1].ordinal)
    if (!lowerLevels.length) continue
    const contents = [...(contentsByLevel.get(id) ?? [])].sort(
      (a, b) => Number(isNativeWall(a)) - Number(isNativeWall(b)),
    )
    const owners = new Map<string, SlabNode>()
    for (const node of contents)
      for (const [lowerId] of lowerLevels) {
        const covering = (basesByLevel.get(lowerId) ?? []).filter((base) =>
          footprintSupportsNode(base, node, nodes),
        )
        if (!covering.length) continue
        for (const base of covering) owners.set(base.id, base)
        break
      }
    result.set(id, [...owners.values()])
  }
  supportMemo.set(nodes, version !== undefined ? { version, result } : { sources: values, result })
  return result
}

export function levelConstructionDisplacements(
  nodes: Readonly<Record<string, AnyNode>>,
  supports: ReadonlyMap<string, SlabNode[]> = upperStoreyFootprints(nodes),
): Map<string, number> {
  const elevations = getAuthoredLevelElevations(nodes)
  const result = new Map<string, number>()
  for (const [id] of [...elevations].sort((a, b) => a[1].ordinal - b[1].ordinal)) {
    const lifts = (supports.get(id) ?? []).map(
      (base) =>
        (result.get(base.parentId!) ?? 0) +
        footprintLift(nodes, (isNativeSlab(nodes[base.id]) ? nodes[base.id] : base) as SlabNode),
    )
    result.set(id, lifts.length ? Math.max(...lifts) : 0)
  }
  return result
}
