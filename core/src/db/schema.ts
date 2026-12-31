// The Open Town schema. Every attribute value and every geometry is a claim owned by an immutable
// pack version; `resolved*` and estimator output are derived data rebuilt by `resolve`. Closed sets
// are plain text checked in code (contracts/src/vocab.ts), never database enums.
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

/** PostGIS geometry in WGS84. Values cross the wire as GeoJSON text via ST_GeomFromGeoJSON. */
const geometry = (name: string, kind = "Geometry") =>
  customType<{ data: string; driverData: string }>({ dataType: () => `geometry(${kind},4326)` })(name);

/** A Postgres daterange, read and written as its text form, e.g. "[2020-01-01,2026-03-01)". */
const daterange = (name: string) =>
  customType<{ data: string; driverData: string }>({ dataType: () => "daterange" })(name);

const id = () => uuid("id").primaryKey().default(sql`gen_random_uuid()`);
const created = (name = "created_at") => timestamp(name, { withTimezone: true }).notNull().defaultNow();

export const licenses = pgTable("licenses", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  url: text("url"),
  attribution_required: boolean("attribution_required").notNull().default(true),
  share_alike: boolean("share_alike").notNull().default(false),
  redistribution: text("redistribution").notNull(),
});

export const packs = pgTable("packs", {
  id: id(),
  name: text("name").notNull().unique(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  default_license_id: text("default_license_id").references(() => licenses.id),
  created_at: created(),
});

export const pack_versions = pgTable(
  "pack_versions",
  {
    id: id(),
    pack_id: uuid("pack_id")
      .notNull()
      .references(() => packs.id),
    version: text("version").notNull(),
    manifest: jsonb("manifest").notNull(),
    manifest_sha256: text("manifest_sha256").notNull(),
    content_sha256: text("content_sha256").notNull(),
    status: text("status").notNull().default("installed"),
    base_release_id: uuid("base_release_id"),
    installed_at: created("installed_at"),
    revoked_at: timestamp("revoked_at", { withTimezone: true }),
    revoked_reason: text("revoked_reason"),
  },
  (t) => [unique().on(t.pack_id, t.version)],
);

export const towns = pgTable("towns", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  region: text("region").notNull(),
  country: text("country").notNull(),
  boundary: geometry("boundary", "MultiPolygon"),
  working_srid: integer("working_srid").notNull(),
  origin_lon: doublePrecision("origin_lon"),
  origin_lat: doublePrecision("origin_lat"),
  origin_h_m: doublePrecision("origin_h_m"),
  vertical_datum: text("vertical_datum").notNull(),
  status: text("status").notNull().default("draft"),
  town_pack_version_id: uuid("town_pack_version_id").references(() => pack_versions.id),
  live_release_id: uuid("live_release_id"),
  created_at: created(),
});

export const town_packs = pgTable(
  "town_packs",
  {
    town_id: text("town_id")
      .notNull()
      .references(() => towns.id),
    pack_id: uuid("pack_id")
      .notNull()
      .references(() => packs.id),
    active_version_id: uuid("active_version_id").references(() => pack_versions.id),
    precedence: integer("precedence").notNull(),
    enabled: boolean("enabled").notNull().default(true),
  },
  (t) => [primaryKey({ columns: [t.town_id, t.pack_id] })],
);

export const town_settings = pgTable(
  "town_settings",
  {
    town_id: text("town_id")
      .notNull()
      .references(() => towns.id),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    pack_version_id: uuid("pack_version_id")
      .notNull()
      .references(() => pack_versions.id),
  },
  (t) => [primaryKey({ columns: [t.town_id, t.key, t.pack_version_id] })],
);

export const town_features = pgTable(
  "town_features",
  {
    town_id: text("town_id")
      .notNull()
      .references(() => towns.id),
    feature_id: text("feature_id").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    settings: jsonb("settings").notNull().default({}),
  },
  (t) => [primaryKey({ columns: [t.town_id, t.feature_id] })],
);

