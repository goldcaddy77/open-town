-- The street key pack was renamed from core-street to street-keys. Rename the row in place, when
-- present and the new name is free, so its attribute definitions and versions stay with it.
UPDATE "packs" SET "name" = 'street-keys'
  WHERE "name" = 'core-street' AND NOT EXISTS (SELECT 1 FROM "packs" WHERE "name" = 'street-keys');
