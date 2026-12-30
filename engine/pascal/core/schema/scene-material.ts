// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { MaterialSchema } from './material'
import { z } from 'zod'

export type SceneMaterialId = `mat_${string}`

export const SceneMaterial = z.object({
  id: z.string(),
  name: z.string(),
  material: MaterialSchema,
})

export type SceneMaterial = z.infer<typeof SceneMaterial>