export const coverage_areas = pgTable(
  "coverage_areas",
  {
    id: id(),
    town_id: text("town_id")
      .notNull()
      .references(() => towns.id),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    selector: jsonb("selector").notNull(),
    area: geometry("area", "Geometry"),
    start_camera: jsonb("start_camera"),
    published: boolean("published").notNull().default(false),
    listed: boolean("listed").notNull().default(false),
    is_default: boolean("is_default").notNull().default(false),
    pack_version_id: uuid("pack_version_id")
      .notNull()
      .references(() => pack_versions.id),
  },
  (t) => [unique().on(t.town_id, t.slug, t.pack_version_id)],
);

export const sources = pgTable(
  "sources",
  {
    id: id(),
    pack_version_id: uuid("pack_version_id")
      .notNull()
      .references(() => pack_versions.id),
    key: text("key").notNull(),
    title: text("title").notNull(),
    publisher: text("publisher").notNull(),
    url: text("url"),
    connector: text("connector").notNull(),
    license_id: text("license_id")
      .notNull()
      .references(() => licenses.id),
    attribution: text("attribution").notNull(),
    field_allowlist: text("field_allowlist").array().notNull(),
    retrieved_at: timestamp("retrieved_at", { withTimezone: true }),
    source_updated_at: timestamp("source_updated_at", { withTimezone: true }),
    raw_uri: text("raw_uri"),
    raw_sha256: text("raw_sha256"),
  },
  (t) => [unique().on(t.pack_version_id, t.key)],
);

export const attribute_defs = pgTable(
  "attribute_defs",
  {
    key: text("key").primaryKey(),
    value_type: text("value_type").notNull(),
    unit: text("unit"),
    label: text("label").notNull(),
    description: text("description"),
    contributable: boolean("contributable").notNull().default(false),
    public: boolean("public").notNull().default(true),
    /** `whole`: one winning claim. `by_entry`: map values merged entry by entry across all active claims. */
    merge: text("merge").notNull().default("whole"),
    defined_by_pack_id: uuid("defined_by_pack_id")
      .notNull()
      .references(() => packs.id),
  },
  () => [check("attribute_defs_merge_check", sql`"merge" IN ('whole', 'by_entry')`)],
);

export const layers = pgTable(
  "layers",
  {
    id: id(),
    pack_version_id: uuid("pack_version_id")
      .notNull()
      .references(() => pack_versions.id),
    key: text("key").notNull(),
    title: text("title").notNull(),
    entity_kind: text("entity_kind").notNull(),
    geometry_type: text("geometry_type").notNull(),
    source_id: uuid("source_id")
      .notNull()
      .references(() => sources.id),
    mapping: jsonb("mapping").notNull(),
    render: jsonb("render"),
    inspect: jsonb("inspect"),
  },
  (t) => [unique().on(t.pack_version_id, t.key)],
);

export const entities = pgTable(
  "entities",
  {
    id: id(),
    town_id: text("town_id")
      .notNull()
      .references(() => towns.id),
    kind: text("kind").notNull(),
    stable_key: text("stable_key").notNull(),
    created_by_pack_version_id: uuid("created_by_pack_version_id")
      .notNull()
      .references(() => pack_versions.id),
    created_at: created(),
    /** The order incarnations were born in; claims and resolution stay inside one incarnation. */
    born_seq: bigint("born_seq", { mode: "number" }).notNull().default(0),
    /** When this incarnation began to stand, and when it stopped (open-ended while it stands). */
    valid_from_window: daterange("valid_from_window"),
    valid_to_window: daterange("valid_to_window"),
    /** Set when another entity of the same kind stands within the overlap rule of this one: it stays, but is not drawn. */
    suppressed_by: uuid("suppressed_by"),
  },
  (t) => [unique().on(t.town_id, t.kind, t.stable_key)],
);

