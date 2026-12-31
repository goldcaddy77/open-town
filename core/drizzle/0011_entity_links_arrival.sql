-- Every stored fact records when it arrived: claims and outlines already do; a link now does too.
-- A constant-expression default on a new column rewrites no row.
ALTER TABLE "entity_links" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;
