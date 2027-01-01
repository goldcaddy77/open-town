// A partial publish on Testville: after one house changes, it lists exactly the files a full publish lists, with
// the same bytes in each, and sends only the files the store did not hold. Needs a database
// (OPENTOWN_TEST_DATABASE_URL); the pull request's check runs it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { publishTown } from "../src/publish";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const TOWN = "zz-qq-testville";
const hasDb = Boolean(process.env.OPENTOWN_TEST_DATABASE_URL);
let db: TestDb;
let dir: string;

beforeAll(async () => {
  if (!hasDb) return;
  db = await freshDatabase("partial-publish");
  dir = mkdtempSync(join(tmpdir(), "opentown-partial-"));
  await syncPacks(db.sql, PACKS);
  await resolveTown(db.sql, TOWN);
});
afterAll(async () => {
  await db?.drop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// Two runs on the same data and the same release id and time are the same release, so every file can be compared.
// A private copy records nothing in the database, so the release number and the story's next beat repeat too.
const SAME = {
  copy: "private",
  releaseId: "00000000-0000-4000-8000-000000000001",
  releasedAt: new Date(0),
} as const;
const bytesOf = (store: string, keys: string[]) => keys.map((k) => readFileSync(join(dir, store, k)));

test.skipIf(!hasDb)(
  "after one house changes, a partial publish lists the same files as a full publish, with the same bytes, and sends only the new ones",
  async () => {
    const live = localStore(join(dir, "live"));
    // A plain publish sends everything and records the lookups a later partial one reuses from.
    const first = await publishTown(db.sql, TOWN, live, undefined, SAME);
    expect(first.written).toBe(first.files.length);
    const [{ slug }] = (await db.sql`SELECT slug FROM towns WHERE id = ${TOWN}`) as unknown as [
      { slug: string },
    ];
    expect(existsSync(join(dir, `live/data/${slug}/cache/backdrop.json`))).toBe(true);
    expect(existsSync(join(dir, `live/data/${slug}/cache/rough.json`))).toBe(true);

    // One published building is measured to have a new wall colour, under the town pack's own version.
    const [home] = await db.sql`SELECT e.id, c.pack_version_id AS version FROM entities e
      JOIN claims c ON c.entity_id = e.id JOIN pack_versions v ON v.id = c.pack_version_id
      JOIN packs p ON p.id = v.pack_id
      WHERE e.town_id = ${TOWN} AND e.kind = 'building' AND e.stable_key = 'TV-100' AND p.name = 'zz-testville'
      LIMIT 1`;
    expect(home?.version).toBeDefined();
    await db.sql`INSERT INTO claims (entity_id, key, value, method, pack_version_id, confidence)
      VALUES (${home!.id}, 'wall.color', ${db.sql.json("#123456")}, 'measured', ${home!.version}, 'high')`;
    const again = await resolveTown(db.sql, TOWN);

    // Resolving wrote only the rows whose value changed, and they are that building's alone.
    const written = await db.sql`SELECT entity_id, key FROM resolved WHERE resolve_run_id = ${again.runId}`;
    expect(written.length).toBe(again.written);
    expect(written.length).toBeGreaterThan(0);
    expect(new Set(written.map((r) => r.entity_id))).toEqual(new Set([home!.id]));
    expect(again.removed).toBe(0);
    // Nothing changed since: nothing is written.
    const idle = await resolveTown(db.sql, TOWN);
    expect([idle.written, idle.removed]).toEqual([0, 0]);

    const lines: string[] = [];
    const partial = await publishTown(db.sql, TOWN, live, (m) => lines.push(m), { ...SAME, partial: true });
    // The partial run took files from the store instead of working them out: at least one background and
    // one rough file. (It still matches a full build below, byte for byte.)
    expect(lines.filter((l) => l.includes("background reused")).length).toBeGreaterThan(0);
    const roughTaken = Number(
      lines.find((l) => l.startsWith("step rough files"))?.match(/(\d+) reused/)?.[1],
    );
    expect(roughTaken).toBeGreaterThan(0);
    const full = await publishTown(db.sql, TOWN, localStore(join(dir, "full")), undefined, SAME);

    // The change reached the release, and the partial run sent only what the store did not hold.
    const already = new Set(first.files);
    const fresh = partial.files.filter((f) => !already.has(f));
    expect(fresh.length).toBeGreaterThan(0);
    expect(partial.written).toBe(fresh.length);
    expect(partial.written).toBeLessThan(partial.files.length);
    expect(full.written).toBe(full.files.length);

    // The same files, byte for byte.
    expect(partial.files).toEqual(full.files);
    expect(bytesOf("live", partial.files)).toEqual(bytesOf("full", full.files));
    expect(readFileSync(join(dir, `live/data/${slug}/live.json`))).toEqual(
      readFileSync(join(dir, `full/data/${slug}/live.json`)),
    );
  },
  120_000,
);
