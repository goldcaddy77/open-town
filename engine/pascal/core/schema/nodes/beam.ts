// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { BaseNode, nodeType, objectId } from '../base'
import { projectStructuralParent, structuralConstruction, structuralFields } from '../element-construction'
import { ProfileSet } from '../profile'
import { default as dedent } from 'dedent'
import { z } from 'zod'

const INCH = 0.0254

const PlanPoint = z.tuple([z.number(), z.number()])

/**
 * What a beam is made of: sawn lumber (a solid timber or 2x plies nailed up), the same
 * pressure-treated for ground contact and the weather, LVL, glulam, or a steel W shape.
 */
export const BeamMaterial = z.enum(['sawn', 'pressure-treated', 'lvl', 'glulam', 'steel'])

export type BeamMaterial = z.infer<typeof BeamMaterial>

/**
 * How the joists it carries meet the beam (under the joists, or among them): a
 * dropped beam is under them, its top the plane they bear on; a flush beam is among them, the
 * joists hung from its sides.
 */
export const BeamPlacement = z.enum(['dropped', 'flush'])

export type BeamPlacement = z.infer<typeof BeamPlacement>

export const LegacyBeamNode = BaseNode.extend({
  id: objectId('beam'),
  type: nodeType('beam'),
  start: PlanPoint,
  end: PlanPoint,
  width: z
    .number()
    .positive()
    .default(5.5 * INCH),
  depth: z
    .number()
    .positive()
    .default(7.5 * INCH),
  size: z.string().optional(),
  plies: z.number().int().min(1).max(5).default(1),
  material: BeamMaterial.default('sawn'),
  placement: BeamPlacement.default('dropped'),
  topElevation: z.number().optional(),
  // A slab the beam belongs to (a porch's or a deck's): a reference for what builds and frames
  // around it, never its height.
  supportSlabId: z.string().optional(),
}).describe(
  dedent`
  Beam node - a horizontal framing member drawn by hand: a header over a porch's posts, a deck's
  beam, a girder under a floor, a beam across an open span
  - start/end: the beam's centreline, level-local plan points like a wall's
  - width/depth: the actual section, metres (every ply together across)
  - size: the nominal size of one ply as printed ("6x8", "2x10", "1-3/4x11-7/8"); absent = a
    custom section, labelled by its actual size
  - plies: how many plies of size are nailed up side by side
  - material: sawn, pressure-treated, lvl, glulam or steel
  - placement: dropped (the joists bear on its top) or flush (the joists hang from its sides)
  - topElevation: its top, level-local metres; absent = the level's ceiling plane over it (the
    top of the walls), a dropped beam hanging under it, a flush one in the ceiling framing
  - supportSlabId: the slab it belongs to, if any (a porch or a deck)
  `,
)

export const BeamNode = BaseNode.extend({
  ...structuralFields('beam'),
  section: ProfileSet.optional(),
  ...LegacyBeamNode.shape,
})
  .overwrite(projectStructuralParent)
  .describe(LegacyBeamNode.description!)

export const BeamConstruction = structuralConstruction('beam', BeamNode)

export type BeamNode = z.infer<typeof BeamNode>
