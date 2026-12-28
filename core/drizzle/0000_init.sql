CREATE TABLE "attribute_defs" (
	"key" text PRIMARY KEY NOT NULL,
	"value_type" text NOT NULL,
	"unit" text,
	"label" text NOT NULL,
	"description" text,
	"contributable" boolean DEFAULT false NOT NULL,
	"public" boolean DEFAULT true NOT NULL,
	"defined_by_pack_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"pack_version_id" uuid NOT NULL,
	"source_id" uuid,
	"evidence_id" uuid,
	"method" text NOT NULL,
	"confidence" text NOT NULL,
	"error" double precision,
	"as_of" date,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "coverage_areas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"town_id" text NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"selector" jsonb NOT NULL,
	"area" geometry(Geometry,4326),
	"start_camera" jsonb,
	"published" boolean DEFAULT false NOT NULL,
	"listed" boolean DEFAULT false NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"pack_version_id" uuid NOT NULL,
	CONSTRAINT "coverage_areas_town_id_slug_pack_version_id_unique" UNIQUE("town_id","slug","pack_version_id")
);
--> statement-breakpoint
CREATE TABLE "entities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"town_id" text NOT NULL,
	"kind" text NOT NULL,
	"stable_key" text NOT NULL,
	"created_by_pack_version_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entities_town_id_kind_stable_key_unique" UNIQUE("town_id","kind","stable_key")
);
--> statement-breakpoint
CREATE TABLE "entity_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"from_entity_id" uuid NOT NULL,
	"to_entity_id" uuid NOT NULL,
	"rel" text NOT NULL,
	"share" double precision,
	"pack_version_id" uuid NOT NULL,
	"method" text NOT NULL,
	"confidence" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "entity_restrictions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"level" text,
	"source" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"storage_uri" text NOT NULL,
	"sha256" text NOT NULL,
	"license_id" text,
	"visibility" text DEFAULT 'private' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "geometry_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity_id" uuid NOT NULL,
	"role" text NOT NULL,
	"geom" geometry(Geometry,4326) NOT NULL,
	"pack_version_id" uuid NOT NULL,
	"source_id" uuid,
	"evidence_id" uuid,
	"method" text NOT NULL,
	"confidence" text NOT NULL,
	"as_of" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ingest_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"town_id" text NOT NULL,
	"pack_version_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"counts" jsonb,
	CONSTRAINT "ingest_runs_town_id_pack_version_id_unique" UNIQUE("town_id","pack_version_id")
);
--> statement-breakpoint
CREATE TABLE "layers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pack_version_id" uuid NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"entity_kind" text NOT NULL,
	"geometry_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"mapping" jsonb NOT NULL,
	"render" jsonb,
	"inspect" jsonb,
	CONSTRAINT "layers_pack_version_id_key_unique" UNIQUE("pack_version_id","key")
);
--> statement-breakpoint
CREATE TABLE "licenses" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"url" text,
	"attribution_required" boolean DEFAULT true NOT NULL,
	"share_alike" boolean DEFAULT false NOT NULL,
	"redistribution" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pack_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pack_id" uuid NOT NULL,
	"version" text NOT NULL,
	"manifest" jsonb NOT NULL,
	"manifest_sha256" text NOT NULL,
	"content_sha256" text NOT NULL,
	"status" text DEFAULT 'installed' NOT NULL,
	"base_release_id" uuid,
	"installed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	CONSTRAINT "pack_versions_pack_id_version_unique" UNIQUE("pack_id","version")
);
--> statement-breakpoint
CREATE TABLE "packs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"default_license_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "packs_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "release_packs" (
	"release_id" uuid NOT NULL,
	"pack_version_id" uuid NOT NULL,
	"precedence" integer NOT NULL,
	CONSTRAINT "release_packs_release_id_pack_version_id_pk" PRIMARY KEY("release_id","pack_version_id")
);
--> statement-breakpoint
CREATE TABLE "releases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"town_id" text NOT NULL,
	"seq" integer NOT NULL,
	"resolve_run_id" uuid NOT NULL,
	"engine_schema" integer NOT NULL,
	"manifest_sha256" text NOT NULL,
	"manifest_url" text NOT NULL,
	"status" text DEFAULT 'built' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "releases_town_id_seq_unique" UNIQUE("town_id","seq")
);
--> statement-breakpoint
CREATE TABLE "resolution_pins" (
	"entity_id" uuid NOT NULL,
	"key" text NOT NULL,
	"claim_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resolution_pins_entity_id_key_pk" PRIMARY KEY("entity_id","key")
);
--> statement-breakpoint
CREATE TABLE "resolve_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"town_id" text NOT NULL,
	"inputs_fingerprint" text NOT NULL,
	"code_fingerprint" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "resolved" (
	"entity_id" uuid NOT NULL,
	"key" text NOT NULL,
	"claim_id" uuid NOT NULL,
	"value" jsonb NOT NULL,
	"method" text NOT NULL,
	"confidence" text NOT NULL,
	"source_key" text,
	"flags" jsonb,
	"resolve_run_id" uuid NOT NULL,
	CONSTRAINT "resolved_entity_id_key_pk" PRIMARY KEY("entity_id","key")
);
--> statement-breakpoint
CREATE TABLE "resolved_geometry" (
	"entity_id" uuid NOT NULL,
	"role" text NOT NULL,
	"geometry_claim_id" uuid NOT NULL,
	"geom" geometry(Geometry,4326) NOT NULL,
	"method" text NOT NULL,
	"confidence" text NOT NULL,
	"source_key" text,
	"flags" jsonb,
	"resolve_run_id" uuid NOT NULL,
	CONSTRAINT "resolved_geometry_entity_id_role_pk" PRIMARY KEY("entity_id","role")
);
--> statement-breakpoint
CREATE TABLE "sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pack_version_id" uuid NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"publisher" text NOT NULL,
	"url" text,
	"connector" text NOT NULL,
	"license_id" text NOT NULL,
	"attribution" text NOT NULL,
	"field_allowlist" text[] NOT NULL,
	"retrieved_at" timestamp with time zone,
	"source_updated_at" timestamp with time zone,
	"raw_uri" text,
	"raw_sha256" text,
	CONSTRAINT "sources_pack_version_id_key_unique" UNIQUE("pack_version_id","key")
);
--> statement-breakpoint
CREATE TABLE "town_features" (
	"town_id" text NOT NULL,
	"feature_id" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "town_features_town_id_feature_id_pk" PRIMARY KEY("town_id","feature_id")
);
--> statement-breakpoint
CREATE TABLE "town_packs" (
	"town_id" text NOT NULL,
	"pack_id" uuid NOT NULL,
	"active_version_id" uuid,
	"precedence" integer NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "town_packs_town_id_pack_id_pk" PRIMARY KEY("town_id","pack_id")
);
--> statement-breakpoint
CREATE TABLE "town_settings" (
	"town_id" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"pack_version_id" uuid NOT NULL,
	CONSTRAINT "town_settings_town_id_key_pack_version_id_pk" PRIMARY KEY("town_id","key","pack_version_id")
);
--> statement-breakpoint
CREATE TABLE "towns" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"region" text NOT NULL,
	"country" text NOT NULL,
	"boundary" geometry(MultiPolygon,4326),
	"working_srid" integer NOT NULL,
	"origin_lon" double precision,
	"origin_lat" double precision,
	"origin_h_m" double precision,
	"vertical_datum" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"town_pack_version_id" uuid,
	"live_release_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "towns_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "attribute_defs" ADD CONSTRAINT "attribute_defs_defined_by_pack_id_packs_id_fk" FOREIGN KEY ("defined_by_pack_id") REFERENCES "public"."packs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_key_attribute_defs_key_fk" FOREIGN KEY ("key") REFERENCES "public"."attribute_defs"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_pack_version_id_pack_versions_id_fk" FOREIGN KEY ("pack_version_id") REFERENCES "public"."pack_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_evidence_id_evidence_id_fk" FOREIGN KEY ("evidence_id") REFERENCES "public"."evidence"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coverage_areas" ADD CONSTRAINT "coverage_areas_town_id_towns_id_fk" FOREIGN KEY ("town_id") REFERENCES "public"."towns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coverage_areas" ADD CONSTRAINT "coverage_areas_pack_version_id_pack_versions_id_fk" FOREIGN KEY ("pack_version_id") REFERENCES "public"."pack_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entities" ADD CONSTRAINT "entities_town_id_towns_id_fk" FOREIGN KEY ("town_id") REFERENCES "public"."towns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entities" ADD CONSTRAINT "entities_created_by_pack_version_id_pack_versions_id_fk" FOREIGN KEY ("created_by_pack_version_id") REFERENCES "public"."pack_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entity_links" ADD CONSTRAINT "entity_links_from_entity_id_entities_id_fk" FOREIGN KEY ("from_entity_id") REFERENCES "public"."entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entity_links" ADD CONSTRAINT "entity_links_to_entity_id_entities_id_fk" FOREIGN KEY ("to_entity_id") REFERENCES "public"."entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entity_links" ADD CONSTRAINT "entity_links_pack_version_id_pack_versions_id_fk" FOREIGN KEY ("pack_version_id") REFERENCES "public"."pack_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entity_restrictions" ADD CONSTRAINT "entity_restrictions_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_license_id_licenses_id_fk" FOREIGN KEY ("license_id") REFERENCES "public"."licenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geometry_claims" ADD CONSTRAINT "geometry_claims_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geometry_claims" ADD CONSTRAINT "geometry_claims_pack_version_id_pack_versions_id_fk" FOREIGN KEY ("pack_version_id") REFERENCES "public"."pack_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geometry_claims" ADD CONSTRAINT "geometry_claims_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geometry_claims" ADD CONSTRAINT "geometry_claims_evidence_id_evidence_id_fk" FOREIGN KEY ("evidence_id") REFERENCES "public"."evidence"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingest_runs" ADD CONSTRAINT "ingest_runs_town_id_towns_id_fk" FOREIGN KEY ("town_id") REFERENCES "public"."towns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingest_runs" ADD CONSTRAINT "ingest_runs_pack_version_id_pack_versions_id_fk" FOREIGN KEY ("pack_version_id") REFERENCES "public"."pack_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "layers" ADD CONSTRAINT "layers_pack_version_id_pack_versions_id_fk" FOREIGN KEY ("pack_version_id") REFERENCES "public"."pack_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "layers" ADD CONSTRAINT "layers_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pack_versions" ADD CONSTRAINT "pack_versions_pack_id_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."packs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "packs" ADD CONSTRAINT "packs_default_license_id_licenses_id_fk" FOREIGN KEY ("default_license_id") REFERENCES "public"."licenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_packs" ADD CONSTRAINT "release_packs_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_packs" ADD CONSTRAINT "release_packs_pack_version_id_pack_versions_id_fk" FOREIGN KEY ("pack_version_id") REFERENCES "public"."pack_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "releases" ADD CONSTRAINT "releases_town_id_towns_id_fk" FOREIGN KEY ("town_id") REFERENCES "public"."towns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "releases" ADD CONSTRAINT "releases_resolve_run_id_resolve_runs_id_fk" FOREIGN KEY ("resolve_run_id") REFERENCES "public"."resolve_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolution_pins" ADD CONSTRAINT "resolution_pins_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolution_pins" ADD CONSTRAINT "resolution_pins_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolve_runs" ADD CONSTRAINT "resolve_runs_town_id_towns_id_fk" FOREIGN KEY ("town_id") REFERENCES "public"."towns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolved" ADD CONSTRAINT "resolved_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolved" ADD CONSTRAINT "resolved_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolved" ADD CONSTRAINT "resolved_resolve_run_id_resolve_runs_id_fk" FOREIGN KEY ("resolve_run_id") REFERENCES "public"."resolve_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolved_geometry" ADD CONSTRAINT "resolved_geometry_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolved_geometry" ADD CONSTRAINT "resolved_geometry_geometry_claim_id_geometry_claims_id_fk" FOREIGN KEY ("geometry_claim_id") REFERENCES "public"."geometry_claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolved_geometry" ADD CONSTRAINT "resolved_geometry_resolve_run_id_resolve_runs_id_fk" FOREIGN KEY ("resolve_run_id") REFERENCES "public"."resolve_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sources" ADD CONSTRAINT "sources_pack_version_id_pack_versions_id_fk" FOREIGN KEY ("pack_version_id") REFERENCES "public"."pack_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sources" ADD CONSTRAINT "sources_license_id_licenses_id_fk" FOREIGN KEY ("license_id") REFERENCES "public"."licenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "town_features" ADD CONSTRAINT "town_features_town_id_towns_id_fk" FOREIGN KEY ("town_id") REFERENCES "public"."towns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "town_packs" ADD CONSTRAINT "town_packs_town_id_towns_id_fk" FOREIGN KEY ("town_id") REFERENCES "public"."towns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "town_packs" ADD CONSTRAINT "town_packs_pack_id_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."packs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "town_packs" ADD CONSTRAINT "town_packs_active_version_id_pack_versions_id_fk" FOREIGN KEY ("active_version_id") REFERENCES "public"."pack_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "town_settings" ADD CONSTRAINT "town_settings_town_id_towns_id_fk" FOREIGN KEY ("town_id") REFERENCES "public"."towns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "town_settings" ADD CONSTRAINT "town_settings_pack_version_id_pack_versions_id_fk" FOREIGN KEY ("pack_version_id") REFERENCES "public"."pack_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "towns" ADD CONSTRAINT "towns_town_pack_version_id_pack_versions_id_fk" FOREIGN KEY ("town_pack_version_id") REFERENCES "public"."pack_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "claims_entity_key" ON "claims" USING btree ("entity_id","key");--> statement-breakpoint
CREATE INDEX "claims_pack_version" ON "claims" USING btree ("pack_version_id");--> statement-breakpoint
CREATE INDEX "entity_links_from" ON "entity_links" USING btree ("from_entity_id","rel");--> statement-breakpoint
CREATE INDEX "entity_links_pack" ON "entity_links" USING btree ("pack_version_id");--> statement-breakpoint
CREATE INDEX "geometry_claims_entity" ON "geometry_claims" USING btree ("entity_id","role");--> statement-breakpoint
CREATE INDEX "geometry_claims_geom" ON "geometry_claims" USING gist ("geom");--> statement-breakpoint
CREATE INDEX "resolved_geometry_geom" ON "resolved_geometry" USING gist ("geom");