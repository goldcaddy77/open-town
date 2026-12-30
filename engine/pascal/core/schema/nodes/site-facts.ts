// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { z } from 'zod'

/**
 * Mailing / civic address the lot was resolved from. Every field is optional —
 * a hand-drawn site has no address and must still parse.
 */
export const SiteAddress = z.object({
  street: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  zip: z.string().optional(),
})

export type SiteAddress = z.infer<typeof SiteAddress>

/**
 * Provenance of the lot ring. Written by the site panel's "Find parcel" action
 * from the host's parcel service. `originLngLat` is the geocoded point the polygon
 * origin sits on (polygon points are metres, x east, z south).
 */
export const SiteParcel = z.object({
  apn: z.string().optional(),
  source: z.string().optional(),
  county: z.string().optional(),
  state: z.string().optional(),
  lotArea: z.number().optional(),
  originLngLat: z.tuple([z.number(), z.number()]).optional(),
  resolvedAt: z.string().optional(),
  /** GIS layer / registry the polygon came from, e.g. `arcgis-fl`. */
  layer: z.string().optional(),
  notes: z.array(z.string()).optional(),
})

export type SiteParcel = z.infer<typeof SiteParcel>

/** Required yards, METRES. `left` / `right` override `side` per-edge when set. */
export const SiteSetbacks = z.object({
  front: z.number(),
  side: z.number(),
  rear: z.number(),
  left: z.number().optional(),
  right: z.number().optional(),
  /** A corner lot's second street side, metres; absent = the front setback. */
  streetSide: z.number().optional(),
})

export type SiteSetbacks = z.infer<typeof SiteSetbacks>
