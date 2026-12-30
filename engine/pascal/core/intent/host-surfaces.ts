// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

/** What a surface can take: a closed list, which a host answers for and a kind asks for. */
export type SurfaceTakes = 'load' | 'fixing' | 'passage' | 'light' | 'runoff' | 'exhaust'

/** `slope` is a roof plane whatever its pitch: a flat roof's top is one. */
export type SurfaceFacing = 'up' | 'side' | 'down' | 'slope'

/** What a host says of one of its surfaces. */
export type SurfaceOffer = {
  dim: 'surface' | 'curve'
  facing?: SurfaceFacing
  takes: readonly SurfaceTakes[]
  /** What lands becomes a child of the host; false: it keeps its owner (a floor). */
  carries: boolean
}
