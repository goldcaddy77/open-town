// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { PLANTING_LIMITS } from '../schema/nodes/planting-limits'

export type PlantingPoint = [number, number]

/** Signed XZ area, evaluated about one vertex to retain precision away from the origin. */
export function plantingArea(outline: readonly PlantingPoint[]): number {
  const origin = outline[0]
  if (!origin) return 0
  let twice = 0
  for (let i = 1; i + 1 < outline.length; i++) {
    const a = outline[i] as PlantingPoint
    const b = outline[i + 1] as PlantingPoint
    twice += (a[0] - origin[0]) * (b[1] - origin[1]) - (b[0] - origin[0]) * (a[1] - origin[1])
  }
  return twice / 2
}

export function plantingBounds(outline: readonly PlantingPoint[]) {
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity
  for (const [x, z] of outline) {
    minX = Math.min(minX, x)
    minZ = Math.min(minZ, z)
    maxX = Math.max(maxX, x)
    maxZ = Math.max(maxZ, z)
  }
  return { minX, minZ, maxX, maxZ }
}

const cross = (a: PlantingPoint, b: PlantingPoint, c: PlantingPoint) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

function intersects(a: PlantingPoint, b: PlantingPoint, c: PlantingPoint, d: PlantingPoint) {
  if (
    Math.max(a[0], b[0]) < Math.min(c[0], d[0]) ||
    Math.max(c[0], d[0]) < Math.min(a[0], b[0]) ||
    Math.max(a[1], b[1]) < Math.min(c[1], d[1]) ||
    Math.max(c[1], d[1]) < Math.min(a[1], b[1])
  )
    return false
  return cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0
}

/** No crossings, doubled-back edges or zero-length sides. Collinear forward vertices are fine. */
export function plantingSimple(outline: readonly PlantingPoint[]): boolean {
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i] as PlantingPoint
    const b = outline[(i + 1) % outline.length] as PlantingPoint
    if ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 < 1e-12) return false
    const before = outline[(i + outline.length - 1) % outline.length] as PlantingPoint
    if (
      Math.abs(cross(before, a, b)) < 1e-12 &&
      (before[0] - a[0]) * (b[0] - a[0]) + (before[1] - a[1]) * (b[1] - a[1]) > 0
    )
      return false
    for (let j = i + 2; j < outline.length; j++) {
      if (i === 0 && j === outline.length - 1) continue
      if (
        intersects(
          a,
          b,
          outline[j] as PlantingPoint,
          outline[(j + 1) % outline.length] as PlantingPoint,
        )
      )
        return false
    }
  }
  return outline.length >= 3
}

/** A bounded, friendly refusal shared by the schema and headless callers. */
export function plantingOutlineProblem(outline: readonly PlantingPoint[]): string | null {
  if (outline.length < PLANTING_LIMITS.minPoints || outline.length > PLANTING_LIMITS.maxPoints)
    return 'Use 3 to 64 outline points, without repeating the first point.'
  if (
    outline.some(
      (p) =>
        p.length !== 2 ||
        p.some((v) => !Number.isFinite(v) || Math.abs(v) > PLANTING_LIMITS.maxCoordinate),
    )
  )
    return 'Outline coordinates must be finite Site metres within ±10,000.'
  if (!plantingSimple(outline))
    return 'The planting outline must be a simple polygon with no crossings or repeated points.'
  const area = Math.abs(plantingArea(outline))
  if (area < PLANTING_LIMITS.minArea - 1e-9 || area > PLANTING_LIMITS.maxArea + 1e-9)
    return 'A planting bed must cover between 0.25 and 2,500 square metres.'
  const bounds = plantingBounds(outline)
  if (Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) > PLANTING_LIMITS.maxExtent)
    return 'Keep each planting bed within a 200 metre span.'
  return null
}

export function plantingAreaOutline(area: number, center: PlantingPoint): PlantingPoint[] {
  const count = 32
  const radius = Math.sqrt(area / ((count * Math.sin((2 * Math.PI) / count)) / 2))
  return Array.from(
    { length: count },
    (_, i): PlantingPoint => [
      center[0] + radius * Math.cos((i * 2 * Math.PI) / count),
      center[1] + radius * Math.sin((i * 2 * Math.PI) / count),
    ],
  )
}
