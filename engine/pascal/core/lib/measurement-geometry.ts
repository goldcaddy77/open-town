// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { MeasurementPoint } from '../schema/nodes/measurement'

const GEOMETRY_EPSILON = 1e-9

export const MEASUREMENT_PLANAR_TOLERANCE = 0.01

const subtract = (a: MeasurementPoint, b: MeasurementPoint): MeasurementPoint => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
]

const dot = (a: MeasurementPoint, b: MeasurementPoint): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

const magnitude = (point: MeasurementPoint): number => Math.hypot(point[0], point[1], point[2])

export function measurementAreaVector(points: readonly MeasurementPoint[]): MeasurementPoint {
  if (points.length < 3) return [0, 0, 0]

  let x = 0
  let y = 0
  let z = 0

  for (let index = 0; index < points.length; index++) {
    const current = points[index]!
    const next = points[(index + 1) % points.length]!
    x += (current[1] - next[1]) * (current[2] + next[2])
    y += (current[2] - next[2]) * (current[0] + next[0])
    z += (current[0] - next[0]) * (current[1] + next[1])
  }

  return [x / 2, y / 2, z / 2]
}

export function measurementNormal(points: readonly MeasurementPoint[]): MeasurementPoint | null {
  const areaVector = measurementAreaVector(points)
  const length = magnitude(areaVector)
  if (!Number.isFinite(length) || length <= GEOMETRY_EPSILON) return null

  return [areaVector[0] / length, areaVector[1] / length, areaVector[2] / length]
}

export function areMeasurementPointsCoplanar(
  points: readonly MeasurementPoint[],
  tolerance = 1e-6,
): boolean {
  if (points.length < 3 || !Number.isFinite(tolerance)) return false

  const normal = measurementNormal(points)
  if (!normal) return false

  const origin = points[0]!
  const absoluteTolerance = Math.abs(tolerance)
  return points.every(
    (point) => Math.abs(dot(subtract(point, origin), normal)) <= absoluteTolerance,
  )
}
