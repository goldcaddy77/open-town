// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { isNativeSlab } from '../schema/element-base-kinds'
import { DEFAULT_SLAB_ELEVATION, SlabNode } from '../schema/nodes/slab'
import { AnyNode } from '../schema/types'
import { liftedManualSlab } from './floor-construction-lift'
import { isFloorPlate } from './plate-surface'
import { containsPoint, type Ring } from './polygon-boolean'
import { roomFloorPlate } from './room-floor-plate'

type SceneNodes = Readonly<Record<string, AnyNode>>

const own = (nodes: SceneNodes, id: string | null | undefined): AnyNode | undefined =>
  id && Object.hasOwn(nodes, id) ? nodes[id] : undefined

/**
 * What a floor script is built for, in metres: a room's walking floor (its outline inside the wall
 * faces, on its floor plate) or a standalone slab's top, as `polygon` with its `holes`, in the
 * level's plan x/z. The build's y = 0 is the floor's surface: the module lays its boards from there
 * up, Pascal stands the build on the plate's or the slab's top (`floorScriptSurface`,
 * `slabScriptSurface`) and cuts it to the polygon less its holes. A floor raised or lowered moves
 * the build without running the module again.
 */
export type FloorScriptInputs = {
  polygon: [number, number][]
  holes: [number, number][][]
}

const round = (value: number) => Math.round(value * 1e4) / 1e4

const roundRing = (ring: Ring): [number, number][] => ring.map(([x, z]) => [round(x), round(z)])

/** Over the floor plate's top, so the plate's own finish never shows through the boards. */
export const FLOOR_SCRIPT_LIFT = 0.001

const plateTop = (plate: SlabNode) => round(plate.elevation ?? DEFAULT_SLAB_ELEVATION)

/**
 * Where a plan point standing on `slabId` finds a floor finish a script built (a room's on its
 * plate, or the slab's own surface script): the top of that build, in level coordinates, so a rug
 * or a sofa stands on the boards rather than in them. Null where no script builds on that slab
 * there. Only rooms on this plate can supply a finish.
 */
export function floorFinishTopAt(
  nodes: SceneNodes,
  levelId: string,
  slabId: string,
  x: number,
  z: number,
): number | null {
  const slab = own(nodes, slabId)
  if (!isNativeSlab(slab)) return null
  if (slab.surfaceScript) {
    const top = slabScriptSurface(nodes, slab.id)
    const rawHeight = slab.surfaceScript.manifest?.bounds?.max?.[1]
    if (
      top === null ||
      typeof rawHeight !== 'number' ||
      !Number.isFinite(rawHeight) ||
      !containsPoint([{ outer: slab.polygon, holes: slab.holes ?? [] }], [x, z])
    )
      return null
    return top + FLOOR_SCRIPT_LIFT + Math.max(0, rawHeight)
  }
  // roomFloorPlate only elects slabs listing the room. Most placement probes can stop
  // here, before reading the level's children. Keep level order for overlapping scripts.
  const room = (id: string) => {
    const node = own(nodes, id)
    return node?.type === 'zone' ? node : undefined
  }
  if (!slab.zoneIds?.some((id) => room(id)?.floor?.script)) return null
  const level = own(nodes, levelId)
  if (level?.type !== 'level') return null
  let slabs: SlabNode[] | undefined
  for (const id of level.children) {
    const zone = room(id)
    if (!zone?.floor?.script) continue
    const rawHeight = zone.floor.script.manifest?.bounds?.max?.[1]
    if (typeof rawHeight !== 'number' || !Number.isFinite(rawHeight)) continue
    if (!containsPoint([{ outer: zone.polygon, holes: zone.holes ?? [] }], [x, z])) continue
    slabs ??= level.children.flatMap((child) => {
      const node = own(nodes, child)
      return isNativeSlab(node) ? [node] : []
    })
    const plate = roomFloorPlate(slabs, zone.id)
    if (plate?.id !== slabId) continue
    const height = Math.max(0, rawHeight)
    return plateTop(liftedManualSlab(nodes, plate)) + FLOOR_SCRIPT_LIFT + height
  }
  return null
}

/**
 * A floor plate Pascal builds from rooms has no surface script of its own: each room's floor script
 * builds there. Any other slab (a terrace, a platform, a plinth) is built for its own outline.
 */
export function slabSurfaceScriptInputs(
  nodes: SceneNodes,
  slabId: string,
): FloorScriptInputs | null {
  const slab = own(nodes, slabId)
  if (!isNativeSlab(slab) || isFloorPlate(slab) || slab.polygon.length < 3) return null
  return {
    polygon: roundRing(slab.polygon),
    holes: (slab.holes ?? []).filter((hole) => hole.length >= 3).map(roundRing),
  }
}

/**
 * The height, in level coordinates, of the top a slab's surface script stands on (the slab's top,
 * lifted with the footprint it stands in as its geometry is), where the build's y = 0 is drawn;
 * null when the slab has no surface a script builds on.
 */
export function slabScriptSurface(nodes: SceneNodes, slabId: string): number | null {
  const slab = own(nodes, slabId)
  if (!isNativeSlab(slab) || !slabSurfaceScriptInputs(nodes, slabId)) return null
  return liftedManualSlab(nodes, slab).elevation ?? DEFAULT_SLAB_ELEVATION
}
