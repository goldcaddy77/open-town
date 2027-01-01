// The pack manifest: one `pack.json` per folder, for every kind of data pack. A data layer is a source,
// field mappings and a recipe name; it needs no code as long as an existing connector reads its source
// and an existing recipe draws it. A new protocol or a new look is code: a connector or a recipe.
import { z } from "zod";
import { Projection } from "./ground";
import { LENGTH_UNIT_NAMES } from "./units";
import {
  CONFIDENCE,
  CONNECTORS,
  GEOMETRY_ROLES,
  GEOMETRY_TYPES,
  LINK_RELS,
  LOOKS,
  METHODS,
  PACK_KINDS,
  RECIPES,
  REDISTRIBUTION,
  VALUE_TYPES,
} from "./vocab";

const entityKind = z.string().regex(/^[a-z][a-z0-9_]*$/, "lowercase letters, digits and underscores");
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes");
/** Attribute keys are dotted lowercase words: `height.top_elevation_m`, `roof.form`. */
export const attributeKey = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/, "dotted lowercase key");
const semver = z.string().regex(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/, "semantic version");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");

export const License = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  url: z.string().url().optional(),
  attribution_required: z.boolean().default(true),
  share_alike: z.boolean().default(false),
  /** A license that asks for share-alike is held until the pack says, in a sentence, who read it and what they found. */
  share_alike_reviewed: z.string().min(1).optional(),
  redistribution: z.enum(REDISTRIBUTION),
});
export type License = z.infer<typeof License>;

/** A source that is made from others: who made each one and under which of the pack's licenses. */
export const MadeFrom = z.object({
  publisher: z.string().min(1),
  title: z.string().min(1),
  license: z.string().min(1),
});
export type MadeFrom = z.infer<typeof MadeFrom>;

export const Source = z
  .object({
    key: slug,
    connector: z.enum(CONNECTORS),
    /** arcgis-featureserver: the layer URL. property-cards: the card site's address. */
    url: z.string().url().optional(),
    /** geojson-file: a path inside the pack folder. property-cards: the list of accounts to read. */
    path: z.string().optional(),
    publisher: z.string().min(1),
    title: z.string().optional(),
    license: z.string().min(1),
    attribution: z.string().min(1),
    /** A source-side filter in the source's own query language (arcgis: a SQL where clause). */
    where: z.string().optional(),
    /** The source card. A link is `url`; when there is none, a plain reason it has none. */
    no_link_reason: z.string().min(1).optional(),
    /** The true date of the data, `YYYY-MM-DD`, or the word `unknown`: never a guess. */
    source_date: z.union([isoDate, z.literal("unknown")]).optional(),
    /** The sha256 of the original as saved. Ingest records the hash it measured beside it. */
    original_sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/, "64 hex digits")
      .optional(),
    /** Why there is no saved original (a thing seen on site). */
    no_original_reason: z.string().min(1).optional(),
    /** The sources this one was made from. The strictest license among them and its own is the one that holds. */
    made_from: z.array(MadeFrom).optional(),
    /**
     * Terms not confirmed yet, so a public release leaves every fact of this source out and a private copy shows
     * them. One change here turns it on or off everywhere; only the pack's active version counts.
     */
    private_copy_only: z.boolean().optional(),
    /** Why the terms are what they are, for a source moved to a stricter license or marked private copy only. */
    terms_note: z.string().min(1).optional(),
  })
  .refine(
    (s) =>
      s.connector === "observation"
        ? true
        : s.connector === "geojson-file"
          ? !!s.path
          : s.connector === "property-cards"
            ? !!s.path && !!s.url
            : !!s.url,
    {
      message:
        "geojson-file needs `path`; property-cards needs `path` and `url`; other connectors need `url`",
    },
  );
export type Source = z.infer<typeof Source>;

export const AttributeDef = z.object({
  key: attributeKey,
  type: z.enum(VALUE_TYPES),
  /** Unit of the stored value. Lengths are always metres. */
  unit: z.enum(["m", "deg", "m2", "year"]).optional(),
  label: z.string().min(1),
  description: z.string().optional(),
  /** May a photo contribution claim this key (slice 4 onward). */
  contributable: z.boolean().default(false),
  /** Served in published chunks. Non-public keys stay in the database. */
  public: z.boolean().default(true),
  /** `whole`: the winning claim's value stands alone. `by_entry`: values are maps merged entry by entry. */
  merge: z.enum(["whole", "by_entry"]).default("whole"),
});
export type AttributeDef = z.infer<typeof AttributeDef>;

