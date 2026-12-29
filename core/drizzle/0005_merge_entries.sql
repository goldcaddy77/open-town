-- A by_entry key keeps every active claim's entries through resolve. `merge` says how a key is
-- resolved ('whole' is the existing behaviour); `entries` holds per-entry provenance on a merged value,
-- while `resolved.claim_id` names the claim that leads the key. Both additions are defaulted or nullable.
ALTER TABLE "attribute_defs" ADD COLUMN "merge" text DEFAULT 'whole' NOT NULL;--> statement-breakpoint
ALTER TABLE "attribute_defs" ADD CONSTRAINT "attribute_defs_merge_check" CHECK ("merge" IN ('whole', 'by_entry'));--> statement-breakpoint
ALTER TABLE "resolved" ADD COLUMN "entries" jsonb;--> statement-breakpoint
-- Packs installed before this column existed are not re-installed, so take `merge` from their active manifests.
UPDATE "attribute_defs" d SET "merge" = a->>'merge'
FROM "town_packs" tp
JOIN "pack_versions" pv ON pv.id = tp.active_version_id,
jsonb_array_elements(pv.manifest->'attributes') a
WHERE a->>'key' = d."key" AND a->>'merge' IN ('whole', 'by_entry');
