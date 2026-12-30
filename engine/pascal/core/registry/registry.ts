// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type AnyNodeDefinition, type Capabilities, type FloorPlacedConfig, type InspectorExtension, type NodeRegistry, type RegisteredNodeDefinition } from '../../stand-ins'
import { type NodeSchema } from '../schema/construction'
import { ELEMENT_BASE_KINDS, elementBaseKind, isNativeConstruction } from '../schema/element-base-kinds'
import { FREE_ELEMENT_CLASSES, isGeneralElement } from '../schema/element-class-names'
import { AnyNode } from '../schema/types'
import { coreDefinition, coreDefinitions } from './core-definitions'
import { normalizeHandleList } from './normalize-handles'
import { z } from 'zod'

const pluginIdsByKind = new Map<string, string>()

/** What plugin kinds can do (`Plugin.kinds`), known also where their definitions are not loaded. */
const pluginKinds = new Map<string, Capabilities>()

// Inspector-card sections contributed by plugins, fanned out per node kind
// (`Plugin.inspectorExtensions`). Filled by `loadPlugin`, cleared by the
// test reset alongside `pluginIdsByKind`. Consumers re-derive on the
// registry-version bump — plugins load asynchronously, after first mount.
const inspectorExtensionsByKind = new Map<string, InspectorExtension[]>()

// ---------------------------------------------------------------------------
// Registry change notification. Plugin kinds register ASYNCHRONOUSLY (app
// bootstraps discover them via dynamic imports — see `discoverPlugins`), so
// any consumer that snapshots the registry at mount (the selection managers'
// `getSelectableKinds()` subscription lists) goes stale the moment a plugin
// loads after it. `_register` / `_reset` bump a monotonic version and notify
// listeners; `useRegistryVersion()` (registry/use-registry-version.ts) turns
// that into a React re-render so effects can re-derive their kind lists.
// ---------------------------------------------------------------------------

let registryVersion = 0

const registryListeners = new Set<() => void>()

function notifyRegistryChanged(): void {
  registryVersion += 1
  // Copy before iterating — a listener may unsubscribe (or subscribe) as a
  // consequence of the notification.
  for (const listener of [...registryListeners]) listener()
}

/** Monotonic counter, bumped on every kind registration (and test reset). */
export function getRegistryVersion(): number {
  return registryVersion
}

/** What is read of the registered kinds, worked out again only when they change. */
export function perRegistry<T>(read: () => T): () => T {
  let known: { version: number; value: T } | undefined
  return () => {
    if (known?.version !== registryVersion) known = { version: registryVersion, value: read() }
    return known.value
  }
}

// True in dev / test builds, false in production. Tries Vite's
// `import.meta.env.DEV` first (the editor app's bundler) and falls back
// to `process.env.NODE_ENV !== 'production'` for Node test runners.
function isDevMode(): boolean {
  try {
    const meta = import.meta as { env?: { DEV?: boolean } }
    if (typeof meta?.env?.DEV === 'boolean') return meta.env.DEV
  } catch {
    // import.meta unavailable in some CJS contexts — fall through.
  }
  if (typeof process !== 'undefined' && process.env?.NODE_ENV) {
    return process.env.NODE_ENV !== 'production'
  }
  // No environment signal — be safe and treat as production.
  return false
}

const freeClasses: ReadonlySet<string> = new Set(FREE_ELEMENT_CLASSES)

export function assertValidDefinition(def: AnyNodeDefinition, kinds = ELEMENT_BASE_KINDS): void {
  const entry = elementBaseKind(def.kind, kinds)
  if (Boolean(entry) !== (def.elementBase === true) || (entry && def.schemaVersion < entry.version))
    throw new Error(`[registry] elementBase mismatch: ${def.kind}`)
  if (freeClasses.has(def.kind)) {
    throw new Error(`[registry] reserved element class: "${def.kind}"`)
  }
  if (typeof def.kind !== 'string' || def.kind.length === 0) {
    throw new Error('[registry] NodeDefinition.kind must be a non-empty string')
  }
  if (typeof def.schemaVersion !== 'number' || def.schemaVersion < 1) {
    throw new Error(
      `[registry] NodeDefinition.schemaVersion must be a positive integer (kind: "${def.kind}")`,
    )
  }
}

