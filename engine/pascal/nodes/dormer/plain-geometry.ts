// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { geometryHash } from '../../core/geometry/hash'
import { type JsonValue, type MaterialSlotDescriptor, type PlainGeometryBuilder } from '../../core/geometry/types'
import { DormerNode, getEffectiveDormerSurfaceMaterial } from '../../core/schema/nodes/dormer'
import { RoofSegmentNode } from '../../core/schema/nodes/roof-segment'
import { WindowNode } from '../../core/schema/nodes/window'
import { groupedGeometryToPlain } from '../../viewer/lib/grouped-plain-geometry'
import { clipGeometryByHostSegmentTrim, segmentHasTrim } from '../shared/segment-trim-clip'
import { buildDormerFallbackGeometry, generateDormerGeometry } from './csg-geometry'
import { Matrix4, Quaternion, Vector3 } from 'three'

export type DormerGeometryDeps = {
  segment?: JsonValue
  windows?: readonly JsonValue[]
}

const yAxis = new Vector3(0, 1, 0)

export function dormerSegmentLocalPose(node: Pick<DormerNode, 'position' | 'rotation'>) {
  const position: [number, number, number] = [
    node.position[0] ?? 0,
    node.position[1] ?? 0,
    node.position[2] ?? 0,
  ]
  const rotationY = node.rotation ?? 0
  const matrix = new Matrix4().compose(
    new Vector3(...position),
    new Quaternion().setFromAxisAngle(yAxis, rotationY),
    new Vector3(1, 1, 1),
  )
  return { position, rotationY, matrix }
}

export function dormerMaterialSlots(node: DormerNode): MaterialSlotDescriptor[] {
  const top = getEffectiveDormerSurfaceMaterial(node, 'top')
  const side = getEffectiveDormerSurfaceMaterial(node, 'side')
  const wall = getEffectiveDormerSurfaceMaterial(node, 'wall')
  const toSlot = (
    slotId: string,
    spec: { material?: DormerNode['material']; materialPreset?: string },
    surfaceRole: 'wall' | 'roof',
  ): MaterialSlotDescriptor => ({
    slotId,
    presetRef: spec.materialPreset,
    material: spec.materialPreset ? undefined : spec.material,
    surfaceRole,
    shader: 'default',
  })
  // 0=Wall, 1=Deck/side, 2=Interior, 3=Roof shingle, 4=Gable wall.
  return [
    toSlot('wall', wall, 'wall'),
    toSlot('side', side, 'roof'),
    toSlot('interior', wall, 'wall'),
    toSlot('top', top, 'roof'),
    toSlot('gable', wall, 'wall'),
  ]
}

export const buildPlainDormerGeometry: PlainGeometryBuilder<DormerNode, DormerGeometryDeps> = (
  input,
) => {
  const slots = dormerMaterialSlots(input.node)
  const segment = input.deps?.segment as RoofSegmentNode | undefined
  if (!segment && input.detail !== 'low') {
    return {
      parts: [],
      materialSlots: slots,
      bounds: [0, 0, 0, 0, 0, 0],
      geometryHash: geometryHash({
        builderId: 'dormer',
        builderVersion: 1,
        detail: input.detail,
        geometry: [],
      }),
      detail: input.detail,
      depsVersion: input.depsVersion,
      previewGeneration: input.previewGeneration,
    }
  }
  const windows = (input.deps?.windows ?? []) as unknown as readonly WindowNode[]
  const raw =
    input.detail === 'low' || !segment
      ? buildDormerFallbackGeometry(input.node)
      : generateDormerGeometry(input.node, segment, windows)
  let active = raw
  if (segment && segmentHasTrim(segment)) {
    const pose = dormerSegmentLocalPose(input.node)
    const clipped = clipGeometryByHostSegmentTrim(raw, segment, pose.matrix)
    if (clipped) {
      raw.dispose()
      active = clipped
    }
  }
  try {
    return groupedGeometryToPlain(active, input, slots, (materialIndex) => ({
      name: 'dormer-body',
      surfaceRole: materialIndex === 1 || materialIndex === 3 ? 'roof' : 'wall',
      occluder: true,
    }))
  } finally {
    active.dispose()
  }
}
