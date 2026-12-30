// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type SurfaceHost } from '../registry/surface-host'
import { AnyNode } from '../schema/types'

export const siteSurfaceHost: SurfaceHost<Extract<AnyNode, { type: 'site' }>> = {
  supportScope: 'site',
  category: 'floor',
  ground: true,
}
