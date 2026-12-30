// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { geometryBounds, geometryBufferHash } from '../../core/geometry/buffers'
import { geometryHash } from '../../core/geometry/hash'
import { type MaterialSlotDescriptor, type PlainGeometryBuilder } from '../../core/geometry/types'
import { BEAM_MATERIAL_LIBRARY_REFS } from '../../core/lib/beam'
import { BeamNode } from '../../core/schema/nodes/beam'
import { copyPlainMeshPart } from '../shared/plain-geometry'
import { beamBox, buildBeamGeometry } from './geometry'
import { Euler, Matrix4, Quaternion, Vector3 } from 'three'

/** Resolved top elevation when the node does not specify one. */
export type BeamGeometryDeps = { top: number }

export function beamMaterialSlots(material: BeamNode['material']): MaterialSlotDescriptor[] {
  return [
    {
      slotId: 'body',
      defaultRef: BEAM_MATERIAL_LIBRARY_REFS[material],
      surfaceRole: 'wall',
      shader: 'default',
    },
  ]
}

export const buildPlainBeamGeometry: PlainGeometryBuilder<BeamNode, BeamGeometryDeps> = (input) => {
  const { node, detail, depsVersion, previewGeneration } = input
  const box = beamBox(node, node.topElevation ?? input.deps.top)
  const length = box?.size[0] ?? 0
  const hash = geometryHash({
    builderId: 'beam',
    builderVersion: 1,
    detail,
    geometry: {
      length,
      width: node.width,
      depth: node.depth,
      ...(node.section
        ? { section: { ...node.section, material: null } }
        : {
            plies: node.material === 'steel' ? 1 : node.plies,
            profile: node.material === 'steel' ? 'steel' : 'timber',
          }),
    },
  })
  const parts = []
  if (box) {
    const geometry = buildBeamGeometry(node, length)
    try {
      const matrix = new Matrix4().compose(
        new Vector3(...box.position),
        new Quaternion().setFromEuler(new Euler(0, box.rotationY, 0)),
        new Vector3(1, 1, 1),
      )
      const part = copyPlainMeshPart(geometry, 'beam', 'body', matrix)
      parts.push({
        ...part,
        bufferHash: geometryBufferHash(part),
        surfaceRole: 'wall',
        ifcRole: 'IfcBeam',
        castShadow: true,
        receiveShadow: true,
        occluder: true,
      })
    } finally {
      geometry.dispose()
    }
  }
  return {
    parts,
    materialSlots: beamMaterialSlots(node.material),
    bounds: geometryBounds(parts),
    geometryHash: hash,
    detail,
    depsVersion,
    previewGeneration,
  }
}