/** How one source field becomes one attribute claim. */
export const FieldMapping = z.object({
  from: z.string().min(1),
  type: z.enum(VALUE_TYPES).optional(),
  /** The unit the source uses for a length; ingest converts to metres. */
  unit: z.enum(LENGTH_UNIT_NAMES as [string, ...string[]]).optional(),
  /** Value lookup applied after reading, e.g. a style code to a roof form. Unmapped values are dropped. */
  map: z.record(z.string(), z.unknown()).optional(),
  /** Values that mean "no data" in this source (0, "", "NA"). */
  null_values: z.array(z.unknown()).optional(),
  /** A regular expression with one group: keep what the group captures (a number in a link's query). */
  pattern: z.string().optional(),
  /** Keep only the leading number of a value like "15-17" (house numbers). */
  leading_number: z.boolean().optional(),
  /**
   * How this one field is known, when it differs from the layer's method: a buildings layer that
   * measures heights but only repeats an address `reported` from elsewhere.
   */
  method: z.enum(METHODS).optional(),
});
export type FieldMapping = z.infer<typeof FieldMapping>;

const scalar = z.union([z.string(), z.number(), z.boolean()]);
/** A declarative condition on source fields (layers) or resolved attributes (areas). */
export const Condition = z.union([
  scalar,
  z.object({ in: z.array(scalar) }),
  z.object({ between: z.tuple([z.number(), z.number()]) }),
]);
export type Condition = z.infer<typeof Condition>;
export const Where = z.record(z.string(), Condition);
export type Where = z.infer<typeof Where>;

export const LinkSpec = z
  .object({
    rel: z.enum(LINK_RELS),
    /** Entity kind of the targets (from this or another pack). */
    to_kind: z.string().min(1),
    /** An attribute both sides carry; entities link where their values are equal. Many to many. */
    match: attributeKey.optional(),
    /** Link where this entity's outline contains the target's geometry (an address point inside a building). */
    contains: z.literal(true).optional(),
  })
  .refine((l) => (l.match === undefined) !== (l.contains === undefined), {
    message: "a link names exactly one of `match` or `contains`",
  })
  .refine((l) => (l.rel === "contains") === (l.contains === true), {
    message: "a `contains` link uses rel `contains`, and only it",
  });
export type LinkSpec = z.infer<typeof LinkSpec>;

export const RenderSpec = z
  .object({
    recipe: z.enum(RECIPES),
    /** A look the recipe draws its outlines with, for example `water`. */
    look: z.enum(LOOKS).optional(),
  })
  .catchall(z.unknown());
export type RenderSpec = z.infer<typeof RenderSpec>;

export const InspectSpec = z.object({
  /** A template over attribute keys, e.g. "{address.label}". */
  title: z.string().min(1),
  rows: z.array(attributeKey).default([]),
});
export type InspectSpec = z.infer<typeof InspectSpec>;

/**
 * A layer that is matched to what the town already holds instead of always adding entities: verified
 * aliases, physical exclusion and bipartite matching decide whether a record is a thing already known.
 * A layer without it ingests exactly as before.
 */
export const ConflateSpec = z.object({
  kind: z.enum(["building", "tree", "furniture", "linear"]),
  /** Whether this source's ids survive between runs. `none` (a renumbered row id) skips alias matching. */
  id_stability: z.enum(["stable", "session", "none"]),
  /** The class of a furniture or linear feature (bench, hydrant, fence, ...). */
  class: z.string().min(1).optional(),
  /** The declared accuracy of the positions, in metres. */
  accuracy_m: z.number().nonnegative().optional(),
  /** Trees: `census` owns existence inside the right-of-way; `refiner` (LiDAR, photos) only refines it. */
  tree_authority: z.enum(["census", "refiner"]).optional(),
  /** Source fields the matcher reads, by property name. */
  fields: z
    .object({
      road_id: z.string(),
      curb_side: z.string(),
      s_m: z.string(),
      size: z.string(),
      in_row: z.string(),
      built_year: z.string(),
      permit_date: z.string(),
      explicit_add: z.string(),
      coverage_area: z.string(),
      contributor: z.string(),
    })
    .partial()
    .default({}),
});
export type ConflateSpec = z.infer<typeof ConflateSpec>;

export const TRUE_DATE_PRECISIONS = ["day", "month", "year", "range"] as const;
export type TrueDatePrecision = (typeof TRUE_DATE_PRECISIONS)[number];
/** How a source column writes its date: ISO text, a bare year, or milliseconds since 1970. */
export const TRUE_DATE_FORMATS = ["iso", "year", "epoch_ms"] as const;
const datePrecision = z.enum(TRUE_DATE_PRECISIONS).default("day");