/**
 * A source's own id for a thing, verified against geometry and time before it is trusted. Claims stay
 * keyed by (source_namespace, external_id); a wrong merge is undone by detaching the alias, never by
 * rewriting history.
 */
export const entity_aliases = pgTable(
  "entity_aliases",
  {
    id: id(),
    entity_id: uuid("entity_id")
      .notNull()
      .references(() => entities.id),
    source_namespace: text("source_namespace").notNull(),
    external_id: text("external_id").notNull(),
    pack_version_id: uuid("pack_version_id").references(() => pack_versions.id),
    id_stability: text("id_stability").notNull().default("stable"),
    created_at: created(),
    detached_at: timestamp("detached_at", { withTimezone: true }),
    detach_reason: text("detach_reason"),
  },
  (t) => [
    index("entity_aliases_key").on(t.source_namespace, t.external_id),
    index("entity_aliases_entity").on(t.entity_id),
    check("entity_aliases_stability_check", sql`${t.id_stability} IN ('stable', 'session', 'none')`),
  ],
);

/** How one incarnation became or contains another. */
export const entity_lineage = pgTable(
  "entity_lineage",
  {
    from_entity_id: uuid("from_entity_id")
      .notNull()
      .references(() => entities.id),
    to_entity_id: uuid("to_entity_id")
      .notNull()
      .references(() => entities.id),
    kind: text("kind").notNull(),
    created_at: created(),
  },
  (t) => [
    primaryKey({ columns: [t.from_entity_id, t.to_entity_id, t.kind] }),
    index("entity_lineage_to").on(t.to_entity_id),
    check(
      "entity_lineage_kind_check",
      sql`${t.kind} IN ('split_into', 'merged_into', 'replaced_by', 'part_of')`,
    ),
    check("entity_lineage_not_self", sql`${t.from_entity_id} <> ${t.to_entity_id}`),
  ],
);

export const evidence = pgTable("evidence", {
  id: id(),
  kind: text("kind").notNull(),
  storage_uri: text("storage_uri").notNull(),
  sha256: text("sha256").notNull(),
  license_id: text("license_id").references(() => licenses.id),
  visibility: text("visibility").notNull().default("private"),
  created_at: created(),
  deleted_at: timestamp("deleted_at", { withTimezone: true }),
});

export const geometry_claims = pgTable(
  "geometry_claims",
  {
    id: id(),
    entity_id: uuid("entity_id")
      .notNull()
      .references(() => entities.id),
    role: text("role").notNull(),
    geom: geometry("geom").notNull(),
    pack_version_id: uuid("pack_version_id")
      .notNull()
      .references(() => pack_versions.id),
    source_id: uuid("source_id").references(() => sources.id),
    evidence_id: uuid("evidence_id").references(() => evidence.id),
    method: text("method").notNull(),
    confidence: text("confidence").notNull(),
    as_of: date("as_of"),
    created_at: created(),
    /** The source (its key) and the record in it this outline came from; a legacy row has neither. */
    source_namespace: text("source_namespace"),
    external_id: text("external_id"),
    /** Hash of the outline after `canonicalizeGeometry`: re-exports of the same shape share it. */
    canonical_geom_hash: text("canonical_geom_hash"),
    /** The world event that opened this row's interval; null on a row that predates intervals. */
    asserted_seq: bigint("asserted_seq", { mode: "bigint" }),
  },
  (t) => [
    index("geometry_claims_entity").on(t.entity_id, t.role),
    index("geometry_claims_geom").using("gist", t.geom),
  ],
);

