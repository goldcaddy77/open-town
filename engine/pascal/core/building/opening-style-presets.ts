// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { DoorSegment } from '../schema/nodes/door'
import { DEFAULT_DOOR_CONTENT_PADDING, defaultDoorSegments } from '../schema/nodes/opening-types'

// ── Doors ────────────────────────────────────────────────────────────────────

export const DOOR_STYLES = [
  'panel',
  'glass',
  'modern',
  'paneled-glass',
  'french',
  'shaker',
  'six-panel',
  'craftsman',
  'half-louvered',
  'barn',
  'all-glass',
] as const

export type DoorStyle = (typeof DOOR_STYLES)[number]

/** Every field a door style owns. */
export type DoorStyleLook = { segments: DoorSegment[]; contentPadding: [number, number] }

const PANEL_DIVIDER = 0.03

const PANEL_DEPTH = 0.01

const PANEL_INSET = 0.04

function panelSegment(
  type: 'panel' | 'glass' | 'empty',
  heightRatio: number,
  columnRatios: number[] = [1],
  overrides: Partial<DoorSegment> = {},
): DoorSegment {
  return {
    type,
    heightRatio,
    columnRatios,
    dividerThickness: PANEL_DIVIDER,
    panelDepth: PANEL_DEPTH,
    panelInset: PANEL_INSET,
    ...overrides,
  }
}

const look = (
  segments: DoorSegment[],
  contentPadding: [number, number] = DEFAULT_DOOR_CONTENT_PADDING,
): DoorStyleLook => ({ segments, contentPadding: [...contentPadding] })

/**
 * A door style's whole look: applied, it replaces the last style's (a panel door after a modern one
 * gets its margin back), and the panel reads a style back by these fields alone.
 */
export function doorStyleLook(style: DoorStyle): DoorStyleLook {
  switch (style) {
    case 'panel':
      return look(defaultDoorSegments())
    case 'glass':
      return look([panelSegment('glass', 1)], [0.07, 0.07])
    case 'modern':
      // A flush slab: one panel over the whole leaf. An 'empty' segment is no leaf at all (a front
      // door once rendered as an open frame).
      return look([panelSegment('panel', 1, [1], { panelDepth: 0, panelInset: 0 })], [0, 0])
    case 'paneled-glass':
      return look([panelSegment('glass', 0.55), panelSegment('panel', 0.45)])
    case 'french':
      return look([panelSegment('glass', 1, [0.5, 0.5])], [0.075, 0.09])
    case 'shaker':
      return look([panelSegment('panel', 1, [1], { panelDepth: -0.005, panelInset: 0.06 })])
    case 'six-panel':
      return look([0.34, 0.33, 0.33].map((ratio) => panelSegment('panel', ratio, [0.5, 0.5])))
    case 'craftsman':
      return look([0.25, 0.25, 0.25, 0.25].map((ratio) => panelSegment('panel', ratio)))
    case 'half-louvered':
      // Slats as narrow raised bars on the top half: an 'empty' row would be a hole in the leaf.
      // The ten raised bars need narrow fields to read as slats against the gaps.
      return look([
        ...Array.from({ length: 10 }, () =>
          panelSegment('panel', 0.5 / 10, [1], { panelDepth: 0.022, panelInset: 0.014 }),
        ),
        panelSegment('panel', 0.5),
      ])
    case 'barn':
      return look([panelSegment('panel', 1, [1], { panelDepth: -0.02, panelInset: 0.08 })])
    case 'all-glass':
      return look([panelSegment('glass', 1, [1], { panelInset: 0.02 })], [0.02, 0.03])
  }
}

const same = (a: unknown, b: unknown): boolean => {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((value, i) => same(value, b[i]))
  if (a && b && typeof a === 'object' && typeof b === 'object')
    return Object.keys({ ...a, ...b }).every((key) =>
      same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  return a === b
}

/** The styles a door's leaf is, in list order: none for a leaf made by hand (the panel's Custom). */
export function doorStylesOf(door: DoorStyleLook): DoorStyle[] {
  const { segments, contentPadding } = door
  return DOOR_STYLES.filter((style) => {
    const current = doorStyleLook(style)
    const legacy = { ...current, contentPadding: style === 'modern' ? [0, 0] : [0.04, 0.04] }
    return same(current, { segments, contentPadding }) || same(legacy, { segments, contentPadding })
  })
}

/** Only the untouched legacy Panel leaf is healed at render time; custom leaves keep their look. */
export function isLegacyDefaultDoorLook(door: DoorStyleLook): boolean {
  const legacy = defaultDoorSegments()
  return (
    door.contentPadding[0] === 0.04 &&
    door.contentPadding[1] === 0.04 &&
    door.segments.length === legacy.length &&
    door.segments.every((segment, i) => {
      const expected = legacy[i]!
      return Object.keys(expected).every((key) => {
        const field = key as keyof DoorSegment
        const value = segment[field]
        const target = expected[field]
        return Array.isArray(value) && Array.isArray(target)
          ? value.length === target.length && value.every((v, j) => v === target[j])
          : value === target
      })
    })
  )
}
