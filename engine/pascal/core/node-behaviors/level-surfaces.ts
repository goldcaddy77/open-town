// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type SurfaceHost } from '../registry/surface-host'
import { AnyNode } from '../schema/types'

export const levelSurfaceHost: SurfaceHost<Extract<AnyNode, { type: 'level' }>> = {
  supportScope: 'building',
  category: 'floor',
  ground: true,
}