export const claims = pgTable(
  "claims",
  {
    id: id(),
    entity_id: uuid("entity_id")
      .notNull()
      .references(() => entities.id),
    key: text("key")
      .notNull()
      .references(() => attribute_defs.key),
    value: jsonb("value").notNull(),
    pack_version_id: uuid("pack_version_id")
      .notNull()
      .references(() => pack_versions.id),
    source_id: uuid("source_id").references(() => sources.id),
    evidence_id: uuid("evidence_id").references(() => evidence.id),
    method: text("method").notNull(),
    confidence: text("confidence").notNull(),
    error: doublePrecision("error"),
    as_of: date("as_of"),
    note: text("note"),
    created_at: created(),
    source_namespace: text("source_namespace"),
    external_id: text("external_id"),
    /** `opentown_value_hash(value)`: what makes two claims the same fact. */
    value_hash: text("value_hash"),
    /** The source says there is no such thing; ranks like any claim and, when it wins, leaves the key empty. */
    asserted_absent: boolean("asserted_absent").notNull().default(false),
    asserted_seq: bigint("asserted_seq", { mode: "bigint" }),
    /** Hash of the parent values a derived or estimated claim was computed from. */
    base_value_hash: text("base_value_hash"),
    recipe_version: text("recipe_version"),
  },
  (t) => [
    index("claims_entity_key").on(t.entity_id, t.key),
    index("claims_pack_version").on(t.pack_version_id),
  ],
);

export const entity_links = pgTable(
  "entity_links",
  {
    id: id(),
    from_entity_id: uuid("from_entity_id")
      .notNull()
      .references(() => entities.id),
    to_entity_id: uuid("to_entity_id")
      .notNull()
      .references(() => entities.id),
    rel: text("rel").notNull(),
    share: doublePrecision("share"),
    pack_version_id: uuid("pack_version_id")
      .notNull()
      .references(() => pack_versions.id),
    method: text("method").notNull(),
    confidence: text("confidence").notNull(),
    as_of: date("as_of"),
    asserted_seq: bigint("asserted_seq", { mode: "bigint" }),
    /** When the link arrived; a row from before this column carries the day the column was added. */
    created_at: created(),
  },
  (t) => [
    index("entity_links_from").on(t.from_entity_id, t.rel),
    index("entity_links_pack").on(t.pack_version_id),
  ],
);

export const resolution_pins = pgTable(
  "resolution_pins",
  {
    entity_id: uuid("entity_id")
      .notNull()
      .references(() => entities.id),
    key: text("key").notNull(),
    claim_id: uuid("claim_id")
      .notNull()
      .references(() => claims.id),
    reason: text("reason").notNull(),
    created_at: created(),
  },
  (t) => [primaryKey({ columns: [t.entity_id, t.key] }), index("resolution_pins_claim").on(t.claim_id)],
);

/**
 * A restriction on one entity, or on whatever lands inside a fence or at an address (then `entity_id`
 * is null and `town_id` says whose). It reaches the entity's successors while `propagate_lineage` holds.
 */
export const entity_restrictions = pgTable(
  "entity_restrictions",
  {
    id: id(),
    entity_id: uuid("entity_id").references(() => entities.id),
    town_id: text("town_id").references(() => towns.id),
    kind: text("kind").notNull(),
    level: text("level"),
    source: text("source").notNull(),
    active: boolean("active").notNull().default(true),
    created_at: created(),
    spatial_fence: geometry("spatial_fence"),
    /** A normalized address (see privacy/normalize.ts). */
    address_key: text("address_key"),
    propagate_lineage: boolean("propagate_lineage").notNull().default(true),
  },
  (t) => [
    index("entity_restrictions_fence").using("gist", t.spatial_fence),
    check(
      "entity_restrictions_target_check",
      sql`${t.entity_id} IS NOT NULL OR (${t.town_id} IS NOT NULL AND (${t.spatial_fence} IS NOT NULL OR ${t.address_key} IS NOT NULL))`,
    ),
  ],
);

