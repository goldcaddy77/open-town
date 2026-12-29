// The Open Town schema. Every attribute value and every geometry is a claim owned by an immutable
// pack version; `resolved*` and estimator output are derived data rebuilt by `resolve`. Closed sets
// are plain text checked in code (contracts/src/vocab.ts), never database enums.
import { sql } from "drizzle-orm";
import {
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
  },
  (t) => [unique().on(t.town_id, t.kind, t.stable_key)],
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

export const entity_restrictions = pgTable("entity_restrictions", {
  id: id(),
  entity_id: uuid("entity_id")
    .notNull()
    .references(() => entities.id),
  kind: text("kind").notNull(),
  level: text("level"),
  source: text("source").notNull(),
  active: boolean("active").notNull().default(true),
  created_at: created(),
});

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
