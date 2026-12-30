-- Deleting an outline checks resolved_geometry.geometry_claim_id: without an index each delete reads the
-- whole table, which made the history backfill take twenty minutes while it held the append-only tables.
CREATE INDEX "resolved_geometry_claim" ON "resolved_geometry" ("geometry_claim_id");
