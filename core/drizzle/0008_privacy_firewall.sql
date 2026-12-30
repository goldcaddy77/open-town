-- Retroactive privacy. A restriction can now name a fence or an address instead of one entity, and
-- hold for the entity's successors; erasures leave only a keyed hash behind; every published blob is
-- indexed by the entities inside it; a release records the highest world event number it published.
-- Only columns, tables and function bodies change: no existing row is rewritten or removed.
ALTER TABLE "entity_restrictions" ALTER COLUMN "entity_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "entity_restrictions" ADD COLUMN "town_id" text REFERENCES "towns"("id");--> statement-breakpoint
ALTER TABLE "entity_restrictions" ADD COLUMN "spatial_fence" geometry(Geometry,4326);--> statement-breakpoint
ALTER TABLE "entity_restrictions" ADD COLUMN "address_key" text;--> statement-breakpoint
ALTER TABLE "entity_restrictions" ADD COLUMN "propagate_lineage" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "entity_restrictions" ADD CONSTRAINT "entity_restrictions_target_check"
  CHECK ("entity_id" IS NOT NULL OR ("town_id" IS NOT NULL AND ("spatial_fence" IS NOT NULL OR "address_key" IS NOT NULL)));--> statement-breakpoint
CREATE INDEX "entity_restrictions_fence" ON "entity_restrictions" USING gist ("spatial_fence");--> statement-breakpoint
CREATE TABLE "claim_redactions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "town_id" text NOT NULL REFERENCES "towns"("id"),
  "value_hmac" text NOT NULL,
  "scope_rule" text NOT NULL,
  "reason" text NOT NULL,
  "erased_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "claim_redactions_scope_check" CHECK ("scope_rule" IN ('alias', 'address_key', 'claim_key')),
  CONSTRAINT "claim_redactions_unique" UNIQUE ("town_id", "scope_rule", "value_hmac")
);--> statement-breakpoint
CREATE TABLE "artifact_entities" (
  "blob_hash" text NOT NULL,
  "entity_id" uuid NOT NULL REFERENCES "entities"("id"),
  "artifact_kind" text NOT NULL,
  "min_seq" bigint NOT NULL,
  CONSTRAINT "artifact_entities_pk" PRIMARY KEY ("blob_hash", "entity_id", "artifact_kind")
);--> statement-breakpoint
CREATE INDEX "artifact_entities_entity" ON "artifact_entities" ("entity_id");--> statement-breakpoint
ALTER TABLE "releases" ADD COLUMN "high_water_seq" bigint;--> statement-breakpoint
-- The append-only refusal keeps every UPDATE, TRUNCATE and DELETE out, with one narrow door: a DELETE
-- inside a transaction that has set `opentown.erasing` (only `erase` does). The door is transaction-local.
CREATE OR REPLACE FUNCTION opentown_refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('opentown.erasing', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only: % refused', TG_TABLE_NAME, TG_OP;
END;
$$;--> statement-breakpoint
-- A new world event number is always above every release's high-water mark, so a restored backup can
-- never hand out a number the live site already carries.
CREATE OR REPLACE FUNCTION opentown_alloc_seq(floor_seq bigint DEFAULT NULL) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v bigint; hw bigint; f bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('opentown_world_events_seq'));
  SELECT max(high_water_seq) INTO hw FROM releases;
  f := GREATEST(floor_seq, hw);
  v := nextval('world_events_seq');
  IF f IS NOT NULL AND v <= f THEN
    PERFORM setval('world_events_seq', f, true);
    v := nextval('world_events_seq');
  END IF;
  RETURN v;
END;
$$;

--> statement-breakpoint
-- Claims have their own guard (0003): erase passes through it the same way, in its own transaction only.
CREATE OR REPLACE FUNCTION opentown_claims_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('opentown.erasing', true) = 'on' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'DELETE' AND current_setting('opentown.estimate_cleanup', true) = 'on'
    AND EXISTS (SELECT 1 FROM pack_versions v JOIN packs p ON p.id = v.pack_id
      WHERE v.id = OLD.pack_version_id AND p.name = 'core-estimates') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only: % refused', TG_TABLE_NAME, TG_OP;
END;
$$;
