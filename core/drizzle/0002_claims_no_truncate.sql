-- TRUNCATE skips row triggers, so append-only tables refuse it at statement level too.
CREATE TRIGGER claims_no_truncate BEFORE TRUNCATE ON "claims"
  FOR EACH STATEMENT EXECUTE FUNCTION opentown_refuse_change();
--> statement-breakpoint
CREATE TRIGGER geometry_claims_no_truncate BEFORE TRUNCATE ON "geometry_claims"
  FOR EACH STATEMENT EXECUTE FUNCTION opentown_refuse_change();
--> statement-breakpoint
CREATE TRIGGER entity_links_no_truncate BEFORE TRUNCATE ON "entity_links"
  FOR EACH STATEMENT EXECUTE FUNCTION opentown_refuse_change();
