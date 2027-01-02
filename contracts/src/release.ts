// What a browser loads: one release manifest per town release, and per chunk one GeoJSON
// FeatureCollection per layer. Geometry is WGS84; the client projects it into the town frame.
import { z } from "zod";
import { GroundSummary } from "./ground";
import { CameraSpec, InspectSpec, RenderSpec } from "./pack";
import { BuildingYears } from "./standing";
import { CONFIDENCE, GEOMETRY_TYPES, METHODS } from "./vocab";

export const RELEASE_SCHEMA = 1;

export const Frame = z.object({
  origin: z.object({ lon: z.number(), lat: z.number(), h_m: z.number() }),
  working_srid: z.number().int(),
  vertical_datum: z.string(),
});
export type Frame = z.infer<typeof Frame>;

export const BlobRef = z.object({ url: z.string(), sha256: z.string().length(64), bytes: z.number().int() });
export type BlobRef = z.infer<typeof BlobRef>;

export const ReleaseLayer = z.object({
  key: z.string(),
  title: z.string(),
  entity_kind: z.string(),
  geometry: z.enum(GEOMETRY_TYPES),
  render: RenderSpec.nullable(),
  inspect: InspectSpec.nullable(),
});
export type ReleaseLayer = z.infer<typeof ReleaseLayer>;

export const ReleaseAttribute = z.object({
  label: z.string(),
  type: z.string(),
  unit: z.string().nullable(),
});

export const ChunkIndex = z.object({
  id: z.string(),
  /** [west, south, east, north] in WGS84. */
  bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  layers: z.record(z.string(), BlobRef.extend({ count: z.number().int() })),
  /** The chunk's ground heights (a `ChunkGround` file), when the release has ground. */
  ground: BlobRef.optional(),
});
export type ChunkIndex = z.infer<typeof ChunkIndex>;

export const ReleaseArea = z.object({
  slug: z.string(),
  title: z.string(),
  bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  /** The area polygon in WGS84 rings; entities outside it are not in this release's chunks. */
  outline: z.array(z.array(z.tuple([z.number(), z.number()]))),
  start_camera: CameraSpec,
  chunks: z.array(z.string()),
  /**
   * The chunk index of a wide area's own chunks (a `ChunkIndex[]` file), kept out of the release's `chunks` so that
   * a small area's first download does not grow when a wider area is published.
   */
  index: BlobRef.optional(),
  /** The town past this area's edge, one small file the page loads after the street is drawn. */
  backdrop: BlobRef.optional(),
  default: z.boolean(),
  listed: z.boolean(),
});
export type ReleaseArea = z.infer<typeof ReleaseArea>;

/** An area of more chunks than this is wide: its chunk index is its own file, and with a tile pyramid it streams. */
export const WIDE_AREA_CHUNKS = 64;

/** Whether a chunk id lies in the box round the given ids (`i_j`, or `i_j@area`); null when an id is not of that form. */
export function chunkBox(ids: readonly string[]): ((id: string) => boolean) | null {
  const at = (id: string) =>
    /^(-?\d+)_(-?\d+)(?:@.+)?$/.exec(id)?.slice(1).map(Number) as [number, number] | undefined;
  const cells = ids.map(at);
  if (!cells.length || cells.some((c) => !c)) return null;
  const [is, js] = [cells.map((c) => c![0]), cells.map((c) => c![1])];
  const [i0, i1, j0, j1] = [Math.min(...is), Math.max(...is), Math.min(...js), Math.max(...js)];
  return (id) => {
    const c = at(id);
    return !!c && c[0] >= i0 && c[0] <= i1 && c[1] >= j0 && c[1] <= j1;
  };
}

export const Attribution = z.object({
  /** The source key provenance tuples refer to. */
  key: z.string(),
  title: z.string(),
  publisher: z.string(),
  license: z.string(),
  license_url: z.string().nullable(),
  redistribution: z.string(),
  attribution: z.string(),
  url: z.string().nullable(),
});

/**
 * What a release says about its described houses. `share` is described buildings over the buildings the
 * release draws (0 to 1, three places); `parts` counts every part by where its claim lives; `issues` counts
 * the composer's issues by code; `dropped` is the parts it refused (a party wall or an invalid part).
 */
