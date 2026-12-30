// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { geometryBounds, geometryBufferHash } from '../../core/geometry/buffers'
import { geometryHash } from '../../core/geometry/hash'
import { type JsonValue, type MaterialSlotDescriptor, type PlainGeometryBuilder, type PlainMeshPart } from '../../core/geometry/types'
import { isNativeStair } from '../../core/schema/element-base-kinds'
import { StairNode } from '../../core/schema/nodes/stair'
import { StairSegmentNode } from '../../core/schema/nodes/stair-segment'
import { AnyNode, type AnyNodeId } from '../../core/schema/types'
import { resolveArcStairConstruction, resolveStairArcLayout } from '../../core/systems/stair/stair-construction'
import { measureStairDetail } from '../../core/systems/stair/stair-detail-budget'
import { createStairFlightFromStair } from '../../core/systems/stair/stair-flight'
import { computeSegmentTransforms } from '../../core/systems/stair/stair-footprint'
import { resolveStairHandrailPaths, resolveStairRailPaths, resolveStairWalkInside } from '../../core/systems/stair/stair-rail-path'
import { resolveStairTotalRise } from '../../core/systems/stair/stair-rise-query'
import { groupedGeometryToPlain } from '../../viewer/lib/grouped-plain-geometry'
import { applyStraightStairMaterialGroups, generateStairSegmentGeometry } from '../../viewer/systems/stair/stair-recipe'
import { buildLegacyStairRailings } from './legacy-railing-recipe'
import { stairMaterialSlots } from './material-slots'
import { buildRails } from './railing-recipe'
import { buildCurvedStepGeometry } from './shape-recipe'
import { buildStairTransitionGeometry } from './transition-recipe'
import { BoxGeometry, BufferGeometry, CylinderGeometry, Matrix4 } from 'three'

export type StairGeometryDeps = { nodes: Record<string, JsonValue> }

function localNodes(deps: StairGeometryDeps) {
  return deps.nodes as unknown as Record<AnyNodeId, AnyNode>
}

export const buildPlainStairSegmentGeometry: PlainGeometryBuilder<
  StairSegmentNode,
  StairGeometryDeps
> = (input) => {
  const nodes = localNodes(input.deps)
  const candidate = input.node.parentId ? nodes[input.node.parentId as AnyNodeId] : undefined
  const parent = isNativeStair(candidate) ? candidate : undefined
  const segments = parent?.children
    .map((id) => nodes[id])
    .filter((value): value is StairSegmentNode => value?.type === 'stair-segment') ?? [input.node]
  const height =
    computeSegmentTransforms(segments)[segments.findIndex((value) => value.id === input.node.id)]
      ?.position[1] ?? 0
  const geometry = generateStairSegmentGeometry(input.node, height, parent)
  applyStraightStairMaterialGroups(geometry)
  try {
    return groupedGeometryToPlain(
      geometry,
      input,
      stairMaterialSlots(parent, input.node).slice(0, 2),
      () => ({ ifcRole: input.node.segmentType === 'landing' ? 'landing' : 'flight' }),
    )
  } finally {
    geometry.dispose()
  }
}

