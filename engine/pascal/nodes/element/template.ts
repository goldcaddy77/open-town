// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { geometryBounds } from '../../core/geometry/buffers'
import { geometryHash } from '../../core/geometry/hash'
import { type GeometryDetail, type JsonValue } from '../../core/geometry/types'
import { definitionHash } from '../../core/lib/definition-hash'
import { ProceduralItemNode } from '../../core/procedural-items/node'
import { ElementShapeSource, ParamValue } from '../../core/schema/nodes/element'
import { buildPlainProceduralGeometry } from '../../stand-ins'

/** Pins carry their own offline payload; no lookup of a mutable template definition. */
export function buildElementTemplate(
  shape: Extract<ElementShapeSource, { kind: 'template' }>,
  params: Record<string, ParamValue>,
  detail: GeometryDetail,
) {
  if (!shape.payload) throw new Error('Pinned element template requires an inline payload')
  if (shape.pin.hash && definitionHash(shape.payload as unknown as JsonValue) !== shape.pin.hash)
    throw new Error('Template pin hash does not match payload')
  const parameters: Record<string, number> = {}
  for (const { id: key } of shape.payload.parameters) {
    const value = params[key]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isFinite(value))
      throw new Error(`Template parameter ${key} must be numeric`)
    parameters[key] = value
  }
  const result = buildPlainProceduralGeometry({
    node: ProceduralItemNode.parse({ recipe: shape.payload, parameters }),
    deps: {},
    detail,
    depsVersion: '',
  })
  const parts = result.parts.filter((part) => part.visible !== false)
  return {
    ...result,
    parts,
    bounds: geometryBounds(parts),
    geometryHash: geometryHash({
      builderId: 'element-template',
      builderVersion: 1,
      detail,
      geometry: {
        pin: shape.pin.hash ?? `${shape.pin.id}@${shape.pin.v}`,
        shape: result.geometryHash,
      },
    }),
  }
}
