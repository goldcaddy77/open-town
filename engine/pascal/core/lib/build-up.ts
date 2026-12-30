// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { CeilingBuildUp, NominalLumber, RoofStructure } from '../schema/build-up'
import { CeilingNode } from '../schema/nodes/ceiling'
import { AnyNode, type AnyNodeId } from '../schema/types'
import { resolveCeilingHeight } from '../services/level-height'
import { CEILING_CLAMP_MARGIN, getCoveringSlabUndersideAt } from '../services/storey'

const inches = (value: number) => value * 0.0254

/**
 * Actual depth of dressed lumber (2021 IRC R602.3 / ALSC PS 20): what a
 * rafter, truss chord or ceiling joist of that size adds to its layer.
 */
export const LUMBER_DEPTH: Record<NominalLumber, number> = {
  '2x4': inches(3.5),
  '2x6': inches(5.5),
  '2x8': inches(7.25),
  '2x10': inches(9.25),
  '2x12': inches(11.25),
}

/** Batt and blown fill the framing cavity (and mound over it when deeper); rigid board adds its own. */
function framedDepth(
  framingDepth: number,
  insulation: { kind: string; thickness: number } | undefined,
): number {
  if (!insulation) return framingDepth
  if (insulation.kind === 'rigid') return framingDepth + insulation.thickness
  return Math.max(framingDepth, insulation.thickness)
}

/**
 * How deep a roof plane's structure stands over the plate plane its deck rises
 * from: a rafter's depth, its underside on the plates; a truss two chord
 * depths, its top chord on the bottom chord at the heel. The heel is plumb, a
 * chord's depth times the slope's cosine square to it, so two depths are the
 * most it takes: on a pitch θ the top chords sit d(1 − cos θ) under the
 * sheathing, never through it.
 */
export function roofStructureDepth(structure: RoofStructure): number {
  const depth = LUMBER_DEPTH[structure.size]
  return structure.system === 'trusses' ? 2 * depth : depth
}

/** A ceiling's thickness, up from its finished underside. */
export function ceilingBuildUpThickness(buildUp: CeilingBuildUp): number {
  return (
    (buildUp.finish?.thickness ?? 0) +
    framedDepth(buildUp.framing ? LUMBER_DEPTH[buildUp.framing.size] : 0, buildUp.insulation) +
    (buildUp.decking?.thickness ?? 0)
  )
}

/**
 * How far above its underside a ceiling's upper face stands: its build-up's
 * thickness, stopped short of the floor of the level above (a slab covering
 * any vertex or the centroid, as the height clamp samples it) so the two
 * never share a plane. 0 without a build-up.
 */
export function ceilingCapLift(
  ceiling: Pick<CeilingNode, 'buildUp' | 'height' | 'parentId' | 'polygon'>,
  nodes: Record<AnyNodeId, AnyNode>,
): number {
  const thickness = ceiling.buildUp ? ceilingBuildUpThickness(ceiling.buildUp) : 0
  if (!(thickness > 0) || typeof ceiling.parentId !== 'string') return Math.max(0, thickness)
  const underside = resolveCeilingHeight(ceiling, nodes)
  const polygon = ceiling.polygon
  let lift = thickness
  if (polygon.length > 0) {
    const cx = polygon.reduce((sum, [x]) => sum + x, 0) / polygon.length
    const cz = polygon.reduce((sum, [, z]) => sum + z, 0) / polygon.length
    for (const [x, z] of [...polygon, [cx, cz] as [number, number]]) {
      const above = getCoveringSlabUndersideAt(ceiling.parentId, nodes, x, z)
      if (above !== null) lift = Math.min(lift, above - CEILING_CLAMP_MARGIN - underside)
    }
  }
  return Math.max(0, lift)
}
