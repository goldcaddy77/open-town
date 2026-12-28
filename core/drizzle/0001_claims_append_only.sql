-- Claims are append-only: history and exact reversal depend on no claim ever changing.
-- Revoking a pack version is the only way to withdraw one. Cascading deletes of a whole
-- disposable test database are unaffected (DROP DATABASE never fires row triggers).
CREATE FUNCTION opentown_refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % refused', TG_TABLE_NAME, TG_OP;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER claims_append_only BEFORE UPDATE OR DELETE ON "claims"
  FOR EACH ROW EXECUTE FUNCTION opentown_refuse_change();
--> statement-breakpoint
CREATE TRIGGER geometry_claims_append_only BEFORE UPDATE OR DELETE ON "geometry_claims"
  FOR EACH ROW EXECUTE FUNCTION opentown_refuse_change();
--> statement-breakpoint
CREATE TRIGGER entity_links_append_only BEFORE UPDATE OR DELETE ON "entity_links"
  FOR EACH ROW EXECUTE FUNCTION opentown_refuse_change();