/** What an erasure left behind: a keyed hash of the value and the ingest rule that blocks it, never the value. */
export const claim_redactions = pgTable(
  "claim_redactions",
  {
    id: id(),
    town_id: text("town_id")
      .notNull()
      .references(() => towns.id),
    value_hmac: text("value_hmac").notNull(),
    /** alias, address_key or claim_key. */
    scope_rule: text("scope_rule").notNull(),
    reason: text("reason").notNull(),
    erased_at: created("erased_at"),
  },
  (t) => [
    unique("claim_redactions_unique").on(t.town_id, t.scope_rule, t.value_hmac),
    check("claim_redactions_scope_check", sql`${t.scope_rule} IN ('alias', 'address_key', 'claim_key')`),
  ],
);

/** Which entities sit inside which published blob: the exact list to purge when one is erased. */
export const artifact_entities = pgTable(
  "artifact_entities",
  {
    blob_hash: text("blob_hash").notNull(),
    entity_id: uuid("entity_id")
      .notNull()
      .references(() => entities.id),
    artifact_kind: text("artifact_kind").notNull(),
    /** The highest world event number at the publish that first wrote this blob with this entity. */
    min_seq: bigint("min_seq", { mode: "bigint" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.blob_hash, t.entity_id, t.artifact_kind] }),
    index("artifact_entities_entity").on(t.entity_id),
  ],
);

export const resolve_runs = pgTable("resolve_runs", {
  id: id(),
  town_id: text("town_id")
    .notNull()
    .references(() => towns.id),
  inputs_fingerprint: text("inputs_fingerprint").notNull(),
  code_fingerprint: text("code_fingerprint").notNull(),
  started_at: created("started_at"),
  finished_at: timestamp("finished_at", { withTimezone: true }),
});

export const resolved = pgTable(
  "resolved",
  {
    entity_id: uuid("entity_id")
      .notNull()
      .references(() => entities.id),
    key: text("key").notNull(),
    claim_id: uuid("claim_id")
      .notNull()
      .references(() => claims.id),
    value: jsonb("value").notNull(),
    method: text("method").notNull(),
    confidence: text("confidence").notNull(),
    source_key: text("source_key"),
    flags: jsonb("flags"),
    /** For a `by_entry` key: provenance per entry key. `claim_id` is then the claim that leads the key. */
    entries: jsonb("entries"),
    resolve_run_id: uuid("resolve_run_id")
      .notNull()
      .references(() => resolve_runs.id),
  },
  (t) => [primaryKey({ columns: [t.entity_id, t.key] }), index("resolved_claim").on(t.claim_id)],
);

export const resolved_geometry = pgTable(
  "resolved_geometry",
  {
    entity_id: uuid("entity_id")
      .notNull()
      .references(() => entities.id),
    role: text("role").notNull(),
    geometry_claim_id: uuid("geometry_claim_id")
      .notNull()
      .references(() => geometry_claims.id),
    geom: geometry("geom").notNull(),
    method: text("method").notNull(),
    confidence: text("confidence").notNull(),
    source_key: text("source_key"),
    flags: jsonb("flags"),
    resolve_run_id: uuid("resolve_run_id")
      .notNull()
      .references(() => resolve_runs.id),
  },
  (t) => [
    primaryKey({ columns: [t.entity_id, t.role] }),
    index("resolved_geometry_geom").using("gist", t.geom),
    // Deleting an outline checks this reference: without an index each delete reads the whole table.
    index("resolved_geometry_claim").on(t.geometry_claim_id),
    // Distance joins cast outlines to geography (front walks against every shape): the cast is indexed.
    index("resolved_geometry_geog").using("gist", sql`((${t.geom})::geography)`),
  ],
);

export const releases = pgTable(
  "releases",
  {
    id: id(),
    town_id: text("town_id")
      .notNull()
      .references(() => towns.id),
    seq: integer("seq").notNull(),
    resolve_run_id: uuid("resolve_run_id")
      .notNull()
      .references(() => resolve_runs.id),
    engine_schema: integer("engine_schema").notNull(),
    manifest_sha256: text("manifest_sha256").notNull(),
    manifest_url: text("manifest_url").notNull(),
    status: text("status").notNull().default("built"),
    /** The highest world event number published with this release. */
    high_water_seq: bigint("high_water_seq", { mode: "bigint" }),
    created_at: created(),
  },
  (t) => [unique().on(t.town_id, t.seq)],
);

