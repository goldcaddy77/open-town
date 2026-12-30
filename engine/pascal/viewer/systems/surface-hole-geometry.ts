// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { pointInPolygon as pointInPolygon2D, polygonsIntersect } from '../../core/lib/polygon-relations'
import { type Point2D, unionPolygons } from '../../core/lib/polygon-union'

export function mergeSurfaceHolePolygons(holes: Point2D[][]): Point2D[][] {
  return unionPolygons(holes)
}

/** A hole a triangulator can take as one: it neither touches nor crosses the outline. */
export function isStrictInteriorHole(contour: Point2D[], hole: Point2D[]) {
  return (
    hole.every((point) => pointInPolygon2D(point, contour, { includeBoundary: false })) &&
    !polygonsIntersect(contour, hole)
  )
}
