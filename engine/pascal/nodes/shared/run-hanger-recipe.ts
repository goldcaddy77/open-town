// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { hasWallChildOverlap } from '../../core/building/wall-opening-room'
import { getWallBaseElevationForNodes, getWallEffectiveHeightForNodes } from '../../core/hooks/spatial-grid/spatial-grid-manager'
import { isNativeWall } from '../../core/schema/element-base-kinds'
import { DuctSegmentNode } from '../../core/schema/nodes/duct-segment'
import { PipeSegmentNode } from '../../core/schema/nodes/pipe-segment'
import { AnyNode, type AnyNodeId } from '../../core/schema/types'
import { resolveCeilingHeight } from '../../core/services/level-height'
import { pointInPolygon } from '../../core/systems/slab/slab-support'
import { getWallCurveFrameAt } from '../../core/systems/wall/wall-curve'
import { getWallThickness } from '../../core/systems/wall/wall-footprint'
import { getWallLocalFaceZ } from '../../core/systems/wall/wall-frame'
import { type GeometryContext } from '../../stand-ins'
import { resolveWallAttachmentAtPlanPoint } from './wall-attach-target'
import { Vector3 } from 'three'

export type SupportedRun = DuctSegmentNode | PipeSegmentNode

export type RunHanger = { center: Vector3; anchor: Vector3; direction: Vector3; hostId: AnyNodeId }

export function hangerSceneNodes(ctx?: Partial<GeometryContext>): Record<AnyNodeId, AnyNode> {
  if (ctx?.sceneNodes) return ctx.sceneNodes
  const nodes: Record<AnyNodeId, AnyNode> = {}
  let root = ctx?.parent
  while (root?.parentId) {
    const parent = ctx?.resolve?.(root.parentId as AnyNodeId)
    if (!parent || parent.id === root.id) break
    root = parent
  }
  const visit = (node: AnyNode) => {
    if (nodes[node.id]) return
    nodes[node.id] = node
    if ('children' in node && Array.isArray(node.children)) {
      for (const id of node.children) {
        const child = ctx?.resolve?.(id as AnyNodeId)
        if (child) visit(child)
      }
    }
  }
  if (root) visit(root)
  return nodes
}

export type RunHangerSlot = {
  id: string
  segmentIndex: number
  fraction: number
  center: Vector3
  skipped: boolean
  hanger: RunHanger | null
}

/** Matches the inspector's spacing minimum; saved scenes may hold any positive value. */
const MIN_HANGER_SPACING = 0.05

/** Supports are planned on the main thread for every open view of the run. */
const MAX_RUN_HANGERS = 500

const MIN_SEGMENT_LENGTH = 0.05

export function planRunHangerSlots(
  run: SupportedRun,
  nodes: Record<AnyNodeId, AnyNode>,
): RunHangerSlot[] {
  if (!(run.autoHangers && run.parentId)) return []
  const requested = run.hangerSpacing ?? 1.5
  const reach = run.hangerMaxReach ?? 2
  if (!(Number.isFinite(requested) && requested > 0 && Number.isFinite(reach) && reach > 0))
    return []
  const spacing = Math.max(requested, MIN_HANGER_SPACING)
  const demand = (length: number) => Math.ceil(length / spacing)
  let total = 0
  let segments = 0
  for (let i = 1; i < run.path.length; i++) {
    const length = new Vector3(...run.path[i]!).distanceTo(new Vector3(...run.path[i - 1]!))
    if (!Number.isFinite(length)) return []
    if (length < MIN_SEGMENT_LENGTH) continue
    total += demand(length)
    segments++
  }
  if (!Number.isFinite(total)) return []
  // Reserve one per segment when possible. Round cumulative demand so the final
  // bends still receive their share, even if every segment needs rounding up.
  let visited = 0
  let processed = 0
  const hosts = Object.values(nodes).filter(
    (n) => n.parentId === run.parentId && (isNativeWall(n) || n.type === 'ceiling'),
  )
  const result: RunHangerSlot[] = []
  for (let i = 1; i < run.path.length && result.length < MAX_RUN_HANGERS; i++) {
    const start = new Vector3(...run.path[i - 1]!)
    const delta = new Vector3(...run.path[i]!).sub(start)
    const length = delta.length()
    if (length < MIN_SEGMENT_LENGTH) continue
    const direction = delta.clone().normalize()
    processed += demand(length)
    visited++
    let target = processed
    if (segments > MAX_RUN_HANGERS) {
      // More bends than slots. Sample across the run, retaining both end segments.
      target = 1 + Math.floor(((visited - 1) / (segments - 1)) * (MAX_RUN_HANGERS - 1))
    } else if (total > MAX_RUN_HANGERS) {
      const share = (processed - visited) / (total - segments)
      target = visited + Math.round(share * (MAX_RUN_HANGERS - segments))
    }
    const count = target - result.length
    for (let j = 0; j < count; j++) {
      const id = `${i - 1}:${j}`
      const override = run.hangerOverrides?.[id]
      const fraction = override?.fraction ?? (j + 0.5) / count
      const center = start.clone().addScaledVector(delta, fraction)
      let best: RunHanger | null = null
      let distance = reach
      for (const host of hosts) {
        if (override?.skipped || (override?.hostId && override.hostId !== host.id)) continue
        let anchor: Vector3
        if (host.type === 'ceiling') {
          if (
            !pointInPolygon(center.x, center.z, host.polygon) ||
            host.holes.some((h) => pointInPolygon(center.x, center.z, h))
          )
            continue
          const height = resolveCeilingHeight(host, nodes)
          if (height < center.y) continue
          anchor = new Vector3(center.x, height, center.z)
        } else if (isNativeWall(host)) {
          const thickness = getWallThickness(host)
          const hit = resolveWallAttachmentAtPlanPoint(
            host,
            [center.x, center.z],
            reach + thickness,
          )
          if (!hit) continue
          const base = getWallBaseElevationForNodes(host, nodes)
          const top =
            base + getWallEffectiveHeightForNodes(host, nodes, hit.localX / hit.wallLength)
          if (center.y < base || center.y > top) continue
          if (hasWallChildOverlap(host.id, nodes, hit.localX, center.y - base, 0.08, 0.08)) continue
          const frame = getWallCurveFrameAt(host, hit.localX / hit.wallLength)
          const side = hit.perpDistance >= 0 ? 1 : -1
          const faceOffset = getWallLocalFaceZ(host, side > 0 ? 'a' : 'b')
          anchor = new Vector3(
            frame.point.x - hit.dirY * faceOffset,
            center.y,
            frame.point.y + hit.dirX * faceOffset,
          )
          if (Math.abs(hit.perpDistance) < faceOffset * side - 0.001) continue
        } else continue
        const d = anchor.distanceTo(center)
        // A support along the run would overlap its body instead of holding it.
        if (d < 1e-6 || Math.abs(anchor.clone().sub(center).normalize().dot(direction)) > 0.95)
          continue
        if (d <= distance) {
          best = { center, anchor, direction, hostId: host.id }
          distance = d
        }
      }
      result.push({
        id,
        segmentIndex: i - 1,
        fraction,
        center,
        skipped: !!override?.skipped,
        hanger: best,
      })
    }
  }
  return result
}

export function planRunHangers(run: SupportedRun, nodes: Record<AnyNodeId, AnyNode>): RunHanger[] {
  return planRunHangerSlots(run, nodes).flatMap((slot) => (slot.hanger ? [slot.hanger] : []))
}