/**
 * The day a layer's facts were true, and how exact that day is. A source's own edit day or the day it
 * was loaded is never a true date: a layer that cannot name one says `unknown`.
 *  - `unknown`: no fact of the layer carries a date.
 *  - `fixed`: every fact of the layer is dated the same day (the survey's day). A layer-wide date never
 *    makes a repeated value a newer fact.
 *  - `column`: each record's own date, read strictly from a source field. A bare number is read only
 *    when `format` says it is a year or milliseconds.
 * For a precision of month, year or range, the first day of that span is the date stored; the precision
 * stays here, in the manifest. A `range` column holds `start/end` and the start is stored.
 */
export const TrueDate = z.union([
  z.object({ unknown: z.literal(true) }).strict(),
  z
    .object({ fixed: isoDate, precision: datePrecision })
    .strict()
    .superRefine((d, ctx) => {
      const [, m, day] = d.fixed.split("-");
      if (!isRealDay(d.fixed))
        ctx.addIssue({ code: "custom", message: `${d.fixed} is not a day that exists` });
      else if (d.precision === "month" && day !== "01")
        ctx.addIssue({ code: "custom", message: "a month is dated its first day" });
      else if (d.precision === "year" && !(m === "01" && day === "01"))
        ctx.addIssue({ code: "custom", message: "a year is dated its first day, YYYY-01-01" });
    }),
  z
    .object({
      column: z.string().min(1),
      format: z.enum(TRUE_DATE_FORMATS).default("iso"),
      precision: datePrecision,
    })
    .strict(),
]);
export type TrueDate = z.infer<typeof TrueDate>;

/** Whether `YYYY-MM-DD` names a day on the calendar (no 30 February). */
export function isRealDay(d: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return false;
  const [y, mo, da] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, da));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === da;
}

/** What a layer says about its facts' dates; a layer that says nothing is `unknown`. */
export type LayerDate =
  | { kind: "unknown" }
  | { kind: "fixed"; date: string; precision: TrueDatePrecision }
  | {
      kind: "column";
      column: string;
      format: (typeof TRUE_DATE_FORMATS)[number];
      precision: TrueDatePrecision;
    };

export function layerDateOf(layer: { true_date?: TrueDate; geometry_as_of?: string }): LayerDate {
  const t = layer.true_date;
  if (t && "fixed" in t) return { kind: "fixed", date: t.fixed, precision: t.precision };
  if (t && "column" in t)
    return { kind: "column", column: t.column, format: t.format, precision: t.precision };
  // A fixed date of an older manifest; its `source_edit_date` is the source's edit day, never a true date.
  if (!t && layer.geometry_as_of && isoDate.safeParse(layer.geometry_as_of).success)
    return { kind: "fixed", date: layer.geometry_as_of, precision: "day" };
  return { kind: "unknown" };
}

export const LayerSpec = z.object({
  key: slug,
  title: z.string().optional(),
  entity_kind: entityKind,
  geometry: z.enum(GEOMETRY_TYPES),
  role: z.enum(GEOMETRY_ROLES).optional(),
  from: slug,
  /** Source field holding a stable identifier. */
  id: z.string().min(1),
  /** Keep only source records matching every condition (on source fields). */
  where: Where.optional(),
  fields: z.record(attributeKey, FieldMapping).default({}),
  method: z.enum(METHODS),
  confidence: z.enum(CONFIDENCE).default("medium"),
  /** The day each fact of this layer was true, or `unknown`. A layer that says nothing is `unknown`. */
  true_date: TrueDate.optional(),
  /**
   * Retired: read from manifests already published. A date is a fixed day; `source_edit_date` (the
   * source's edit day) is read as `unknown`. New packs say `true_date`.
   */
  geometry_as_of: z.union([z.literal("source_edit_date"), isoDate]).optional(),
  links: z.array(LinkSpec).default([]),
  render: RenderSpec.optional(),
  inspect: InspectSpec.optional(),
  /**
   * Only entities inside the town boundary become the town's (default true). A road layer that says `false` also
   * keeps its lines past the town line: the area that ends at the town line draws them, as far as the land is
   * published, as plain strips in the rough and middle levels. A layer like that which is not `walkable` is drawn only
   * there, never as a place a walk, a wire or a home's street can attach to.
   */
  clip_to_town: z.boolean().default(true),
  /** Match records to entities the town already holds, rather than adding one entity per record. */
  conflate: ConflateSpec.optional(),
  /**
   * How far this source may stand from the facts the town already holds that are as strong as it or stronger
   * before `sync` holds the load for a look. `numbers` gives, per attribute, the most the middle difference may
   * be (in the attribute's unit); `word_share` the most the share of words that disagree may be, from 0 to 1.
   * A key with no limit is shown by `opentown check-pack` and never holds a load.
   */
  drift_limit: z
    .object({
      numbers: z.record(attributeKey, z.number().nonnegative()).default({}),
      word_share: z.number().min(0).max(1).optional(),
    })
    .optional(),
  /**
   * The layer is the authority on whether its things exist. A record that leaves it is written as gone,
   * dated by the layer's own date; a layer with no true date flags the dropped things and writes nothing.
   */
  existence_authority: z.literal(true).optional(),
});
export type LayerSpec = z.infer<typeof LayerSpec>;

