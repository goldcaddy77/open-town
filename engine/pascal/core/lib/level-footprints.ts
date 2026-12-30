// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { WallNode } from '../schema/nodes/wall'
import { getWallPlanFootprint } from '../systems/wall/wall-footprint'
import { calculateWallMiters } from '../systems/wall/wall-joins'
import { containsPoint, type MultiPolygon, type Ring, union } from './polygon-boolean'
import { type LevelFootprintContext } from './room-topology-index'

const plateContexts = new WeakMap<MultiPolygon, LevelFootprintContext>()

export type ExposedInterval = {
  covered?: boolean
  polygonIndex: number
  edgeIndex: number
  t0: number
  t1: number
  start: [number, number]
  end: [number, number]
}

type Edge = { start: [number, number]; end: [number, number]; dx: number; dz: number }

type PreparedFootprints = { polygons: MultiPolygon; edges: Edge[] }

const exposureCache = new WeakMap<LevelFootprintContext, PreparedFootprints>()

const wallExposureCache = new WeakMap<
  readonly WallNode[],
  { signature: string; prepared: PreparedFootprints }
>()

const plateEdgeCache = new WeakMap<
  MultiPolygon,
  Array<Edge & { polygonIndex: number; edgeIndex: number }>
>()

function edges(ring: Ring): Edge[] {
  return ring.map((start, i) => {
    const end = ring[(i + 1) % ring.length]!
    return { start, end, dx: end[0] - start[0], dz: end[1] - start[1] }
  })
}

function prepareFootprints(rings: Ring[]): PreparedFootprints {
  const polygons = union(rings)
  return {
    polygons,
    edges: polygons.flatMap(({ outer, holes }) => [outer, ...holes].flatMap(edges)),
  }
}

function exposureFootprints(
  plate: MultiPolygon,
  source: readonly WallNode[] | LevelFootprintContext,
) {
  let context: LevelFootprintContext | undefined
  if ('wallFootprints' in source) context = source
  else {
    const candidate = plateContexts.get(plate)
    if (
      candidate &&
      candidate.walls.size === source.length &&
      source.every((wall) => candidate.walls.get(wall.id) === wall)
    )
      context = candidate
  }
  if (context) {
    let prepared = exposureCache.get(context)
    if (!prepared) {
      prepared = prepareFootprints([...context.wallFootprints.values()])
      exposureCache.set(context, prepared)
    }
    return prepared
  }
  const walls = source as readonly WallNode[]
  const signature = JSON.stringify(
    walls.map(({ id, start, end, thickness, justification, curveOffset }) => [
      id,
      start,
      end,
      thickness,
      justification,
      curveOffset,
    ]),
  )
  const cached = wallExposureCache.get(walls)
  if (cached?.signature === signature) return cached.prepared
  const miters = calculateWallMiters([...walls])
  const prepared = prepareFootprints(
    walls.map((wall) =>
      getWallPlanFootprint(wall, miters).map(({ x, y }): [number, number] => [x, y]),
    ),
  )
  wallExposureCache.set(walls, { signature, prepared })
  return prepared
}

const PARALLEL_SIN_TOL = 1e-2

const PARALLEL_DIST_TOL = 5e-4

