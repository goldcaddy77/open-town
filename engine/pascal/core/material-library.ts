// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { MATERIAL_CATALOG } from '../stand-ins'
import { type MaterialCategory, type MaterialSurface } from './material-kinds'
import { type MaterialPresetPayload } from './schema/material'

export type MaterialSource = 'pascal' | 'community' | 'mine' | 'workspace'

export type MaterialCatalogItem = {
  id: string
  label: string
  category: MaterialCategory
  /** Origin of the entry. Absent = 'pascal' (all static catalog entries). */
  source?: MaterialSource
  /**
   * Where this finish is appropriate. Absent = universal (e.g. flat colors).
   * The paint picker may filter by the slot being painted; v1 shows everything.
   */
  surfaces?: MaterialSurface[]
  description?: string
  previewThumbnailUrl?: string
  previewColor?: string
  preset: MaterialPresetPayload
}

const STATIC_CATALOG_IDS = new Set(MATERIAL_CATALOG.map((item) => item.id))

// Embedder-registered library materials (user/community/workspace). Core stays
// passive: hosts push entries in; nothing here fetches. Static catalog entries
// win on id collision so a registration can never shadow a built-in.
const dynamicLibraryMaterials = new Map<string, MaterialCatalogItem>()

export function getMaterialsForCategory(category: MaterialCategory): MaterialCatalogItem[] {
  const items = MATERIAL_CATALOG.filter((item) => item.category === category)
  for (const item of dynamicLibraryMaterials.values()) {
    if (item.category === category && !STATIC_CATALOG_IDS.has(item.id)) items.push(item)
  }
  return items
}

export function getCatalogMaterialById(id?: string): MaterialCatalogItem | undefined {
  if (!id) return undefined
  return MATERIAL_CATALOG.find((item) => item.id === id) ?? dynamicLibraryMaterials.get(id)
}

export const LIBRARY_MATERIAL_REF_PREFIX = 'library:'

export const SCENE_MATERIAL_REF_PREFIX = 'scene:'

export function getLibraryMaterialIdFromRef(materialRef?: string | null) {
  if (typeof materialRef !== 'string') return null
  if (!materialRef.startsWith(LIBRARY_MATERIAL_REF_PREFIX)) return null
  return materialRef.slice(LIBRARY_MATERIAL_REF_PREFIX.length)
}

export function getSceneMaterialIdFromRef(materialRef?: string | null): string | null {
  if (typeof materialRef !== 'string') return null
  if (!materialRef.startsWith(SCENE_MATERIAL_REF_PREFIX)) return null
  return materialRef.slice(SCENE_MATERIAL_REF_PREFIX.length)
}

export type ParsedMaterialRef = { kind: 'library'; id: string } | { kind: 'scene'; id: string }

export function parseMaterialRef(ref?: string | null): ParsedMaterialRef | null {
  const lib = getLibraryMaterialIdFromRef(ref)
  if (lib) return { kind: 'library', id: lib }
  const scene = getSceneMaterialIdFromRef(ref)
  if (scene) return { kind: 'scene', id: scene }
  return null
}

const MATERIAL_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

/**
 * A plain CSS hex colour (`#rgb` / `#rrggbb`) stored where a `MaterialRef`
 * goes, e.g. a slot value: it paints that flat colour, as
 * `material: { properties: { color } }` does. Lowercased, or null.
 */
export function parseMaterialColor(value?: string | null): string | null {
  return typeof value === 'string' && MATERIAL_COLOR.test(value) ? value.toLowerCase() : null
}

export function getMaterialPresetByRef(materialRef?: string | null): MaterialPresetPayload | null {
  const materialId = getLibraryMaterialIdFromRef(materialRef)
  if (!materialId) return null
  return getCatalogMaterialById(materialId)?.preset ?? null
}
