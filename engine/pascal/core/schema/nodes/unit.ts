// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { BaseNode, nodeType, objectId } from '../base'
import { z } from 'zod'

export const UNIT_KINDS = ['apartment', 'hotel-room', 'commercial', 'common'] as const

export const DEFAULT_UNIT_COLOR = '#f59e0b'

export const UnitNode = BaseNode.extend({
  id: objectId('unit'),
  type: nodeType('unit'),
  name: z.string().default('Unit'),
  kind: z.enum(UNIT_KINDS).default('apartment'),
  members: z.array(objectId('zone')).default([]),
  color: z.string().default(DEFAULT_UNIT_COLOR),
  metadata: z.record(z.string(), z.unknown()).optional().default({}),
})

export type UnitNode = z.infer<typeof UnitNode>
