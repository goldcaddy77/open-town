// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

export type RoofOverlapEntry = {
  roofId: string
  segmentId: string
  supportRoofId?: string
  supportRoofSegmentId?: string
  roofType?: string
  width: number
  depth: number
}

export function compareRoofOverlapIdentity(a: RoofOverlapEntry, b: RoofOverlapEntry): number {
  const roofOrder = a.roofId.localeCompare(b.roofId)
  return roofOrder !== 0 ? roofOrder : a.segmentId.localeCompare(b.segmentId)
}

export function roofOverlapEntryOwns(
  candidate: RoofOverlapEntry,
  current: RoofOverlapEntry,
  epsilon = 1e-6,
): boolean {
  const candidateIsMountedOnCurrent =
    candidate.supportRoofId === current.roofId ||
    candidate.supportRoofSegmentId === current.segmentId
  if (candidateIsMountedOnCurrent) return false

  const currentIsMountedOnCandidate =
    current.supportRoofId === candidate.roofId ||
    current.supportRoofSegmentId === candidate.segmentId
  if (currentIsMountedOnCandidate) return true
  const candidateArea = candidate.width * candidate.depth
  const currentArea = current.width * current.depth
  return (
    candidateArea > currentArea + epsilon ||
    (Math.abs(candidateArea - currentArea) <= epsilon &&
      compareRoofOverlapIdentity(candidate, current) < 0)
  )
}
