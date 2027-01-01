// A release against a real database: a private copy leaves the public release, the live pointer, the town's story
// and the file index as they were, and the published files of a source are named as the release wrote them, the
// ones carried by facts derived from it included. Needs OPENTOWN_TEST_DATABASE_URL. One database for the file.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { publishTown } from "../src/publish";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";
import { publishedFilesOf } from "../src/terms";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const TOWN = "zz-qq-testville";
let db: TestDb;
const dirs: string[] = [];
const folder = () => {
  const d = mkdtempSync(join(tmpdir(), "opentown-terms-publish-"));
  dirs.push(d);
  return d;
};

beforeAll(async () => {
  db = await freshDatabase("terms_publish");
  await syncPacks(db.sql, PACKS);
  await resolveTown(db.sql, TOWN);
});
afterAll(async () => {
  await db?.drop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const state = async () => ({
  releases: await db.sql`SELECT id, status FROM releases WHERE town_id = ${TOWN} ORDER BY seq`,
  live: (await db.sql`SELECT live_release_id FROM towns WHERE id = ${TOWN}`)[0],
  events: (await db.sql`SELECT count(*)::int AS n FROM world_events WHERE town_id = ${TOWN}`)[0],
  indexed: (await db.sql`SELECT count(*)::int AS n FROM artifact_entities`)[0],
});

test("a private copy writes its files and changes nothing the public site reads", async () => {
  await publishTown(db.sql, TOWN, localStore(folder()));
  const before = await state();
  const privateOut = folder();
  const r = await publishTown(db.sql, TOWN, localStore(privateOut), undefined, { copy: "private" });
  expect(r.manifestUrl).toContain("blobs/");
  expect(await state()).toEqual(before);
});

test("the published files of a source include those held by facts derived from it, named as written", async () => {
  const files = await publishedFilesOf(db.sql, "zz-testville", "roll");
  expect(files.length).toBeGreaterThan(0);
  for (const f of files) expect(f).toMatch(/^data\/blobs\/[0-9a-f]{64}\.(json|bin)$/);
  // Every file named for a binary kind is a .bin and no manifest or inspect file is.
  const kinds =
    await db.sql`SELECT blob_hash, artifact_kind FROM artifact_entities WHERE artifact_kind IN ('overview', 'past')`;
  for (const k of kinds) expect(files).not.toContain(`data/blobs/${k.blob_hash}.json`);
  expect(await publishedFilesOf(db.sql, "zz-testville", "no-such-source")).toEqual([]);
});

test("every file named for a source is one the release wrote, the files that say where a building stands included", async () => {
  const site = folder();
  await publishTown(db.sql, TOWN, localStore(site));
  const files = await publishedFilesOf(db.sql, "zz-testville", "structures");
  // A `live` file is named both ways, as only one of the two exists; any other kind is named as it was written.
  const live = new Set(
    (await db.sql`SELECT DISTINCT blob_hash FROM artifact_entities WHERE artifact_kind = 'live'`).map(
      (r) => r.blob_hash as string,
    ),
  );
  const named = files.filter((f) => !live.has(/([0-9a-f]{64})/.exec(f)![1]!));
  expect(named.length).toBeGreaterThan(0);
  expect(named.filter((f) => !existsSync(join(site, f)))).toEqual([]);
});
