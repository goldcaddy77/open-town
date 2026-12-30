// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type NodePredicate } from '../runtime/dependencies'
import { type Collection, type CollectionId } from '../schema/collections'
import { SceneMaterial, type SceneMaterialId } from '../schema/scene-material'
import { AnyNode, type AnyNodeId } from '../schema/types'

export interface DocumentReader {
  get(id: AnyNodeId): AnyNode | undefined
  query(predicate: NodePredicate): readonly AnyNode[]
  byKind(type: string): readonly AnyNode[]
  byParent(id: AnyNodeId | null): readonly AnyNode[]
  byLevel(id: AnyNodeId | null): readonly AnyNode[]
  byHost(id: AnyNodeId): readonly AnyNode[]
  byType(id: AnyNodeId): readonly AnyNode[]
  byAssembly(id: AnyNodeId): readonly AnyNode[]
  byCollection(id: CollectionId): readonly AnyNode[]
  children(id: AnyNodeId): readonly AnyNodeId[]
  roots(): readonly AnyNodeId[]
  getCollection(id: CollectionId): Collection | undefined
  getMaterial(id: SceneMaterialId): SceneMaterial | undefined
  installedPlugins(): readonly string[]
}
