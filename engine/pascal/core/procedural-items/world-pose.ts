// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type FrameContext } from '../../stand-ins'
import { type BuiltInKind } from '../ingress/family-versions'
import { nodeRegistry } from '../registry/registry'
import { elementBaseKind } from '../schema/element-base-kinds'
import { isGeneralElement } from '../schema/element-class-names'
import { AnyNode } from '../schema/types'
import { ceilingFrame, chimneyFrame, elementFrame, itemFrame, openingFrame, roofSurfaceFrame, slabFrame, stackedLevelFrame, stairSegmentFrame, storedPlacementFrame, unitFrame, wallFrame } from './node-frames'
import { type Frame } from './spatial'

type NodeFrame = (node: AnyNode, ctx: FrameContext) => Frame | null

/** Core's frame for every kind of its node union: what a host with no definitions resolves. */
const BUILTIN_FRAMES: {
  [K in BuiltInKind]: (node: Extract<AnyNode, { type: K }>, ctx: FrameContext) => Frame | null
} = {
  site: storedPlacementFrame,
  building: storedPlacementFrame,
  elevator: storedPlacementFrame,
  unit: unitFrame,
  level: stackedLevelFrame,
  'lean-to-extension': storedPlacementFrame,
  column: storedPlacementFrame,
  beam: storedPlacementFrame,
  'construction-dimension': storedPlacementFrame,
  block: storedPlacementFrame,
  'structural-grid': storedPlacementFrame,
  wall: (node, ctx) => (isGeneralElement(node) ? elementFrame(node, ctx) : wallFrame(node, ctx)),
  separator: storedPlacementFrame,
  'floor-opening': storedPlacementFrame,
  fence: storedPlacementFrame,
  'fence-gate': storedPlacementFrame,
  'fence-opening': storedPlacementFrame,
  cabinet: itemFrame,
  'cabinet-module': itemFrame,
  item: itemFrame,
  'procedural-item': itemFrame,
  'imported-mesh': storedPlacementFrame,
  zone: storedPlacementFrame,
  slab: slabFrame,
  hedge: storedPlacementFrame,
  lawn: storedPlacementFrame,
  planting: storedPlacementFrame,
  tree: storedPlacementFrame,
  rock: storedPlacementFrame,
  ceiling: ceilingFrame,
  roof: storedPlacementFrame,
  'roof-segment': storedPlacementFrame,
  shelf: itemFrame,
  stair: storedPlacementFrame,
  'stair-segment': stairSegmentFrame,
  scan: storedPlacementFrame,
  guide: storedPlacementFrame,
  measurement: storedPlacementFrame,
  spawn: storedPlacementFrame,
  window: (node, ctx) =>
    isGeneralElement(node) ? elementFrame(node, ctx) : openingFrame(node, ctx),
  door: (node, ctx) => (isGeneralElement(node) ? elementFrame(node, ctx) : openingFrame(node, ctx)),
  'roof-vent': storedPlacementFrame,
  cupola: storedPlacementFrame,
  gutter: storedPlacementFrame,
  chimney: (node, ctx) =>
    isGeneralElement(node) ? elementFrame(node, ctx) : chimneyFrame(node, ctx),
  'solar-panel': roofSurfaceFrame,
  skylight: roofSurfaceFrame,
  dormer: storedPlacementFrame,
  downspout: storedPlacementFrame,
  'duct-segment': storedPlacementFrame,
  'duct-fitting': storedPlacementFrame,
  'duct-terminal': storedPlacementFrame,
  'hvac-equipment': storedPlacementFrame,
  lineset: storedPlacementFrame,
  'liquid-line': storedPlacementFrame,
  'pipe-segment': storedPlacementFrame,
  'pipe-fitting': storedPlacementFrame,
  'pipe-trap': storedPlacementFrame,
  robot: storedPlacementFrame,
  element: elementFrame,
  'element-type': () => null,
}

/** The registered definition's frame, else core's for its kind, else the stored placement. */
export function nodeParentFrame(
  node: AnyNode,
  ctx: FrameContext,
  builtinOnly = ctx.builtinOnly,
): Frame | null {
  if (builtinOnly) {
    if (isGeneralElement(node)) return elementFrame(node, ctx)
    return (
      (BUILTIN_FRAMES[node.type as BuiltInKind] as NodeFrame | undefined) ?? storedPlacementFrame
    )(node, ctx)
  }
  if (isGeneralElement(node) && elementBaseKind(node.type)) return elementFrame(node, ctx)
  if (isGeneralElement(node)) return (nodeRegistry.forNode(node)?.frame ?? elementFrame)(node, ctx)
  const frameFor =
    nodeRegistry.forNode(node)?.frame ??
    (Object.hasOwn(BUILTIN_FRAMES, node.type)
      ? (BUILTIN_FRAMES[node.type as BuiltInKind] as NodeFrame)
      : storedPlacementFrame)
  return frameFor(node, ctx)
}
