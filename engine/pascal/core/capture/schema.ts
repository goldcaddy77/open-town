// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { z } from 'zod'

export const CaptureSessionLocatorSchema = z.object({
  sessionId: z.string().min(1),
  manifestUrl: z.string().min(1).optional(),
  schemaVersion: z.number().int().positive().optional(),
  revisionId: z.string().min(1).optional(),
})