/** Copy an attribute across a link, e.g. a parcel's year built onto each building on it. */
export const DeriveRule = z.object({
  entity_kind: z.string().min(1),
  key: attributeKey,
  via: z.enum(LINK_RELS),
  from_key: attributeKey,
  /**
   * `unanimous_or_disputed`: one value, flagged disputed when the linked records disagree.
   * `join_distinct`: every distinct value, written as one (two address points in one building).
   * `sole`: the value of the one linked record, and nothing when there are two or more (a card
   * describes one home, so a building of several homes does not take it as its own).
   */
  rule: z.enum(["unanimous_or_disputed", "join_distinct", "sole"]),
  /**
   * `derived` (default): the copy is a derived value, filled only where the entity has none.
   * `source`: the copy is as strong as the claim it copies (the same method) and competes with the
   * entity's own claims under the usual ranking, e.g. an address point's recorded label beating
   * the label a buildings layer only reports.
   */
  strength: z.enum(["derived", "source"]).default("derived"),
  /** Count only linked records of this kind (a building also contains address points). */
  to_kind: z.string().min(1).optional(),
});
export type DeriveRule = z.infer<typeof DeriveRule>;

export const CameraSpec = z.object({
  position: z.object({ e: z.number(), n: z.number(), u: z.number() }),
  yaw_deg: z.number(),
  pitch_deg: z.number().default(0),
  roll_deg: z.number().default(0),
  vfov_deg: z.number().positive().max(170).default(60),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  distortion: z.array(z.number()).optional(),
});
export type CameraSpec = z.infer<typeof CameraSpec>;

export const AreaSpec = z.object({
  slug,
  title: z.string().min(1),
  /** Entities of `layer` whose resolved attributes match `where`, grown by `buffer_m`. */
  select: z.object({
    layer: slug,
    where: Where.default({}),
    buffer_m: z.number().nonnegative().default(40),
    /** `buffer`: the picked entities grown by `buffer_m`. `town_line`: the town's own boundary, `buffer_m` unused. */
    edge: z.enum(["buffer", "town_line"]).default("buffer"),
    /** Property cards are read for the homes inside this area only when it says yes. */
    read_cards: z.boolean().default(false),
  }),
  published: z.boolean().default(false),
  /** Shown on the town's list page. An unlisted area still opens by link. */
  listed: z.boolean().default(false),
  /** The default area opened at the town's address. */
  default: z.boolean().default(false),
  start_camera: CameraSpec.optional(),
});
export type AreaSpec = z.infer<typeof AreaSpec>;

export const IncludeSpec = z.object({ pack: z.string().min(1), precedence: z.number().int() });

export const TownSpec = z.object({
  id: z.string().regex(/^[a-z]{2}(-[a-z0-9]+)+$/, "country-region-name, e.g. xx-yy-town"),
  slug,
  name: z.string().min(1),
  region: z.string().min(1),
  country: z.string().length(2),
  /** A source whose features, unioned, are the town boundary. */
  boundary: z.object({ from: slug, where: Where.optional() }),
  frame: z.object({
    /** A metric projected SRID used for distance and area work in the database. */
    working_srid: z.number().int().positive(),
    vertical_datum: z.string().min(1),
  }),
  includes: z.array(IncludeSpec).default([]),
  features: z.array(z.string()).default(["walk"]),
});
export type TownSpec = z.infer<typeof TownSpec>;

