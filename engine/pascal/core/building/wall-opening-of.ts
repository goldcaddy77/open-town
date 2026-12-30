// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { doorWallOpening } from '../lib/door-wall-opening'
import { nodeRegistry } from '../registry/registry'
import { type WallOpeningContribution } from '../registry/wall-opening'
import { AnyNode } from '../schema/types'

const BUILTIN_WALL_OPENINGS: Readonly<Record<string, WallOpeningContribution<any>>> = {
  door: doorWallOpening,
}

/**
 * The registered definition's wall-opening contribution, else core's for its kind, so agent
 * operations run without the built-in plugin loaded (MCP, CLI) keep the same checks.
 */
export function wallOpeningOf(kind: string): WallOpeningContribution<any> | undefined {
  return (
    nodeRegistry.get(kind)?.wallOpening ??
    (Object.hasOwn(BUILTIN_WALL_OPENINGS, kind) ? BUILTIN_WALL_OPENINGS[kind] : undefined)
  )
}

/** The band a node's part outside its cutout takes on its wall face, or null. */
export function wallOpeningFaceBand(node: AnyNode) {
  return wallOpeningOf(node.type)?.faceBand?.(node) ?? null
}
