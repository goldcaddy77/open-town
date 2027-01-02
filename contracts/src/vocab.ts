// Closed value sets. Each tuple owns its type union; database columns holding them are plain text,
// checked by the code that writes them.

/**
 * How a value is known, strongest first. `seen`: a person who has looked at the house says so (a
 * correction, with who and when); it outranks the town's record until the town catches up.
 * Resolution ranks claims in exactly this order.
 */
export const METHODS = [
  "surveyed",
  "measured",
  "observed_photo",
  "seen",
  "recorded",
  "reported",
  "derived",
  "estimated",
] as const;
export type Method = (typeof METHODS)[number];

/** Lower is stronger. An estimate in a high-precedence pack never beats a measurement in a lower one. */
export const methodRank = (m: Method): number => METHODS.indexOf(m);

/**
 * The strength of a method: `observed_photo` and `seen` are equals, every other method stands alone.
 * Lower is stronger. An unknown method ranks weakest. This is the only place the ladder is written:
 * the code and the SQL (`strengthSql`) both read it.
 */
export const STRENGTH_TIERS: readonly (readonly Method[])[] = [
  ["surveyed"],
  ["measured"],
  ["observed_photo", "seen"],
  ["recorded"],
  ["reported"],
  ["derived"],
  ["estimated"],
];
export const methodStrength = (m: string): number => {
  const i = STRENGTH_TIERS.findIndex((t) => (t as readonly string[]).includes(m));
  return i < 0 ? STRENGTH_TIERS.length : i;
};

/** The SQL that gives `methodStrength` for a method column: the same ladder, so SQL and code never disagree. */
export const strengthSql = (column: string): string =>
  `CASE ${STRENGTH_TIERS.map((t, i) => `WHEN ${column} IN (${t.map((m) => `'${m}'`).join(", ")}) THEN ${i}`).join(" ")} ELSE ${STRENGTH_TIERS.length} END`;

/** What `compareEvidence` weighs. `as_of` is the day the fact was true, or null when unknown. */
export interface Evidence {
  /** Set by hand, or spoken by the owner: outranks every strength. */
  pinned?: boolean;
  method: string;
  as_of: string | null;
  precedence: number;
  /** The value as canonical text, so the same data always gives the same winner. */
  valueKey: string;
  id: string;
}

/**
 * The one order of evidence, negative when `a` wins: set by hand first; then strength; inside one
 * strength dated before undated, the newest date, the higher pack rank, then the value and the id.
 */