function duplicateKindError(kind: string): Error {
  return new Error(`[registry] duplicate node kind: "${kind}" already registered`)
}

/**
 * A kind as it is read: one that says where it goes, and stores it, can be moved unless it says
 * otherwise.
 */
function registered(def: AnyNodeDefinition): RegisteredNodeDefinition {
  const { handles, placement, capabilities, schema } = def
  const moves =
    placement &&
    !capabilities.movable &&
    (!!placement.family || 'position' in schema.shape || 'polygon' in schema.shape)
  if (!handles && !moves) return def as RegisteredNodeDefinition
  return {
    ...def,
    ...(moves && {
      capabilities: {
        ...capabilities,
        movable: { axes: ['x', 'z'], gridSnap: true, byBody: true },
      },
    }),
    ...(handles && { handles: normalizeHandleList(handles) }),
  } as RegisteredNodeDefinition
}

class NodeRegistryImpl implements NodeRegistry {
  private readonly defs = new Map<string, RegisteredNodeDefinition>()

  private readonly recipeViews = new WeakMap<AnyNodeDefinition, RegisteredNodeDefinition>()
  private readonly classViews = new Map<string, RegisteredNodeDefinition>()

  private classKinds: ReadonlySet<string> = new Set()

  has(kind: string): boolean {
    return this.get(kind) !== undefined
  }

  /** Kind lookups describe creation. An existing occurrence selects its construction first. */
  forNode(node: { type: string }): RegisteredNodeDefinition | undefined {
    const definition = this.get(
      elementBaseKind(node.type) && isGeneralElement(node) ? 'element' : node.type,
    )
    if (!definition?.nativeRecipes || !isNativeConstruction(node)) return definition
    const recipe = definition.nativeRecipes[node.shapeSource.recipeId]
    if (!recipe || !Object.hasOwn(definition.nativeRecipes, node.shapeSource.recipeId))
      return definition
    let view = this.recipeViews.get(recipe)
    if (!view) {
      view = registered(recipe)
      this.recipeViews.set(recipe, view)
    }
    return view
  }

  get(kind: string): RegisteredNodeDefinition | undefined {
    const registered = this.defs.get(kind)
    if (registered) return registered
    const cached = this.classViews.get(kind)
    if (cached) return cached
    const element = this.defs.get('element')
    if (!this.classKinds.has(kind) || !element?.classKinds) return undefined
    const view = {
      ...element,
      kind,
      schema: element.classKinds.schema.safeExtend({ type: z.literal(kind) }),
      defaults: () => {
        const { bimClass: _bimClass, ...defaults } = element.defaults()
        return defaults
      },
    }
    this.classViews.set(kind, view)
    return view
  }

  entries(): IterableIterator<[string, RegisteredNodeDefinition]> {
    return this.defs.entries()
  }

  *kindEntries(): IterableIterator<[string, RegisteredNodeDefinition]> {
    yield* this.entries()
    for (const def of this.defs.values()) {
      for (const kind of def.classKinds?.kinds ?? []) yield [kind, this.get(kind)!]
    }
  }

  schemas(): NodeSchema[] {
    return Array.from(this.defs.values()).flatMap((d) =>
      d.classKinds ? [d.schema, d.classKinds.schema] : [d.schema],
    )
  }

  get size(): number {
    return this.defs.size
  }

  // Internal — exposed via registerNode below.
  _register(def: AnyNodeDefinition): void {
    assertValidDefinition(def)
    // Duplicate-kind handling depends on environment:
    //   - **Production**: throw. The plugin-authoring contract
    //     (`wiki/architecture/plugin-authoring.md`) guarantees that two
    //     plugins shipping `kind: 'couch'` is a startup-time error, not
    //     a silent overwrite — collisions need to be visible.
    //   - **Dev (HMR)**: replace with a warning. Saving `def.ts` would
    //     otherwise either crash on re-execute or skip it entirely,
    //     leaving stale descriptors pinned in memory.
    if (this.defs.has(def.kind)) {
      if (isDevMode()) {
        console.warn(`[registry] re-registering node kind "${def.kind}" (HMR)`)
      } else {
        throw duplicateKindError(def.kind)
      }
    }
    this.invalidateClassViews(def)
    this.defs.set(def.kind, registered(def))
    notifyRegistryChanged()
  }