export const buildPlainStairGeometry: PlainGeometryBuilder<StairNode, StairGeometryDeps> = (
  input,
) => {
  const nodes = localNodes(input.deps)
  const stair = { ...input.node, totalRise: resolveStairTotalRise(input.node, nodes) }
  const segments = stair.children
    .map((id) => nodes[id])
    .filter((value): value is StairSegmentNode => value?.type === 'stair-segment')
  const slots: MaterialSlotDescriptor[] = []
  const parts: PlainMeshPart[] = []
  const baseSlots = stairMaterialSlots(stair)
  let serial = 0
  const add = (
    geometry: BufferGeometry | null,
    role: string,
    materials = baseSlots.slice(0, 2),
    matrix = new Matrix4(),
    owner: string = stair.id,
    name = role,
  ) => {
    if (!geometry) return
    if (materials.length === 1) geometry.clearGroups()
    const id = `part-${serial++}`
    const scoped = materials.map((slot) => ({ ...slot, slotId: `${owner}:${slot.slotId}` }))
    for (const slot of scoped)
      if (!slots.some((existing) => existing.slotId === slot.slotId)) slots.push(slot)
    try {
      const plain = groupedGeometryToPlain(geometry, input, scoped)
      for (const part of plain.parts)
        parts.push({
          ...part,
          partId: `${id}:${part.partId}`,
          name,
          localMatrix: new Float64Array(matrix.elements),
          ifcRole: role,
          metadata: {
            slotId:
              materials[scoped.findIndex((slot) => slot.slotId === part.materialSlot)]!.slotId,
            surfaceNodeId: owner,
          },
        })
    } finally {
      geometry.dispose()
    }
  }
  if (!measureStairDetail(stair, segments).error) {
    if (stair.stairType === 'straight') {
      const bodySegments = segments.length ? segments : [createStairFlightFromStair(stair, nodes)]
      const transforms = computeSegmentTransforms(bodySegments)
      bodySegments.forEach((segment, i) => {
        if (segment.visible === false) return
        const transform = transforms[i]!
        const geometry = generateStairSegmentGeometry(segment, transform.position[1], stair)
        applyStraightStairMaterialGroups(geometry)
        const matrix = new Matrix4()
          .makeRotationY(transform.rotation)
          .setPosition(...transform.position)
        add(
          geometry,
          segment.segmentType === 'landing' ? 'landing' : 'flight',
          stairMaterialSlots(stair, segment).slice(0, 2),
          matrix,
          segments.length ? segment.id : stair.id,
        )
      })
      if (stair.destinationSurfaceId)
        add(
          buildStairTransitionGeometry(
            stair,
            segments[0],
            nodes[stair.destinationSurfaceId as AnyNodeId] as Parameters<
              typeof buildStairTransitionGeometry
            >[2],
          ),
          'flight',
        )
    } else {
      const rise = Math.max(stair.totalRise, 0.001)
      const layout = resolveStairArcLayout(stair, rise)
      const { innerRadius, outerRadius, thickness } = layout
      const spiral = stair.stairType === 'spiral'
      const radius = Math.min(innerRadius * 0.72, Math.max(innerRadius - 0.03, innerRadius * 0.5))
      const height = rise + thickness
      if (spiral && (stair.showCenterColumn ?? true))
        add(
          new CylinderGeometry(radius, radius, height, 10),
          'flight',
          [baseSlots[1]!],
          new Matrix4().makeTranslation(0, height / 2, 0),
          stair.id,
          'stair-side',
        )
      const support = (mid: number, y: number, depth: number) => {
        if (!spiral || !(stair.showStepSupports ?? true)) return
        const x = Math.max(0.04, innerRadius - radius + 0.04),
          h = Math.max(depth * 0.55, 0.025),
          z = Math.max(0.04, Math.min(0.12, h * 1.5)),
          radial = radius + x / 2 - 0.02
        add(
          new BoxGeometry(x, h, z),
          'flight',
          [baseSlots[1]!],
          new Matrix4()
            .makeRotationY(-mid)
            .setPosition(Math.cos(mid) * radial, y + h / 2, Math.sin(mid) * radial),
          stair.id,
          'stair-side',
        )
      }
      const explicit = resolveArcStairConstruction(stair, rise)
      if (explicit) {
        for (const piece of explicit)
          add(
            buildCurvedStepGeometry(
              piece.innerRadius,
              piece.outerRadius,
              piece.startAngle,
              piece.endAngle,
              piece.top - piece.bottomStart,
              piece.bottomEnd - piece.bottomStart,
              piece.role,
            ),
            piece.index === layout.stepCount ? 'landing' : 'flight',
            baseSlots.slice(0, 2),
            new Matrix4().makeTranslation(0, piece.bottomStart, 0),
          )
        for (const step of layout.steps)
          support(
            (step.startAngle + step.endAngle) / 2,
            step.top - (stair.construction!.finishThickness + stair.construction!.treadThickness),
            stair.construction!.treadThickness,
          )
      } else {
        for (const step of layout.steps) {
          support((step.startAngle + step.endAngle) / 2, step.bottom, thickness)
          add(
            buildCurvedStepGeometry(
              innerRadius,
              outerRadius,
              step.startAngle,
              step.endAngle,
              step.top - step.bottom,
            ),
            'flight',
            baseSlots.slice(0, 2),
            new Matrix4().makeTranslation(0, step.bottom, 0),
          )
        }
        if (layout.landing)
          add(
            buildCurvedStepGeometry(
              innerRadius,
              outerRadius,
              layout.landing.startAngle,
              layout.landing.endAngle,
              thickness,
            ),
            'landing',
            baseSlots.slice(0, 2),
            new Matrix4().makeTranslation(0, layout.landing.bottom, 0),
          )
      }
    }
    const continuous =
      segments.some((segment) => segment.winder) ||
      stair.railingPath === 'continuous' ||
      stair.railingStyle === 'glass' ||
      stair.railingStyle === 'metal'
    if (!continuous)
      for (const piece of buildLegacyStairRailings(stair, stair, segments, nodes))
        add(piece.geometry, 'railing', [baseSlots[2]!], piece.matrix, stair.id, piece.name)
    if (continuous || stair.handrail) {
      const [guard, infill, handrail] = buildRails(
        stair,
        continuous ? resolveStairRailPaths(stair, nodes) : [],
        stair.handrail ? resolveStairHandrailPaths(stair, nodes) : [],
        continuous,
        continuous && stair.railingStyle === 'glass'
          ? resolveStairWalkInside(stair, nodes)
          : undefined,
      )
      add(guard, 'railing', [baseSlots[2]!])
      add(infill, 'railing', [baseSlots[3]!])
      add(handrail, 'handrail', [baseSlots[2]!])
    }
  }
  return {
    parts,
    materialSlots: slots,
    bounds: geometryBounds(parts),
    geometryHash: geometryHash({
      builderId: 'stair',
      builderVersion: 1,
      detail: input.detail,
      geometry: parts.map((part) => ({
        buffers: geometryBufferHash(part),
        matrix: Array.from(part.localMatrix!),
      })),
    }),
    detail: input.detail,
    depsVersion: input.depsVersion,
    previewGeneration: input.previewGeneration,
  }
}
