// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type SceneNodes } from '../agent-operations/types'
import { type Collection } from '../schema/collections'
import { SceneMaterial } from '../schema/scene-material'
import { AnyNode } from '../schema/types'
import { type CollectionPredicate, type NodePredicate } from './dependencies'

/**
 * Reads a scene's document. A tracked reader records each read as a `Dependency`; values it
 * returns (nodes, collections, the `nodes` and `collections` records) are read-only views whose
 * field reads are recorded too. Code that only copies an entity through to a write wraps it in
 * `untracked` first: copying is not a read.
 */
export interface DocumentReader {
  /** The node, or undefined: either way its presence is recorded. */
  get(id: string): AnyNode | undefined
  /** Entities matching a query; the matching ids are recorded, absent matches included. */
  query(query: { entity: 'node'; where?: NodePredicate }): AnyNode[]
  query(query: { entity: 'collection'; where?: CollectionPredicate }): Collection[]
  query(query: { entity: 'material' }): SceneMaterial[]
  query(query: { entity: 'root' }): AnyNode[]
  /** A parent's children in order, recording the order: for reads whose result depends on it. */
  orderedChildren(id: string): string[]
  collection(id: string): Collection | undefined
  material(id: string): SceneMaterial | undefined
  installedPlugins(): readonly string[]
  /**
   * The nodes as a record, for operations written against `SceneNodes`. A node read through it is
   * recorded like `get`; enumerating it records a query over every node (conservative: any
   * created or deleted node then conflicts). Prefer `query`.
   */
  readonly nodes: SceneNodes
  /** The collections as a record, recorded like `nodes`. */
  readonly collections: Readonly<Record<string, Collection>>
  /**
   * The view of another version of the nodes record (one this scene held earlier), recorded like
   * `nodes`; comparing two versions node by node by identity holds across views.
   */
  track(nodes: SceneNodes): SceneNodes
}

const rawOfView = new WeakMap<object, object>()

/** Selections over one version of a record, recorded by the reader that viewed it. */
export type VersionQueries = Pick<DocumentReader, 'query' | 'orderedChildren'>

const queriesOfRecord = new WeakMap<object, VersionQueries>()

/**
 * The tracked selections behind a record view, when it is one (a detached scene's): helpers that
 * receive `SceneNodes` query through them, so they record what they select rather than everything.
 * They read the version the view is of, not the scene's current one.
 */
export function readerOf(record: object): VersionQueries | undefined {
  return queriesOfRecord.get(record)
}

/** The plain value behind a tracked view (copying it records nothing); other values as they are. */
export function untracked<T>(value: T): T {
  return value && typeof value === 'object' ? ((rawOfView.get(value) as T) ?? value) : value
}
