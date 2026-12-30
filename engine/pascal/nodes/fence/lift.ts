// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { floorConstructionLift } from '../../core/lib/floor-construction-lift'
import { nodeRegistry } from '../../core/registry/registry'
import { isNativeSlab } from '../../core/schema/element-base-kinds'
import { FenceNode } from '../../core/schema/nodes/fence'
import { SlabNode } from '../../core/schema/nodes/slab'
import { AnyNode } from '../../core/schema/types'

/**
 * Elevation (meters above the level plane) a hosted fence stands at.
 *
 * A fence carrying `supportSlabId` is a railing on that slab's walking
 * surface (drawn onto a deck, or placed by a deck preset). The
 * host pins the lift only while it still exists as a slab on the fence's
 * own level — a stale host (deleted slab, reparented fence) silently
 * falls back to the level floor, mirroring the read-path rules of the
 * other `supportSlabId` carriers. Pure so it is unit-testable and
 * callable from the geometry builder with `ctx.resolve`.
 *
 * `levelBase` is what "the level floor" means here — the sculpted ground
 * under the fence (`levelBaseElevationAt`, reached through `ctx.levelBaseAt`
 * in the builder and {@link resolveFenceLiftElevationForNodes} everywhere
 * else), or 0 for a level with no terrain under it. A caller-resolved scalar
 * rather than a terrain lookup inside, so this stays pure and the sample stays
 * at the caller's chosen point; it substitutes for the literal `0` this used to
 * return in every unhosted branch, and nowhere else — a host slab that still
 * exists wins outright, so a railing on a deck pad keeps the pad's elevation
 * instead of following the hillside around it.
 */
export function resolveFenceLiftElevation(
  node: Pick<FenceNode, 'supportSlabId' | 'supportSurfaceNodeId' | 'supportOffset' | 'parentId'>,
  resolve: (id: string) => AnyNode | undefined,
  levelBase = 0,
  nodes: Record<string, AnyNode> = {},
  // What the support surface's height reads: wider than `nodes` where it needs the storey above.
  surfaceNodes: Record<string, AnyNode> = nodes,
): number {
  const offset = node.supportOffset ?? 0
  if (node.supportSurfaceNodeId) {
    const surface = resolve(node.supportSurfaceNodeId)
    const top = surface && nodeRegistry.forNode(surface)?.capabilities?.surfaces?.top
    if (surface && top && surface.parentId === node.parentId) {
      const height =
        typeof top.height === 'function' ? top.height(surface, { nodes: surfaceNodes }) : top.height
      const position = (surface as unknown as { position?: number[] }).position
      return (position?.[1] ?? 0) + height + floorConstructionLift(nodes, surface) + offset
    }
  }
  if (!node.supportSlabId) return levelBase + offset
  const host = resolve(node.supportSlabId)
  if (!isNativeSlab(host)) return levelBase + offset
  if ((host.parentId ?? null) !== (node.parentId ?? null)) return levelBase + offset
  const elevation = (host as SlabNode).elevation
  return (Number.isFinite(elevation) ? elevation : 0) + offset
}
