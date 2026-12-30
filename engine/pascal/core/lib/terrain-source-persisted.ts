// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { SiteNode } from '../schema/nodes/site'
import { TerrainData } from '../schema/terrain'
import { decodeTerrainField, encodeTerrainField } from './terrain-codec'
import { type TerrainField } from './terrain-field'

const fieldCache = new WeakMap<TerrainData, TerrainField>()

/**
 * Sites whose `terrain` failed to decode. Prevents re-attempting a doomed decode
 * on every frame — the corrupt-scene path must be cheap, not just survivable.
 */
const failedDecodes = new WeakSet<TerrainData>()

export function persistedTerrainFieldOf(
  site: Pick<SiteNode, 'terrain'> | null | undefined,
): TerrainField | null {
  const data = site?.terrain
  if (!data) return null
  const cached = fieldCache.get(data)
  if (cached) return cached
  if (failedDecodes.has(data)) return null

  const field = decodeTerrainField(data)
  if (!field) {
    failedDecodes.add(data)
    return null
  }
  fieldCache.set(data, field)
  return field
}

/**
 * Encode a field for persistence and prime the read cache with it.
 *
 * Call this instead of `encodeTerrainField` whenever the result is going into the
 * scene. The returned data is what to write to `site.terrain`; the cache priming
 * means the very next `terrainFieldOf` on the updated node returns this exact
 * field object without decoding.
 */
export function commitTerrainField(field: TerrainField): TerrainData {
  const data = encodeTerrainField(field)
  fieldCache.set(data, field)
  return data
}
