// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { BaseNode, nodeType, objectId } from '../base'
import { z } from 'zod'

export const SeparatorNode = BaseNode.extend({
  id: objectId('separator'),
  type: nodeType('separator'),
  start: z.tuple([z.number(), z.number()]),
  end: z.tuple([z.number(), z.number()]),
}).describe(
  'A virtual, zero-thickness room boundary. A level child with start and end in level-local XZ metres; no physical wall body.',
)

export type SeparatorNode = z.infer<typeof SeparatorNode>
