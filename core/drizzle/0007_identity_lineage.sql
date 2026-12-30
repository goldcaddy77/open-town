-- Identity and lineage. An entity is one incarnation of a thing: `born_seq` orders incarnations and the
-- two windows say when it stood. `entity_aliases` keeps a source's own ids, verified before use and
-- detached (never deleted) when wrong; `entity_lineage` links incarnations. Everything here is a new
-- table or a column with a constant default or null, so no existing table is rewritten.
ALTER TABLE "entities" ADD COLUMN "born_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "entities" ADD COLUMN "valid_from_window" daterange;--> statement-breakpoint
ALTER TABLE "entities" ADD COLUMN "valid_to_window" daterange;--> statement-breakpoint
CREATE TABLE "entity_aliases" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "entity_id" uuid NOT NULL,
  "source_namespace" text NOT NULL,
  "external_id" text NOT NULL,
  "pack_version_id" uuid,
  "id_stability" text DEFAULT 'stable' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "detached_at" timestamp with time zone,
  "detach_reason" text,
  CONSTRAINT "entity_aliases_stability_check" CHECK ("id_stability" IN ('stable', 'session', 'none'))
);--> statement-breakpoint
CREATE TABLE "entity_lineage" (
  "from_entity_id" uuid NOT NULL,
  "to_entity_id" uuid NOT NULL,
  "kind" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "entity_lineage_from_entity_id_to_entity_id_kind_pk" PRIMARY KEY ("from_entity_id", "to_entity_id", "kind"),
  CONSTRAINT "entity_lineage_kind_check" CHECK ("kind" IN ('split_into', 'merged_into', 'replaced_by', 'part_of')),
  CONSTRAINT "entity_lineage_not_self" CHECK ("from_entity_id" <> "to_entity_id")
);--> statement-breakpoint
ALTER TABLE "entity_aliases" ADD CONSTRAINT "entity_aliases_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "entities"("id");--> statement-breakpoint
ALTER TABLE "entity_aliases" ADD CONSTRAINT "entity_aliases_pack_version_id_pack_versions_id_fk" FOREIGN KEY ("pack_version_id") REFERENCES "pack_versions"("id");--> statement-breakpoint
ALTER TABLE "entity_lineage" ADD CONSTRAINT "entity_lineage_from_entity_id_entities_id_fk" FOREIGN KEY ("from_entity_id") REFERENCES "entities"("id");--> statement-breakpoint
ALTER TABLE "entity_lineage" ADD CONSTRAINT "entity_lineage_to_entity_id_entities_id_fk" FOREIGN KEY ("to_entity_id") REFERENCES "entities"("id");--> statement-breakpoint
CREATE INDEX "entity_aliases_key" ON "entity_aliases" ("source_namespace","external_id");--> statement-breakpoint
CREATE INDEX "entity_aliases_entity" ON "entity_aliases" ("entity_id");--> statement-breakpoint
CREATE INDEX "entity_lineage_to" ON "entity_lineage" ("to_entity_id");
