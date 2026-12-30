// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { Assembly } from './assembly'
import { z } from 'zod'

export const WallTypeDefinitionId = z.string().regex(/^custom-[A-Za-z0-9_-]{1,40}$/)

/**
 * A wall type of the project's own: a name and the
 * layers it builds from the exterior face inward around one framing core (an `Assembly` with
 * `face: 'exterior'`). Saved on the site (`SiteNode.wallTypes`), so it travels with the project
 * when it is reloaded or shared. A wall drawn with one copies its stack (`wallAssemblyPatch`): the
 * definition is the library entry, not a live link, so editing it changes the walls drawn next.
 */
export const WallTypeDefinition = z
  .object({
    id: WallTypeDefinitionId,
    label: z.string().trim().min(1).max(60),
    assembly: Assembly,
  })
  .superRefine((type, ctx) => {
    if (!type.assembly.layers.some((layer) => layer.core)) {
      ctx.addIssue({
        code: 'custom',
        message: 'A wall type is built around one core layer',
        path: ['assembly', 'layers'],
      })
    }
  })

export type WallTypeDefinition = z.infer<typeof WallTypeDefinition>
