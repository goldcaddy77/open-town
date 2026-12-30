// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { getLibraryMaterialIdFromRef, getMaterialsForCategory, type MaterialCatalogItem } from '../../material-library'
import { AssemblyLayer } from '../../schema/assembly'
import { WallNode, type WallFace } from '../../schema/nodes/wall'

export type WallAssemblySideSource = Pick<WallNode, 'frontSide' | 'backSide'>

/**
 * Which geometric side of the wall faces outdoors. See the module header for
 * the rule; `null` means "undetermined", not "interior".
 */
export function resolveWallExteriorSide(wall: WallAssemblySideSource): 1 | -1 | null {
  const front = wall.frontSide ?? 'unknown'
  const back = wall.backSide ?? 'unknown'
  if (front === 'exterior' && back !== 'exterior') return 1
  if (back === 'exterior' && front !== 'exterior') return -1
  return null
}

/** The wall's F2 layers ordered from the exterior face, with the side that faces out. */
function layersOutsideIn(wall: Pick<WallNode, 'assembly' | 'frontSide' | 'backSide'>) {
  const exteriorSide = resolveWallExteriorSide(wall)
  const exteriorSideResolved: 1 | -1 = exteriorSide ?? -1
  const listed = wall.assembly?.layers ?? []
  // A front-listed stack reads outside-in when the exterior is the front face.
  const layers =
    wall.assembly?.face === 'exterior' || exteriorSideResolved === 1
      ? listed
      : [...listed].reverse()
  return { layers, exteriorSide, exteriorSideResolved }
}

/**
 * The catalog material the 3D exterior face is skinned with for each
 * assembly cladding, when the wall has no painted exterior slot of its own.
 * This is what makes a wall that SAYS "lap siding" in its assembly LOOK like
 * lap siding in the viewer, the elevation and the section alike. Stone has
 * no catalog finish yet and 'none' is bare — both return null (drawn with the
 * plain wall default). Only `library:` refs, never an invented colour.
 */
export const WALL_FINISH_LIBRARY_REF: Record<string, string | null> = {
  siding: 'library:siding-lap-white',
  'fiber-cement': 'library:siding-lap-greige',
  stucco: 'library:concrete-stucco',
  brick: 'library:flooring-agedbrick',
  stone: null,
  none: null,
}

/**
 * `library:` ref for the wall's assembly cladding, or null when it has none: the product picked
 * for its cladding layer while drafting (`wallAssemblyFinishSlots`), else the kind's own
 * (`WALL_FINISH_LIBRARY_REF`). A picked product that no longer dresses the cladding (the layer
 * changed from siding to stucco since) gives way to the kind's own.
 */
export function wallAssemblyFinishRef(
  wall: Pick<WallNode, 'assembly' | 'frontSide' | 'backSide' | 'slots'>,
): string | null {
  const layer = layersOutsideIn(wall).layers.find((layer) => layer.role === 'finish')
  const finish = layer?.material
  if (!(layer && finish)) return null
  const picked = wall.slots?.[assemblyLayerSlotKey(layer)]
  if (isWallCladdingProduct(finish, picked)) return picked!
  return WALL_FINISH_LIBRARY_REF[finish] ?? null
}

/**
 * The finish the wall's assembly gives one geometric face (`a` is the +normal face) where the
 * face has no paint of its own: on the exterior face its cladding (`wallAssemblyFinishRef`), on a
 * lined face the paint picked for that lining while drafting. Null where the assembly says
 * nothing, and the face shows the wall's slot default.
 */
export function wallAssemblyFaceFinish(
  wall: Pick<WallNode, 'assembly' | 'frontSide' | 'backSide' | 'slots'>,
  face: WallFace,
): string | null {
  const { layers, exteriorSideResolved } = layersOutsideIn(wall)
  const exterior = face === (exteriorSideResolved === 1 ? 'a' : 'b')
  if (exterior) {
    const cladding = wallAssemblyFinishRef(wall)
    if (cladding) return cladding
  }
  const drawn = layers.filter((layer) => layer.thickness > 0)
  const outer = exterior ? drawn[0] : drawn[drawn.length - 1]
  if (outer?.role !== 'lining') return null
  return wall.slots?.[assemblyLayerSlotKey(outer)] ?? null
}

// ============================================================================
// FINISHES PICKED WHILE DRAFTING
// ============================================================================

/** The `slots` key a layer's look is kept under: its own `slot`, else `layer:<id>` (`AssemblyLayer.slot`). */
export function assemblyLayerSlotKey(layer: Pick<AssemblyLayer, 'id' | 'slot'>): string {
  return layer.slot ?? `layer:${layer.id}`
}

/** An outdoor wall finish: a brick or stone made for a wall outside, not a floor tile. */
const outdoorWall = (item: MaterialCatalogItem) =>
  !!item.surfaces?.includes('wall') && item.surfaces.includes('outdoor')

/** Which catalog finishes dress each cladding kind. */
const CLADDING_PRODUCTS: Record<string, () => MaterialCatalogItem[]> = {
  siding: () => getMaterialsForCategory('siding'),
  'fiber-cement': () => getMaterialsForCategory('siding'),
  // The textured coat, then the flat colours of an integrally coloured or painted finish coat.
  stucco: () => [
    ...getMaterialsForCategory('concrete').filter((item) => item.id.includes('stucco')),
    ...getMaterialsForCategory('colors'),
  ],
  brick: () => getMaterialsForCategory('brick').filter(outdoorWall),
  stone: () => getMaterialsForCategory('stone').filter(outdoorWall),
}

/**
 * The catalog products a cladding kind (`siding`, `stucco`, `brick`, …) can be finished with,
 * the kind's own (`WALL_FINISH_LIBRARY_REF`) among them: what the drafting finish picker offers
 * for a wall type with that cladding. Empty for a kind with none (`none`, an unknown kind).
 */
export function wallCladdingProducts(kind: string | undefined): MaterialCatalogItem[] {
  return (kind && CLADDING_PRODUCTS[kind]?.()) || []
}

/** Whether `ref` is a `library:` product `wallCladdingProducts(kind)` lists. */
export function isWallCladdingProduct(kind: string | undefined, ref: string | undefined): boolean {
  const id = getLibraryMaterialIdFromRef(ref)
  return !!id && wallCladdingProducts(kind).some((item) => item.id === id)
}
