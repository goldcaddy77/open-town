// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { BeamMaterial, BeamNode } from '../schema/nodes/beam'
import { AnyNode, type AnyNodeId } from '../schema/types'
import { DEFAULT_LEVEL_HEIGHT } from '../services/level-height'
import { getWallPlaneTop } from '../services/storey'

type Nodes = Record<AnyNodeId, AnyNode>

type P = [number, number]

/**
 * How each material looks, from the material library: fir for sawn lumber, a weathered grey-brown
 * for treated, the pale veneer of an LVL, the warm laminations of a glulam, steel.
 */
export const BEAM_MATERIAL_LIBRARY_REFS: Record<BeamMaterial, string> = {
  sawn: 'library:wood-woodfine2',
  'pressure-treated': 'library:wood-woodplank19',
  lvl: 'library:wood-woodfine22',
  glulam: 'library:wood-woodfine13',
  steel: 'library:metal-steel',
}

/** A beam's plan, level-local: its centreline, run, the way it runs and across it. */
export type BeamPlan = {
  start: P
  end: P
  length: number
  /** Unit vector start → end. */
  direction: P
  /** Unit vector to the left of the run (the wall convention's +normal). */
  normal: P
  width: number
}

export function beamPlan(beam: Pick<BeamNode, 'start' | 'end' | 'width'>): BeamPlan {
  const dx = beam.end[0] - beam.start[0]
  const dz = beam.end[1] - beam.start[1]
  const length = Math.hypot(dx, dz)
  const direction: P = length > 1e-9 ? [dx / length, dz / length] : [1, 0]
  return {
    start: [beam.start[0], beam.start[1]],
    end: [beam.end[0], beam.end[1]],
    length,
    direction,
    normal: [-direction[1], direction[0]],
    width: beam.width,
  }
}

/**
 * The ceiling plane over a beam, level-local: the top of the level's walls there, the storey's
 * height or the underside of a slab of the level above that covers the beam (`getWallPlaneTop`
 * over the beam's width, as for a wall).
 */
export function beamCeilingPlane(
  nodes: Nodes,
  beam: Pick<BeamNode, 'start' | 'end' | 'width' | 'parentId'>,
): number {
  if (!beam.parentId) return DEFAULT_LEVEL_HEIGHT
  return getWallPlaneTop(
    { start: beam.start, end: beam.end, thickness: beam.width },
    beam.parentId,
    nodes,
  )
}

/**
 * Where a beam's top is, level-local. A stored `topElevation` stands; without one the beam
 * follows the ceiling plane over it: a dropped beam hangs under it, the joists bearing on its
 * top, and a flush one sits in the ceiling framing with its underside on it.
 */
export function beamTopElevation(
  nodes: Nodes,
  beam: Pick<
    BeamNode,
    'start' | 'end' | 'width' | 'depth' | 'parentId' | 'placement' | 'topElevation'
  >,
): number {
  if (beam.topElevation !== undefined) return beam.topElevation
  const plane = beamCeilingPlane(nodes, beam)
  return beam.placement === 'flush' ? plane + beam.depth : plane
}

/** Rectangles about the section centre, shared by render buffers and IFC solids.
 * A 1.5 mm seam separates adjacent plies without changing their outside faces. */
export function beamSection(beam: Pick<BeamNode, 'width' | 'depth' | 'plies' | 'material'>) {
  const { width, depth } = beam
  const box = (height: number, across: number, y: number, z: number) => ({ height, across, y, z })
  if (beam.material === 'steel') {
    // A W8x10's flanges are 0.205 in, its web 0.17 in: the same proportions at any size.
    const flange = Math.max(0.004, depth * 0.026)
    const web = Math.max(0.003, width * 0.043)
    return [
      box(flange, width, depth / 2 - flange / 2, 0),
      box(flange, width, -depth / 2 + flange / 2, 0),
      box(depth - flange * 2, web, 0, 0),
    ]
  } else if (beam.plies > 1) {
    // The seams fall between the plies; the outer faces stay the beam's.
    const seam = Math.min(0.0015, width / beam.plies / 2)
    const ply = (width - seam * (beam.plies - 1)) / beam.plies
    return Array.from({ length: beam.plies }, (_, index) =>
      box(depth, ply, 0, -width / 2 + ply / 2 + index * (ply + seam)),
    )
  } else {
    return [box(depth, width, 0, 0)]
  }
}