/** A single statement about one entity, for corrections and (later) contributions. */
export const ClaimSpec = z.object({
  entity: z.object({ kind: z.string(), stable_key: z.string() }),
  key: attributeKey,
  value: z.unknown(),
  /** The pack asserts there is no such thing (the value is ignored): it outranks a weaker guess and leaves the key empty. */
  absent: z.boolean().optional(),
  method: z.enum(METHODS),
  confidence: z.enum(CONFIDENCE).default("medium"),
  /**
   * A photo reading nobody has compared with the house: it is stored as `estimated`, whatever method it
   * declares. Only a reading a person checked counts as `observed_photo`.
   */
  unchecked: z.boolean().optional(),
  as_of: isoDate.optional(),
  /** Why: for a `seen` claim, what was looked at and what it showed. */
  note: z.string().optional(),
  /** Who: the key of one of this pack's sources (connector `observation`), credited on the value. */
  source: slug.optional(),
});

/** A thing with no outline (a house plan) a pack declares so claims can hang on it. */
export const EntityDecl = z.object({
  kind: entityKind,
  stable_key: z.string().min(1),
  title: z.string().min(1),
});
export type EntityDecl = z.infer<typeof EntityDecl>;

export const PackManifest = z
  .object({
    $schema: z.string().optional(),
    name: slug,
    version: semver,
    kind: z.enum(PACK_KINDS),
    title: z.string().min(1),
    description: z.string().optional(),
    /** Towns this pack may add entities to: "*" (clipped by each town's boundary) or town ids. */
    applies_to: z.object({ towns: z.union([z.literal("*"), z.array(z.string())]) }).optional(),
    /** Precedence when a town picks this pack up through `applies_to` rather than an explicit include. */
    precedence: z.number().int().default(10),
    /** For kind `area`: the town the areas belong to. */
    town_id: z.string().optional(),
    licenses: z.array(License).default([]),
    sources: z.array(Source).default([]),
    attributes: z.array(AttributeDef).default([]),
    entities: z.array(EntityDecl).default([]),
    layers: z.array(LayerSpec).default([]),
    derive: z.array(DeriveRule).default([]),
    town: TownSpec.optional(),
    areas: z.array(AreaSpec).default([]),
    settings: z.record(z.string(), z.unknown()).default({}),
    /** Coordinate systems this pack's ground grids (and its town's) use that code does not know, by `crs` name. */
    projections: z.record(z.string(), Projection).optional(),
    claims: z.array(ClaimSpec).default([]),
  })
  .superRefine((p, ctx) => {
    if (p.kind === "town" && !p.town) ctx.addIssue({ code: "custom", message: "a town pack needs `town`" });
    if (p.kind !== "town" && p.town) ctx.addIssue({ code: "custom", message: "only a town pack has `town`" });
    if (p.kind === "area" && !p.town_id)
      ctx.addIssue({ code: "custom", message: "an area pack needs `town_id`" });
    const sourceKeys = new Set(p.sources.map((s) => s.key));
    for (const l of p.layers)
      if (l.true_date && l.geometry_as_of)
        ctx.addIssue({ code: "custom", message: `layer ${l.key} names both true_date and geometry_as_of` });
    for (const l of p.layers)
      if (!sourceKeys.has(l.from))
        ctx.addIssue({ code: "custom", message: `layer ${l.key} reads unknown source ${l.from}` });
    p.claims.forEach((c, i) => {
      if (c.source && !sourceKeys.has(c.source))
        ctx.addIssue({ code: "custom", message: `claim ${i} names unknown source ${c.source}` });
      if (c.method === "seen" && !(c.source && c.as_of && c.note?.trim()))
        ctx.addIssue({
          code: "custom",
          message: `claim ${i} is seen: it needs \`source\` (who), \`as_of\` (when) and \`note\` (why)`,
        });
    });
    const licenseIds = new Set(p.licenses.map((l) => l.id));
    // A source's terms are read from its own pack, never from a license another pack happens to define.
    for (const s of p.sources)
      if (!licenseIds.has(s.license))
        ctx.addIssue({
          code: "custom",
          message: `source ${s.key} cites license ${s.license}, which the pack does not define`,
        });
    for (const s of p.sources)
      for (const m of s.made_from ?? [])
        if (!licenseIds.has(m.license))
          ctx.addIssue({
            code: "custom",
            message: `source ${s.key} is made from ${m.title} under license ${m.license}, which the pack does not define`,
          });
    if (p.town && !sourceKeys.has(p.town.boundary.from))
      ctx.addIssue({ code: "custom", message: `boundary reads unknown source ${p.town.boundary.from}` });
  });
export type PackManifest = z.infer<typeof PackManifest>;
