// What the street pass writes about a move is saved as JSON objects, and rows holding the old text form are
// put right by the next resolve. Needs a database (the pull request's check has one).
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { resolveTown } from "../src/resolve";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const PACKS = ["packs/core", "packs/street-keys", "packs/house-keys", "tests/fixtures/packs"].map((p) =>
  join(ROOT, p),
);
const TOWN = "zz-qq-testville";
let db: TestDb | undefined;
afterEach(async () => {
  await db?.drop();
  db = undefined;
}, 60_000);

test("a placed road keeps its place as an object, also over rows that hold the text form", async () => {
  db = await freshDatabase("street_flags");
  await syncPacks(db.sql, PACKS);
  await resolveTown(db.sql, TOWN);
  const placed = async () =>
    db!.sql<{ t: string; r: string }[]>`
      SELECT jsonb_typeof(flags) AS t, jsonb_typeof(flags -> 'road_place') AS r FROM resolved_geometry
      WHERE flags ? 'road_place' OR jsonb_typeof(flags) <> 'object'`;
  const first = await placed();
  expect(first.every((x) => x.t === "object" && x.r === "object")).toBe(true);
  // The old form: the whole flags value was a JSON string.
  await db.sql`UPDATE resolved_geometry SET flags = to_jsonb(flags::text) WHERE flags ? 'road_place'`;
  await resolveTown(db.sql, TOWN);
  const again = await placed();
  expect(again.length).toBe(first.length);
  expect(again.every((x) => x.t === "object" && x.r === "object")).toBe(true);
}, 120_000);
