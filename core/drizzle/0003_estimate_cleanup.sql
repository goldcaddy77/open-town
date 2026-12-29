-- Estimates are written only when they change, so old estimate rows pile up. The one thing allowed to
-- delete a claim is the cleanup command, and only a claim of the estimates pack: it sets
-- opentown.estimate_cleanup for its own transaction. Every other claim stays append-only.
CREATE FUNCTION opentown_claims_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('opentown.estimate_cleanup', true) = 'on'
    AND EXISTS (SELECT 1 FROM pack_versions v JOIN packs p ON p.id = v.pack_id
      WHERE v.id = OLD.pack_version_id AND p.name = 'core-estimates') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only: % refused', TG_TABLE_NAME, TG_OP;
END;
$$;
--> statement-breakpoint
-- Deleting a claim checks these references: without an index each delete scans the whole table.
CREATE INDEX "resolved_claim" ON "resolved" ("claim_id");
--> statement-breakpoint
CREATE INDEX "resolution_pins_claim" ON "resolution_pins" ("claim_id");
--> statement-breakpoint
DROP TRIGGER claims_append_only ON "claims";
--> statement-breakpoint
CREATE TRIGGER claims_append_only BEFORE UPDATE OR DELETE ON "claims"
  FOR EACH ROW EXECUTE FUNCTION opentown_claims_guard();
