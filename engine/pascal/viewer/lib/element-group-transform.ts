// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type TerrainField } from '../../core/lib/terrain-field'
import { commitTerrainField } from '../../core/lib/terrain-source-persisted'
import { editRecord } from '../../core/runtime/record-edits'
import { type AnyNodeId } from '../../core/schema/types'
import { getDrawnNode, useDrawnOverrides, useDrawnTerrain, useScene } from '../../stand-ins'

/** Live overrides are sparse. In particular a drag never copies the scene to resolve its hosts. */
const terrainSnapshots = new WeakMap<TerrainField, ReturnType<typeof commitTerrainField>>()

// A frame, its chart and the neighbouring wall solves consume the same sparse view.
const liveViews = new WeakMap<
  object,
  {
    overrides: object
    terrain: object
    added: object | undefined
    nodes: ReturnType<typeof useScene.getState>['nodes']
  }
>()

export function liveFrameNodes() {
  const nodes = useScene.document.retainedView().nodes
  const overrides = useDrawnOverrides.getState().overrides
  const terrain = useDrawnTerrain.getState()
  const { added } = useScene.document.transient.shown()
  if (!added && !overrides.size && !terrain.strokes.size && !terrain.remoteStrokes.size)
    return nodes
  const cached = liveViews.get(nodes)
  if (cached?.overrides === overrides && cached.terrain === terrain && cached.added === added)
    return cached.nodes
  const edited = editRecord(nodes)
  for (const [id, node] of Object.entries(added ?? {}))
    if (!nodes[id as AnyNodeId]) edited[node.id] = getDrawnNode(node)
  for (const id of overrides.keys()) {
    const node = nodes[id as AnyNodeId]
    if (node) edited[node.id] = getDrawnNode(node)
  }
  for (const id of new Set([...terrain.strokes.keys(), ...terrain.remoteStrokes.keys()])) {
    const site = edited[id as AnyNodeId]
    const field = terrain.fieldOf(id)
    if (site?.type !== 'site' || !field) continue
    let snapshot = terrainSnapshots.get(field)
    if (!snapshot) {
      snapshot = commitTerrainField(field)
      terrainSnapshots.set(field, snapshot)
    }
    edited[site.id] = { ...site, terrain: snapshot }
  }
  liveViews.set(nodes, { overrides, terrain, added, nodes: edited })
  return edited
}