export function compareEvidence(a: Evidence, b: Evidence): number {
  if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
  const s = methodStrength(a.method) - methodStrength(b.method);
  if (s) return s;
  if (a.as_of !== b.as_of) {
    if (!a.as_of) return 1;
    if (!b.as_of) return -1;
    return a.as_of < b.as_of ? 1 : -1;
  }
  if (a.precedence !== b.precedence) return b.precedence - a.precedence;
  if (a.valueKey !== b.valueKey) return a.valueKey < b.valueKey ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The same order as `compareEvidence` as SQL ORDER BY terms (pinned, when the query has it, goes first by the caller). */
export const evidenceOrderSql = (c: { method: string; asOf: string; precedence: string }): string =>
  `${strengthSql(c.method)}, ${c.asOf} DESC NULLS LAST, ${c.precedence} DESC`;

export const CONFIDENCE = ["high", "medium", "low", "disputed"] as const;
export type Confidence = (typeof CONFIDENCE)[number];

export const PACK_KINDS = [
  "core",
  "town",
  "layer",
  "building-set",
  "corrections",
  "contribution",
  "area",
] as const;
export type PackKind = (typeof PACK_KINDS)[number];

export const PACK_VERSION_STATUS = ["installed", "active", "revoked"] as const;
export type PackVersionStatus = (typeof PACK_VERSION_STATUS)[number];

export const GEOMETRY_ROLES = ["footprint", "centerline", "point", "boundary"] as const;
export type GeometryRole = (typeof GEOMETRY_ROLES)[number];

export const GEOMETRY_TYPES = ["point", "line", "polygon"] as const;
export type GeometryType = (typeof GEOMETRY_TYPES)[number];

export const VALUE_TYPES = ["number", "integer", "string", "boolean", "date", "json"] as const;
export type ValueType = (typeof VALUE_TYPES)[number];

/**
 * `contains`: the from-entity's outline holds the to-entity (an address point inside a building).
 * `has_record`: a per-home record (a property roll row) that describes part of the from-entity.
 */
export const LINK_RELS = ["on_parcel", "address_of", "part_of", "same_as", "contains", "has_record"] as const;
export type LinkRel = (typeof LINK_RELS)[number];

/**
 * What a license lets us do with a source, loosest first. `forbidden`: it may be read and kept on a private
 * copy but never republished. `no_use`: its terms bar using it at all, so a pack that names it is refused.
 */
export const REDISTRIBUTION = ["allowed", "with_attribution", "unconfirmed", "forbidden", "no_use"] as const;
export type Redistribution = (typeof REDISTRIBUTION)[number];

export const RELEASE_STATUS = ["built", "live", "superseded", "rolled_back"] as const;
export type ReleaseStatus = (typeof RELEASE_STATUS)[number];

/** `hidden`: published nowhere. `detail_cap`: public-record massing only. When several apply, hidden wins. */
export const RESTRICTION_KINDS = ["hidden", "detail_cap", "no_evidence"] as const;
export type RestrictionKind = (typeof RESTRICTION_KINDS)[number];

/** Render recipes the engine ships. A layer names one; a new look is a new recipe (code, reviewed). */
export const RECIPES = ["building", "ribbon", "prop", "pole", "tree", "barrier", "surface", "line"] as const;
export type RecipeName = (typeof RECIPES)[number];

/** Looks a `surface` layer can name with `render.look`. `water`: a level pond or lake with ripples, sky and shore reflected. */
export const LOOKS = ["water"] as const;
export type LookName = (typeof LOOKS)[number];

/** Colors of paint a `line` layer, or a `surface` layer that asks for it, can draw. Data names one; it never gives a color of its own. */
export const PAINT_COLORS = ["white", "yellow", "red", "green"] as const;
export type PaintColor = (typeof PAINT_COLORS)[number];

/** Source protocols the core ships. A new protocol is a new connector (code, reviewed). */
export const CONNECTORS = ["arcgis-featureserver", "geojson-file", "observation", "property-cards"] as const;
export type ConnectorName = (typeof CONNECTORS)[number];

/** Tree shapes the `tree` recipe draws. A pack table maps the town's species word to one of these. */
export const TREE_HABITS = [
  "round",
  "oval",
  "vase",
  "columnar",
  "pyramidal",
  "weeping",
  "spreading",
  "conifer",
  "multi_stem",
  "ornamental",
] as const;
export type TreeHabit = (typeof TREE_HABITS)[number];

const isHabit = (v: unknown): v is TreeHabit =>
  typeof v === "string" && (TREE_HABITS as readonly string[]).includes(v);

/** A species word compared without case, spaces or hyphens. */
const speciesKey = (s: string): string => s.toLowerCase().replace(/[\s-]+/g, "");

/**
 * A tree's habit from an explicit claim, else the pack table by species (ignoring case, spaces and hyphens), else the
 * default. The publisher and the page both read it, so a tree keeps its kind in the tile and in the street.
 */
export function habitFor(
  habit: unknown,
  species: unknown,
  table: Record<string, unknown> = {},
  fallback: unknown = "round",
): TreeHabit {
  if (isHabit(habit)) return habit;
  if (typeof species === "string") {
    const key = speciesKey(species);
    for (const [k, v] of Object.entries(table)) if (speciesKey(k) === key && isHabit(v)) return v;
  }
  return isHabit(fallback) ? fallback : "round";
}
