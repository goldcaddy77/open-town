// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type Capabilities } from '../../../stand-ins'
import { coreDefinitions } from '../../registry/core-definitions'
import { capabilityOf, nodeRegistry, perRegistry } from '../../registry/registry'
import { AnyNode } from '../../schema/types'

type Grid = NonNullable<Capabilities['grid']>

export function gridOf(node: AnyNode): Grid | undefined {
  return capabilityOf(node, 'grid')
}

// Rebuild on plugin registration only. The live and detached grids use the
// same query selections; no scene traversal is needed to discover participants.
export const gridInputs = perRegistry(() => {
  const defs = new Map(Object.entries(coreDefinitions))
  for (const [kind, def] of nodeRegistry.kindEntries()) {
    const core = defs.get(kind)
    defs.set(kind, core ? { ...core, ...def.capabilities } : def.capabilities)
  }
  const indexed: string[] = [],
    hosts: string[] = [],
    consumers: string[] = [],
    support: string[] = [],
    hanging: string[] = []
  for (const [kind, { grid, floorPlaced }] of defs) {
    if (grid?.changes?.placement) {
      indexed.push(kind)
      if (!floorPlaced) hosts.push(kind)
    }
    if (floorPlaced || grid?.follows?.includes('floor')) consumers.push(kind)
    const covering = grid?.follows?.includes('covering')
    if (covering && !grid?.follows?.includes('floor')) hanging.push(kind)
    if (floorPlaced || grid?.changes?.outline || covering) support.push(kind)
  }
  return { indexed, hosts, consumers, support, hanging }
})