export const HouseQuality = z.object({
  buildings: z.number().int().min(0),
  described: z.number().int().min(0),
  share: z.number().min(0).max(1),
  homes: z.number().int().min(0),
  parts: z.object({ own: z.number().int().min(0), plan: z.number().int().min(0) }),
  issues: z.record(z.string(), z.number().int().min(0)),
  dropped: z.number().int().min(0),
});
export type HouseQuality = z.infer<typeof HouseQuality>;

/**
 * Front walks the release carries, and how many of them end with no published street within reach of the sidewalk;
 * and the trees, poles and hydrants the pavement is drawn under: those standing on it in the release, those moved
 * off it, and those left out (listed by key) because they stood too far in to move; `on_sidewalk` counts those
 * standing on a sidewalk, and `unwired` the houses (listed by key) that got no service drop because nothing
 * drawn of them lay within reach of its end; `too_far` counts the houses (listed by key) whose nearest pole that
 * carries wires was past the farthest a drop may run.
 */
export const StreetQuality = z.object({
  walks: z.number().int().min(0),
  without_street: z.number().int().min(0),
  on_pavement: z.number().int().min(0).default(0),
  on_sidewalk: z.number().int().min(0).default(0),
  moved: z.number().int().min(0).default(0),
  left_out: z.number().int().min(0).default(0),
  left_out_keys: z.array(z.string()).default([]),
  unwired: z.number().int().min(0).default(0),
  unwired_keys: z.array(z.string()).default([]),
  too_far: z.number().int().min(0).default(0),
  too_far_keys: z.array(z.string()).default([]),
});
export type StreetQuality = z.infer<typeof StreetQuality>;

/**
 * The town LOD pyramid a release carries: a tile index (`tileset`, a standard 3D Tiles file) and, per 800 m
 * superchunk, an overview (LOD 2), a neighbourhood (LOD 1) per 400 m square and one street-detail file per 200 m chunk (LOD 0),
 * all in the locked binary format. Every file is named by its content hash, so an unchanged superchunk is
 * the same file in the next release.
 */
export const PyramidSuperchunk = z.object({
  id: z.number().int(),
  /** [west, south, east, north] in local metres. */
  bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  z: z.tuple([z.number(), z.number()]),
  lod2: BlobRef.nullable(),
  /** The neighbourhood files, one per 400 m square that has buildings, named by the square's south-west chunk id. */
  lod1: z.array(z.object({ id: z.number().int(), lod1: BlobRef })).default([]),
  /** The superchunk's ground on a coarse grid (a `ChunkGround` file): the page draws the whole town's land from these before any chunk of it loads. */
  land: BlobRef.nullable().default(null),
  /** Provenance of everything in the superchunk, fetched only when something is tapped. */
  inspect: BlobRef.nullable(),
  /** Clock 2 sidecar: demolished and replaced incarnations, and who replaced whom. */
  past: BlobRef.nullable(),
  chunks: z.array(z.object({ id: z.number().int(), slot: z.number().int(), lod0: BlobRef })),
});
export type PyramidSuperchunk = z.infer<typeof PyramidSuperchunk>;

export const PyramidManifest = z.object({
  schema: z.literal("pyramid.v1"),
  format_version: z.number().int(),
  min_engine_version: z.number().int(),
  origin_enu_f64: z.tuple([z.number(), z.number(), z.number()]),
  high_water_seq: z.number().int(),
  chunk_m: z.number(),
  superchunk_m: z.number(),
  world_events: z.array(
    z.object({
      seq: z.number().int(),
      kind: z.string(),
      title: z.string(),
      occurred_at: z.string(),
      era_level: z.number().int(),
      era_extras: z.unknown().nullable(),
      /**
       * What the step says in plain words ("Added 14,469 trees"); absent when nothing in it can be seen, so the page
       * leaves it out. A release from before this field has none, and the page then has no words for its steps.
       */
      caption: z.string().optional(),
    }),
  ),
  /** How many buildings start to stand in each year: what "Through the years" counts. Absent in an older release. */
  building_years: BuildingYears.optional(),
  tileset: BlobRef,
  /** The files the first street view fetches: the tile index, the start superchunk's coarser files, and the chunks near the camera. */
  first_view: z.object({ radius_m: z.number(), files: z.number().int(), urls: z.array(z.string()) }),
  superchunks: z.array(PyramidSuperchunk),
  /**
   * Where each published building stands, for a link that names only its id: files of `{ id: [east, north] }` in whole
   * local metres, split by the first `chars` characters of the id so none is over 100 KB. Read only for an id the page
   * has not loaded. A building the release leaves out is in none of them.
   */
  spots: z.object({ chars: z.number().int().min(0), shards: z.record(z.string(), BlobRef) }).optional(),
});
export type PyramidManifest = z.infer<typeof PyramidManifest>;

