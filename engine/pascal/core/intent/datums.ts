// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

/** Pure feature declarations, shared by authoring, validation and snapping. */
export const DATUM_REGISTRY: Readonly<Record<string, readonly string[]>> = Object.freeze({
  slab: Object.freeze(['surface']),
  level: Object.freeze(['elevation', 'top']),
  roof: Object.freeze(['underside']),
  'structural-grid': Object.freeze(['axis']),
})