  // Internal to `loadPlugin`: stores already-validated definitions without
  // notifying, so a plugin commits all of its state before listeners run.
  _commit(defs: readonly AnyNodeDefinition[]): void {
    for (const def of defs) {
      if (this.defs.has(def.kind)) {
        console.warn(`[registry] re-registering node kind "${def.kind}" (HMR)`)
      }
      this.invalidateClassViews(def)
      this.defs.set(def.kind, registered(def))
    }
  }

  private invalidateClassViews(def: AnyNodeDefinition): void {
    if (def.kind !== 'element') return
    this.classViews.clear()
    this.classKinds = new Set(def.classKinds?.kinds)
  }

  // Test-only — clears the registry. Not exported from the package barrel.
  _reset(): void {
    this.classViews.clear()
    this.classKinds = new Set()
    this.defs.clear()
    pluginIdsByKind.clear()
    pluginKinds.clear()
    inspectorExtensionsByKind.clear()
    notifyRegistryChanged()
  }

  // Test-only — captures the registry (definitions + plugin bookkeeping) and
  // returns a restore function. The registry is a module singleton and bun
  // runs a package's test files sequentially in ONE process, so a test that
  // registers a throwaway kind (or `_reset()`s) without restoring leaks that
  // state into every later test FILE — and file order varies by platform
  // (macOS vs CI Linux), which turns the leak into an order-dependent flake.
  // Wrap registry mutations in `const restore = nodeRegistry._snapshot()`
  // + `restore()` in `afterEach`/`finally`.
  _snapshot(): () => void {
    const defs = new Map(this.defs)
    const pluginIds = new Map(pluginIdsByKind)
    const declared = new Map(pluginKinds)
    const extensions = new Map(
      Array.from(inspectorExtensionsByKind, ([kind, list]) => [kind, [...list]] as const),
    )
    return () => {
      this.classViews.clear()
      this.defs.clear()
      for (const [kind, def] of defs) this.defs.set(kind, def)
      this.classKinds = new Set(this.defs.get('element')?.classKinds?.kinds)
      pluginIdsByKind.clear()
      for (const [kind, id] of pluginIds) pluginIdsByKind.set(kind, id)
      pluginKinds.clear()
      for (const [kind, can] of declared) pluginKinds.set(kind, can)
      inspectorExtensionsByKind.clear()
      for (const [kind, list] of extensions) inspectorExtensionsByKind.set(kind, [...list])
      notifyRegistryChanged()
    }
  }
}

const registryImpl = new NodeRegistryImpl()

export const nodeRegistry: NodeRegistry & {
  forNode: NodeRegistryImpl['forNode']
  _register: (def: AnyNodeDefinition) => void
  _reset: () => void
  _snapshot: () => () => void
} = registryImpl

/** Whether `node` takes part in floor-placement collision (`FloorPlacedConfig.collides`). */
export function floorPlacedCollides(
  floorPlaced: FloorPlacedConfig | undefined,
  node: AnyNode,
): boolean {
  const collides = floorPlaced?.collides
  return typeof collides === 'function' ? collides(node) : collides === true
}

/** A partial host contributes only the capabilities it implements. */
export function capabilityOf<K extends keyof Capabilities>(
  node: { type: string },
  key: K,
): Capabilities[K] {
  const registered = nodeRegistry.forNode(node)?.capabilities
  // Floor placement is opt-in. Restoring a missing placement on a registered
  // kind would move it vertically when terrain or a support changes.
  if (registered && key === 'floorPlaced') return registered[key]
  return registered?.[key] ?? coreDefinition(node)[key] ?? pluginKinds.get(node.type)?.[key]
}

/** The kinds whose definition answers a question so, core's before a plugin's. */
export function kindsWith<K extends keyof Capabilities>(
  key: K,
  test: (value: NonNullable<Capabilities[K]>) => boolean,
): string[] {
  const kinds = new Set<string>()
  const add = (kind: string, value: Capabilities[K]) => value && test(value) && kinds.add(kind)
  for (const [kind, core] of Object.entries(coreDefinitions)) add(kind, core[key])
  for (const [kind, plugin] of pluginKinds) add(kind, plugin[key])
  for (const [kind, def] of nodeRegistry.entries()) add(kind, def.capabilities?.[key])
  return [...kinds]
}
