-- Clock 1 story spine. History is primary and append-only: a fact is one row from the moment it is
-- first asserted until a narrow retraction row closes it, so a pack bump or a resolve rerun that
-- changes nothing writes nothing, and closing an interval never updates (and so never bloats) the
-- big tables. Every new column is nullable or has a constant default: no table is rewritten.
-- A row with a null `asserted_seq` predates this migration and keeps its old meaning (it counts while
-- its own pack version is the active one) until `opentown backfill-intervals` converts it.

-- Sequence numbers for world events, allocated above an optional floor (a town's high-water mark).
CREATE SEQUENCE "world_events_seq";
--> statement-breakpoint
CREATE FUNCTION opentown_alloc_seq(floor_seq bigint DEFAULT NULL) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v bigint;
BEGIN
  -- Every allocation takes the same transaction lock, so a floor raise can never rewind the sequence
  -- under a concurrent allocation.
  PERFORM pg_advisory_xact_lock(hashtext('opentown_world_events_seq'));
  v := nextval('world_events_seq');
  IF floor_seq IS NOT NULL AND v <= floor_seq THEN
    PERFORM setval('world_events_seq', floor_seq, true);
    v := nextval('world_events_seq');
  END IF;
  RETURN v;
END;
$$;
--> statement-breakpoint
-- The hash of a claim value: sha256 of its jsonb text, which Postgres prints in one canonical form.
CREATE FUNCTION opentown_value_hash(v jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(v::text, 'UTF8')), 'hex')
$$;
--> statement-breakpoint
CREATE TABLE "world_events" (
  "seq" bigint PRIMARY KEY,
  "town_id" text NOT NULL REFERENCES "towns"("id"),
  "occurred_at" timestamp with time zone NOT NULL DEFAULT now(),
  "kind" text NOT NULL,
  "title" text NOT NULL,
  "pack_version_id" uuid REFERENCES "pack_versions"("id"),
  "release_id" uuid REFERENCES "releases"("id"),
  "era_level" integer NOT NULL DEFAULT 1,
  "era_extras" jsonb,
  "order_hint" integer NOT NULL DEFAULT 0,
  "visible" boolean NOT NULL DEFAULT true,
  CONSTRAINT "world_events_kind_check" CHECK ("kind" IN
    ('pack_ingest', 'correction', 'estimator_update', 'historical_correction', 'era_upgrade'))
);
--> statement-breakpoint
CREATE INDEX "world_events_town" ON "world_events" ("town_id", "occurred_at", "order_hint");
--> statement-breakpoint
CREATE UNIQUE INDEX "world_events_release" ON "world_events" ("release_id") WHERE "release_id" IS NOT NULL;
--> statement-breakpoint

ALTER TABLE "claims" ADD COLUMN "source_namespace" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "value_hash" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "asserted_absent" boolean NOT NULL DEFAULT false;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "asserted_seq" bigint;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "base_value_hash" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "recipe_version" text;--> statement-breakpoint
ALTER TABLE "geometry_claims" ADD COLUMN "source_namespace" text;--> statement-breakpoint
ALTER TABLE "geometry_claims" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "geometry_claims" ADD COLUMN "canonical_geom_hash" text;--> statement-breakpoint
ALTER TABLE "geometry_claims" ADD COLUMN "asserted_seq" bigint;--> statement-breakpoint
-- `method` already exists on entity_links.
ALTER TABLE "entity_links" ADD COLUMN "as_of" date;--> statement-breakpoint
ALTER TABLE "entity_links" ADD COLUMN "asserted_seq" bigint;--> statement-breakpoint

-- Narrow retractions: the only write that closes an interval. `pack_version_id` is the version that
-- retracted; a retraction by a revoked version is ignored, so revoking falls back to what held before.
CREATE TABLE "claim_retractions" (
  "claim_id" uuid PRIMARY KEY REFERENCES "claims"("id") ON DELETE CASCADE,
  "retracted_seq" bigint NOT NULL,
  "reason" text NOT NULL,
  "pack_version_id" uuid REFERENCES "pack_versions"("id")
);
--> statement-breakpoint
CREATE TABLE "geometry_claim_retractions" (
  "geometry_claim_id" uuid PRIMARY KEY REFERENCES "geometry_claims"("id") ON DELETE CASCADE,
  "retracted_seq" bigint NOT NULL,
  "reason" text NOT NULL,
  "pack_version_id" uuid REFERENCES "pack_versions"("id")
);
--> statement-breakpoint
CREATE TABLE "entity_link_retractions" (
  "entity_link_id" uuid PRIMARY KEY REFERENCES "entity_links"("id") ON DELETE CASCADE,
  "retracted_seq" bigint NOT NULL,
  "reason" text NOT NULL,
  "pack_version_id" uuid REFERENCES "pack_versions"("id")
);
--> statement-breakpoint