export const ReleaseManifest = z.object({
  schema: z.literal(RELEASE_SCHEMA),
  town: z.object({ id: z.string(), slug: z.string(), name: z.string() }),
  release: z.object({ id: z.string(), seq: z.number().int(), created_at: z.string() }),
  frame: Frame,
  chunk_size_m: z.number(),
  layers: z.array(ReleaseLayer),
  attributes: z.record(z.string(), ReleaseAttribute),
  areas: z.array(ReleaseArea),
  chunks: z.array(ChunkIndex),
  features: z.array(z.object({ id: z.string(), settings: z.record(z.string(), z.unknown()) })),
  settings: z.record(z.string(), z.unknown()),
  attribution: z.array(Attribution),
  packs: z.array(z.object({ name: z.string(), version: z.string(), precedence: z.number() })),
  /** The ground: absent when the town has no heights, so it draws flat. */
  ground: GroundSummary.optional(),
  /** The town LOD pyramid manifest (a `PyramidManifest` file), when the release carries one. */
  pyramid: BlobRef.optional(),
  /** The quality report: how much of what the release draws is described house by house. */
  quality: z
    .object({
      house: HouseQuality,
      street: StreetQuality.optional(),
      /** What a pack's claims about single things could not do, each naming its key; absent when all were drawn. */
      things: z.object({ problems: z.array(z.string()) }).optional(),
    })
    .optional(),
});
export type ReleaseManifest = z.infer<typeof ReleaseManifest>;

/**
 * The version of the page's own code. It goes up when the page can no longer read data an older page could, and
 * the site writes it into `version.json` so a publisher can see which page is live.
 */
export const PAGE_VERSION = 1;

/** The oldest page version that reads the files a publisher writes today. `live.json` carries it as `min_page`. */
export const MIN_PAGE_FOR_DATA = 1;

/** `version.json`: which build of the page is live. `page` is absent in a page built before the page had a version. */
export const SiteVersion = z.object({ sha: z.string(), page: z.number().int().optional() });
export type SiteVersion = z.infer<typeof SiteVersion>;

/** `live.json`: the one mutable file per town, pointing at its live release manifest. */
export const LivePointer = z.union([
  z.object({
    town: z.string(),
    seq: z.number().int(),
    manifest: BlobRef,
    /** The highest world event number this release published. */
    high_water_seq: z.number().int().optional(),
    /** The oldest page version that can read this release; a page older than this asks for a reload instead of drawing it. */
    min_page: z.number().int().optional(),
  }),
  /** The town has no published area any more: nothing is served for it. */
  z.object({ town: z.string(), withdrawn: z.literal(true), min_page: z.number().int().optional() }),
]);
export type LivePointer = z.infer<typeof LivePointer>;

/** Provenance of one published value: method, confidence, source key (or null for estimates), and for a seen value its date. */
export const Provenance = z
  .tuple([z.enum(METHODS), z.enum(CONFIDENCE), z.string().nullable()])
  /** For a value someone has seen: the date they saw it (YYYY-MM-DD). */
  .rest(z.string());
export type Provenance = z.infer<typeof Provenance>;

export const ChunkFeatureProps = z
  .object({
    _id: z.string(),
    _kind: z.string(),
    _p: z.record(z.string(), Provenance),
    /** Per entry provenance of a by-entry value: key, then entry key. */
    _pe: z.record(z.string(), z.record(z.string(), Provenance)).optional(),
    /** Flags from resolve's generic checks, e.g. `{ "currency": "possibly_outdated" }`. */
    _f: z.record(z.string(), z.unknown()).optional(),
  })
  .catchall(z.unknown());
export type ChunkFeatureProps = z.infer<typeof ChunkFeatureProps>;

export type Position = [number, number] | [number, number, number];
export type Geometry =
  | { type: "Point"; coordinates: Position }
  | { type: "LineString"; coordinates: Position[] }
  | { type: "MultiLineString"; coordinates: Position[][] }
  | { type: "Polygon"; coordinates: Position[][] }
  | { type: "MultiPolygon"; coordinates: Position[][][] };

export interface ChunkFeature {
  type: "Feature";
  geometry: Geometry;
  properties: ChunkFeatureProps;
}
export interface Chunk {
  type: "FeatureCollection";
  layer: string;
  features: ChunkFeature[];
}