/** Passing a topology context reuses its joined footprints across every plate in that revision. */
export function exposedIntervals(
  plate: MultiPolygon,
  walls: readonly WallNode[] | LevelFootprintContext,
  cover?: MultiPolygon,
  options?: { includeCovered?: boolean; splitAt?: MultiPolygon },
): ExposedInterval[] {
  if (!plate.length) return []
  const footprints = cover
    ? {
        polygons: cover,
        edges: cover.flatMap(({ outer, holes }) => [outer, ...holes].flatMap(edges)),
      }
    : exposureFootprints(plate, walls)
  const cuttingEdges = [
    ...footprints.edges,
    ...(options?.splitAt ?? []).flatMap(({ outer, holes }) => [outer, ...holes].flatMap(edges)),
  ]
  let plateEdges = plateEdgeCache.get(plate)
  if (!plateEdges) {
    plateEdges = plate.flatMap(({ outer, holes }, polygonIndex) =>
      [outer, ...holes]
        .flatMap(edges)
        .map((edge, edgeIndex) => ({ ...edge, polygonIndex, edgeIndex })),
    )
    plateEdgeCache.set(plate, plateEdges)
  }
  const result: ExposedInterval[] = []
  for (const { start, dx, dz, polygonIndex, edgeIndex } of plateEdges) {
    const lengthSq = dx * dx + dz * dz
    if (!lengthSq) continue
    const edgeLen = Math.sqrt(lengthSq)
    const ux = dx / edgeLen
    const uz = dz / edgeLen
    const at = (t: number): [number, number] => [start[0] + t * dx, start[1] + t * dz]
    const cuts = [0, 1]
    for (const { start: a, end: b, dx: ex, dz: ez } of cuttingEdges) {
      const cutLen = Math.hypot(ex, ez)
      if (!cutLen) continue
      const vx = ex / cutLen
      const vz = ez / cutLen
      const ax = a[0] - start[0]
      const az = a[1] - start[1]
      const sinAngle = Math.abs(ux * vz - uz * vx)
      // Polygon booleans quantize vertices onto a 0.1 mm grid, so rotated collinear edges
      // can drift slightly laterally and fail exact crossing or zero-cross checks.
      if (sinAngle <= PARALLEL_SIN_TOL) {
        const da = (a[0] - start[0]) * uz - (a[1] - start[1]) * ux
        const db = (b[0] - start[0]) * uz - (b[1] - start[1]) * ux
        if (Math.abs(da) <= PARALLEL_DIST_TOL && Math.abs(db) <= PARALLEL_DIST_TOL) {
          const ta = ((a[0] - start[0]) * dx + (a[1] - start[1]) * dz) / lengthSq
          const tb = ((b[0] - start[0]) * dx + (b[1] - start[1]) * dz) / lengthSq
          if (Math.max(ta, tb) > 0 && Math.min(ta, tb) < 1) {
            cuts.push(Math.max(0, Math.min(1, ta)), Math.max(0, Math.min(1, tb)))
          }
          continue
        }
      }
      const cross = dx * ez - dz * ex
      if (Math.abs(cross) < 1e-12) continue
      const t = (ax * ez - az * ex) / cross
      const u = (ax * dz - az * dx) / cross
      if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t)
    }
    const sorted = [...cuts].sort((a, b) => a - b)
    const minCutGap = 1e-5 / edgeLen
    const ordered: number[] = []
    for (const c of sorted) {
      if (ordered.length === 0) {
        ordered.push(c)
        continue
      }
      const last = ordered.at(-1)!
      if (c === 1) {
        if (last > 1 - minCutGap && last !== 0) ordered[ordered.length - 1] = 1
        else if (last !== 1) ordered.push(1)
        continue
      }
      if (c - last > minCutGap) ordered.push(c)
    }
    for (let i = 0; i < ordered.length - 1; i++) {
      const t0 = ordered[i]!,
        t1 = ordered[i + 1]!
      const covered = containsPoint(footprints.polygons, at((t0 + t1) / 2))
      if (t1 - t0 <= 1e-12 || (covered && !options?.includeCovered)) continue
      const previous = result.at(-1)
      if (
        previous?.polygonIndex === polygonIndex &&
        previous.edgeIndex === edgeIndex &&
        previous.t1 === t0 &&
        !options?.includeCovered
      ) {
        previous.t1 = t1
        previous.end = at(t1)
      } else
        result.push({
          polygonIndex,
          edgeIndex,
          t0,
          t1,
          start: at(t0),
          end: at(t1),
          ...(options?.includeCovered ? { covered } : {}),
        })
    }
  }
  return result
}