-- Which claims a derived or estimated claim was computed from, for erasure cascades. The primary key
-- serves lookups by parent; the second index serves lookups by child.
CREATE TABLE "claim_derivations" (
  "parent_claim_id" uuid NOT NULL REFERENCES "claims"("id") ON DELETE CASCADE,
  "child_claim_id" uuid NOT NULL REFERENCES "claims"("id") ON DELETE CASCADE,
  PRIMARY KEY ("parent_claim_id", "child_claim_id")
);
--> statement-breakpoint
CREATE INDEX "claim_derivations_child" ON "claim_derivations" ("child_claim_id");
--> statement-breakpoint

-- The same fact is never open twice. Postgres 18 WITHOUT OVERLAPS needs the interval on the row it
-- constrains; here the end of an interval lives in the retraction table, so a trigger enforces the
-- same rule: no two open rows of one pack carry one identity.
CREATE INDEX "claims_identity" ON "claims" ("entity_id", "key", "value_hash") WHERE "value_hash" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "geometry_claims_identity" ON "geometry_claims" ("entity_id", "role", "canonical_geom_hash")
  WHERE "canonical_geom_hash" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "entity_links_identity" ON "entity_links" ("from_entity_id", "to_entity_id", "rel")
  WHERE "asserted_seq" IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION opentown_refuse_open_claim_overlap() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.asserted_seq IS NOT NULL AND NEW.value_hash IS NOT NULL AND EXISTS (
    SELECT 1 FROM claims c
    JOIN pack_versions v ON v.id = c.pack_version_id AND v.status <> 'revoked'
    JOIN pack_versions nv ON nv.id = NEW.pack_version_id AND nv.pack_id = v.pack_id
    WHERE c.entity_id = NEW.entity_id AND c.key = NEW.key AND c.value_hash = NEW.value_hash
      AND c.asserted_seq IS NOT NULL AND c.asserted_absent = NEW.asserted_absent
      AND c.source_namespace IS NOT DISTINCT FROM NEW.source_namespace
      AND c.method = NEW.method AND c.confidence = NEW.confidence
      AND NOT EXISTS (SELECT 1 FROM claim_retractions r LEFT JOIN pack_versions rv ON rv.id = r.pack_version_id
        WHERE r.claim_id = c.id AND (rv.id IS NULL OR rv.status <> 'revoked'))
  ) THEN
    RAISE EXCEPTION 'claims: an open interval for this fact already exists (entity %, key %)', NEW.entity_id, NEW.key;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER claims_no_open_overlap BEFORE INSERT ON "claims"
  FOR EACH ROW EXECUTE FUNCTION opentown_refuse_open_claim_overlap();
--> statement-breakpoint
CREATE FUNCTION opentown_refuse_open_geometry_overlap() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.asserted_seq IS NOT NULL AND NEW.canonical_geom_hash IS NOT NULL AND EXISTS (
    SELECT 1 FROM geometry_claims g
    JOIN pack_versions v ON v.id = g.pack_version_id AND v.status <> 'revoked'
    JOIN pack_versions nv ON nv.id = NEW.pack_version_id AND nv.pack_id = v.pack_id
    WHERE g.entity_id = NEW.entity_id AND g.role = NEW.role AND g.canonical_geom_hash = NEW.canonical_geom_hash
      AND g.asserted_seq IS NOT NULL AND g.source_namespace IS NOT DISTINCT FROM NEW.source_namespace
      AND g.method = NEW.method AND g.confidence = NEW.confidence
      AND NOT EXISTS (SELECT 1 FROM geometry_claim_retractions r LEFT JOIN pack_versions rv ON rv.id = r.pack_version_id
        WHERE r.geometry_claim_id = g.id AND (rv.id IS NULL OR rv.status <> 'revoked'))
  ) THEN
    RAISE EXCEPTION 'geometry_claims: an open interval for this outline already exists (entity %, role %)', NEW.entity_id, NEW.role;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER geometry_claims_no_open_overlap BEFORE INSERT ON "geometry_claims"
  FOR EACH ROW EXECUTE FUNCTION opentown_refuse_open_geometry_overlap();
--> statement-breakpoint
CREATE FUNCTION opentown_refuse_open_link_overlap() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.asserted_seq IS NOT NULL AND EXISTS (
    SELECT 1 FROM entity_links l
    JOIN pack_versions v ON v.id = l.pack_version_id AND v.status <> 'revoked'
    JOIN pack_versions nv ON nv.id = NEW.pack_version_id AND nv.pack_id = v.pack_id
    WHERE l.from_entity_id = NEW.from_entity_id AND l.to_entity_id = NEW.to_entity_id AND l.rel = NEW.rel
      AND l.asserted_seq IS NOT NULL AND l.method = NEW.method
      AND NOT EXISTS (SELECT 1 FROM entity_link_retractions r LEFT JOIN pack_versions rv ON rv.id = r.pack_version_id
        WHERE r.entity_link_id = l.id AND (rv.id IS NULL OR rv.status <> 'revoked'))
  ) THEN
    RAISE EXCEPTION 'entity_links: an open interval for this link already exists (% to %, %)', NEW.from_entity_id, NEW.to_entity_id, NEW.rel;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER entity_links_no_open_overlap BEFORE INSERT ON "entity_links"
  FOR EACH ROW EXECUTE FUNCTION opentown_refuse_open_link_overlap();
