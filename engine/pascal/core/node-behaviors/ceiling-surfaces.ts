// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { automaticBoundary } from '../lib/surface-intent'
import { frame } from '../procedural-items/spatial'
import { type SurfaceHost } from '../registry/surface-host'
import { AnyNode } from '../schema/types'

export const ceilingSurfaceHost: SurfaceHost<Extract<AnyNode, { type: 'ceiling' }>> = {
  derived: automaticBoundary,
  features: () => ['underside'],
  evaluate: (node, feature, u, v) => frame([u, 0, -v], [Math.PI, 0, 0]),
  category: 'ceiling',
}
