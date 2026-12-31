-- Comparing front walks with every shape cast each outline to geography per pair and did not finish in a
-- minute on a whole town. The same cast, indexed, lets ST_DWithin on geography use the index.
CREATE INDEX "resolved_geometry_geog" ON "resolved_geometry" USING gist ((("geom")::geography));
--> statement-breakpoint
-- Every area stored before this change had its homes' cards read: they keep that, and only an area that says no, does not.
UPDATE "coverage_areas" SET "selector" = "selector" || '{"read_cards": true}'::jsonb WHERE NOT ("selector" ? 'read_cards');