export const release_packs = pgTable(
  "release_packs",
  {
    release_id: uuid("release_id")
      .notNull()
      .references(() => releases.id),
    pack_version_id: uuid("pack_version_id")
      .notNull()
      .references(() => pack_versions.id),
    precedence: integer("precedence").notNull(),
  },
  (t) => [primaryKey({ columns: [t.release_id, t.pack_version_id] })],
);

/** One row per (town, pack version) once its layers are ingested for that town. */
export const ingest_runs = pgTable(
  "ingest_runs",
  {
    id: id(),
    town_id: text("town_id")
      .notNull()
      .references(() => towns.id),
    pack_version_id: uuid("pack_version_id")
      .notNull()
      .references(() => pack_versions.id),
    started_at: created("started_at"),
    finished_at: timestamp("finished_at", { withTimezone: true }),
    counts: jsonb("counts"),
  },
  (t) => [unique().on(t.town_id, t.pack_version_id)],
);

/** Clock 1: one row per beat of a town's story. `seq` orders every interval's start and end. */
export const world_events = pgTable(
  "world_events",
  {
    seq: bigint("seq", { mode: "bigint" }).primaryKey(),
    town_id: text("town_id")
      .notNull()
      .references(() => towns.id),
    occurred_at: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    /** pack_ingest, correction, estimator_update, historical_correction or era_upgrade. */
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    pack_version_id: uuid("pack_version_id").references(() => pack_versions.id),
    release_id: uuid("release_id").references(() => releases.id),
    era_level: integer("era_level").notNull().default(1),
    era_extras: jsonb("era_extras"),
    order_hint: integer("order_hint").notNull().default(0),
    visible: boolean("visible").notNull().default(true),
  },
  (t) => [index("world_events_town").on(t.town_id, t.occurred_at, t.order_hint)],
);

/** The only write that closes a claim's interval. Absent row: still open. */
export const claim_retractions = pgTable("claim_retractions", {
  claim_id: uuid("claim_id")
    .primaryKey()
    .references(() => claims.id, { onDelete: "cascade" }),
  retracted_seq: bigint("retracted_seq", { mode: "bigint" }).notNull(),
  reason: text("reason").notNull(),
  pack_version_id: uuid("pack_version_id").references(() => pack_versions.id),
});

export const geometry_claim_retractions = pgTable("geometry_claim_retractions", {
  geometry_claim_id: uuid("geometry_claim_id")
    .primaryKey()
    .references(() => geometry_claims.id, { onDelete: "cascade" }),
  retracted_seq: bigint("retracted_seq", { mode: "bigint" }).notNull(),
  reason: text("reason").notNull(),
  pack_version_id: uuid("pack_version_id").references(() => pack_versions.id),
});

export const entity_link_retractions = pgTable("entity_link_retractions", {
  entity_link_id: uuid("entity_link_id")
    .primaryKey()
    .references(() => entity_links.id, { onDelete: "cascade" }),
  retracted_seq: bigint("retracted_seq", { mode: "bigint" }).notNull(),
  reason: text("reason").notNull(),
  pack_version_id: uuid("pack_version_id").references(() => pack_versions.id),
});

/** Which claims a derived or estimated claim came from: the edges an erasure cascade follows. */
export const claim_derivations = pgTable(
  "claim_derivations",
  {
    parent_claim_id: uuid("parent_claim_id")
      .notNull()
      .references(() => claims.id, { onDelete: "cascade" }),
    child_claim_id: uuid("child_claim_id")
      .notNull()
      .references(() => claims.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.parent_claim_id, t.child_claim_id] }),
    index("claim_derivations_child").on(t.child_claim_id),
  ],
);
