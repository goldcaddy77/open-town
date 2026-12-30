// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type SurfaceOffer } from '../intent/host-surfaces'
import { evaluateSurface, openingHostCoordinates, openingHostFeatures, surfaceCoordinates, surfaceFeatures } from '../intent/surface-charts'
import { type RoofSurfaceLine } from '../node-behaviors/roof-segment-lines'
import { type Vec3 } from '../procedural-items/recipe'
import { type Frame } from '../procedural-items/spatial'
import { DoorNode } from '../schema/nodes/door'
import { WindowNode } from '../schema/nodes/window'
import { AnyNode } from '../schema/types'
import { type PlacementSurface } from './placement'
import { capabilityOf, kindsWith, perRegistry } from './registry'

type Get = (id: string) => AnyNode | undefined

type SurfaceQueries = {
  surfaceFeatures: typeof surfaceFeatures
  surfaceCoordinates: typeof surfaceCoordinates
}

type SurfaceHit = { host: AnyNode; feature?: string }

type SurfaceHitContext = SurfaceQueries & {
  nodes: Readonly<Record<string, AnyNode>>
  opening: boolean
  localPoint: (id: string) => Vec3
  openingHostFeatures: typeof openingHostFeatures
  openingHostCoordinates: typeof openingHostCoordinates
  parentHit: (parent: AnyNode) => SurfaceHit
}

/**
 * One face of a roof seen from below, in the plan of the level holding the roof. `past`: no face of
 * it, but where it would go on beyond the end the roof has at `from`, straight on along its ridge.
 */
export type UndersideFace = {
  outline: [number, number][]
  at: (x: number, z: number) => number
  past?: { from: [number, number]; along: [number, number] }
}

/** The faces a kind offers to others, what its top follows and what lies on it. */
export type SurfaceHost<N = AnyNode> = {
  /** Cuttable surface charts beyond the planar door/window placement charts. */
  acceptsCut?: (node: N, feature: string) => boolean
  opening?: {
    features: (node: N) => string[]
    coordinates?: (node: N, feature: string, point: Vec3) => Vec3
    evaluate?: (node: N, feature: string, u: number, v: number) => Frame | null
    fields?: (node: N, feature?: string) => Partial<DoorNode | WindowNode>
    distance?: (node: N, point: Vec3) => number
    outside?: (node: N) => 1 | -1 | null
  }
  derived?: (node: N) => boolean
  supportScope?: 'building' | 'site'
  /** The fields that make up its top: what it follows, its height, its shape. */
  topFields?: readonly string[]
  /** Those of them that are worked out while it follows something; the others are a person's. */
  topShown?: readonly string[]
  /** What the tops of walls under it can follow. */
  underside?: (node: N, get: Get) => UndersideFace[]
  lines?: (node: N) => RoofSurfaceLine[]
  category?: PlacementSurface
  /** What each surface can take; one left out is read from the way it faces. */
  offers?: (node: N, feature: string) => SurfaceOffer | undefined
  /** With no surface of its own, it is the ground itself. */
  ground?: true
  features?: (node: N, get: Get) => string[]
  evaluate?: (node: N, feature: string, u: number, v: number, get: Get) => Frame
  coordinates?: (
    node: N,
    feature: string,
    point: Vec3,
    get: Get,
    evaluate: typeof evaluateSurface,
  ) => { u: number; v: number; offset: number }
  boundary?: (
    node: N,
    feature: string,
    get: Get,
    evaluate: typeof evaluateSurface,
  ) => Vec3[] | undefined
  hit?: (node: N, context: SurfaceHitContext) => SurfaceHit
  featureAt?: (node: N, point: Vec3, queries: SurfaceQueries) => string | undefined
  members?: (node: N, get: Get) => AnyNode[]
}

export const surfaceHostOf = (node: AnyNode) => capabilityOf(node, 'surfaceHost')

/** Asked for every small set of nodes that is indexed. */
export const verticalSurfaceKinds = perRegistry(() => ({
  local: kindsWith(
    'surfaceHost',
    (host) =>
      host.supportScope !== 'site' && !!(host.supportScope || host.topFields?.includes('top')),
  ),
  global: kindsWith('surfaceHost', (host) => host.supportScope === 'site'),
}))

/** Whether its top can follow something, such as a roof: `topFollowOf` says how. */
export const canFollowTop = (node: AnyNode) => !!surfaceHostOf(node)?.topFields?.includes('top')
