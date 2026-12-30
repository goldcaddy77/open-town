// What the page says about where the viewer stands and what is on screen: one plain JSON report, plus
// the answer for one screen point and for a tap. Every number is in the unit its field name ends with.
import { z } from "zod";

export const VIEW_REPORT_SCHEMA = 1;

/** A point on the ground (or on a surface), as latitude and longitude with its distance from the eye. */
export const ViewGroundPoint = z.object({
  lat: z.number(),
  lon: z.number(),
  distance_m: z.number(),
});
export type ViewGroundPoint = z.infer<typeof ViewGroundPoint>;

/** A part of a thing: a window, a shutter. */
export const ViewPart = z.object({
  id: z.string(),
  title: z.string(),
  /** One plain sentence on how the part is known. */
  how: z.string(),
  estimated: z.boolean(),
});
export type ViewPart = z.infer<typeof ViewPart>;

/** One main fact of a thing: its value, how it is known and the source that says so. */
export const ViewFact = z.object({
  key: z.string(),
  label: z.string(),
  value: z.unknown(),
  unit: z.string().nullable(),
  /** The method: surveyed, measured, recorded, estimated and so on. */
  how: z.string(),
  /** The title of the source, or null when none is named. */
  source: z.string().nullable(),
});
export type ViewFact = z.infer<typeof ViewFact>;

export const ViewBox = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
export type ViewBox = z.infer<typeof ViewBox>;

export const ViewThing = z.object({
  id: z.string(),
  layer: z.string(),
  kind: z.string(),
  title: z.string(),
  lat: z.number(),
  lon: z.number(),
  distance_m: z.number(),
  bearing_deg: z.number(),
  height_m: z.number(),
  /** The thing's box on the screen, in CSS pixels from the top left, clipped to the screen. */
  box: ViewBox,
  /** The part under the middle of the box, or null when the middle shows something else. */
  centre_part: ViewPart.nullable(),
  partly_hidden: z.boolean(),
  facts: z.array(ViewFact),
});
export type ViewThing = z.infer<typeof ViewThing>;

export const ViewHit = z.object({
  lat: z.number(),
  lon: z.number(),
  east_m: z.number(),
  north_m: z.number(),
  /** Metres above the ground under the point. */
  height_m: z.number(),
  /** Metres above sea level. */
  elevation_m: z.number(),
  distance_m: z.number(),
});
export type ViewHit = z.infer<typeof ViewHit>;

/** What is at one screen point. */
export const ViewPick = z.object({
  screen: z.object({ x: z.number(), y: z.number() }),
  /** The exact point hit, or null when the point shows only sky. */
  hit: ViewHit.nullable(),
  /** The thing hit, or null on bare ground and sky. */
  thing: ViewThing.nullable(),
  part: ViewPart.nullable(),
  /** What the ground there is (lawn, road, sidewalk); null for a thing with no surface, or when nothing was hit. */
  ground: z.string().nullable(),
});
export type ViewPick = z.infer<typeof ViewPick>;

export const ViewTap = z.object({
  /** When the tap ended, ISO 8601 UTC. */
  time: z.string(),
  pick: ViewPick,
});
export type ViewTap = z.infer<typeof ViewTap>;

const Corner = ViewGroundPoint.nullable();

export const ViewReport = z.object({
  schema: z.literal(VIEW_REPORT_SCHEMA),
  place: z.object({
    town: z.string(),
    area: z.string(),
    lat: z.number(),
    lon: z.number(),
    east_m: z.number(),
    north_m: z.number(),
    eye_above_ground_m: z.number(),
    eye_above_sea_m: z.number(),
    /** Clockwise from north, 0 up to 360. */
    heading_deg: z.number(),
    /** Up is positive. */
    pitch_deg: z.number(),
    /** Clockwise is positive. */
    roll_deg: z.number(),
  }),
  lens: z.object({
    /** Vertical field of view. */
    fov_deg: z.number(),
    zoom: z.number(),
    mode: z.enum(["street", "map"]),
    /** The ground point in the middle of the screen, or null when the middle shows sky. */
    centre: ViewGroundPoint.nullable(),
  }),
  screen: z.object({
    width_px: z.number(),
    height_px: z.number(),
    pixel_ratio: z.number(),
    orientation: z.enum(["landscape", "portrait"]),
    corners: z.object({
      top_left: Corner,
      top_right: Corner,
      bottom_right: Corner,
      bottom_left: Corner,
    }),
  }),
  loaded: z.object({
    release_commit: z.string(),
    release_seq: z.number(),
    pack_fingerprint: z.string(),
    sun: z.object({ azimuth_deg: z.number(), elevation_deg: z.number() }),
    light: z.enum(["light", "dark"]),
    /** The year a year slider shows, or null when none is set. */
    year: z.number().nullable(),
  }),
  /** Up to 40 things in view, nearest and most central first. */
  things: z.array(ViewThing).max(40),
  /** Opens the page at exactly this view. */
  link: z.string(),
});
export type ViewReport = z.infer<typeof ViewReport>;
