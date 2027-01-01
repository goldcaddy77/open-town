// One publisher at a time, a live file that did not reach the store, and a hidden home's older files. Needs a
// database (OPENTOWN_TEST_DATABASE_URL); the pull request's check runs it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { lockedRun, lockNames } from "../src/cli";
import { withTownLocks } from "../src/lock";
import { blobHashesFor, recordArtifactEntities } from "../src/privacy/canary";
import { publishTown } from "../src/publish";
import { liveKey, PublishRefused, packsProblems, purgeHiddenFiles, readLive } from "../src/publish/live";
import { resolveTown } from "../src/resolve";
import { localStore, type Store, sha256Of } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const TOWN = "zz-qq-testville";
const hasDb = Boolean(process.env.OPENTOWN_TEST_DATABASE_URL);
let db: TestDb;
let dir: string;

beforeAll(async () => {
  if (!hasDb) return;
  db = await freshDatabase("publish-live");
  dir = mkdtempSync(join(tmpdir(), "opentown-live-"));
  await syncPacks(db.sql, PACKS);
  await resolveTown(db.sql, TOWN);
});
afterAll(async () => {
  await db?.drop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const count = async (table: string, column: string, value: string) =>
  Number(
    (await db.sql.unsafe(`SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1`, [value]))[0]!.n,
  );

test.skipIf(!hasDb)(
  "a second publisher for the same town waits until the first has finished, whether it names the town by slug or id",
  async () => {
    const events: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    const first = lockedRun(db.sql, "testville", async () => {
      events.push("first in");
      entered();
      await held;
      events.push("first out");
    });
    await inside;
    const second = lockedRun(db.sql, TOWN, async () => void events.push("second in"));
    const other = withTownLocks(db.sql, ["another-town"], async () => void events.push("other in"));
    await other;
    expect(events).toEqual(["first in", "other in"]);
    release();
    await Promise.all([first, second]);
    expect(events).toEqual(["first in", "other in", "first out", "second in"]);
  },
);

test.skipIf(!hasDb)(
  "a run always locks something, under the same name on a fresh and a later database",
  async () => {
    expect(await lockNames(db.sql, "testville")).toEqual(["testville"]);
    expect(await lockNames(db.sql, TOWN)).toEqual(["testville"]);
    // A town not made yet is locked under the name given (its slug); a run over every town also takes `*`.
    expect(await lockNames(db.sql, "not-made-yet")).toEqual(["not-made-yet"]);
    expect((await lockNames(db.sql)).at(-1)).toBe("*");
  },
);

test.skipIf(!hasDb)("a lock is free again after the run that held it fails", async () => {
  await expect(withTownLocks(db.sql, [TOWN], async () => Promise.reject(new Error("boom")))).rejects.toThrow(
    "boom",
  );
  await withTownLocks(db.sql, [TOWN], async () => {});
});

test.skipIf(!hasDb)(
  "if the live file cannot be written after the database commits, the next run finishes the job and says so",
  async () => {
    const real = localStore(join(dir, "finish"));
    const failing: Store = {
      ...real,
      put: async (key, bytes, type) => {
        if (key === liveKey("testville")) throw new Error("store went away");
        return real.put(key, bytes, type);
      },
    };
    await expect(publishTown(db.sql, TOWN, failing)).rejects.toThrow("store went away");
    const [row] =
      await db.sql`SELECT r.seq FROM towns t JOIN releases r ON r.id = t.live_release_id WHERE t.id = ${TOWN}`;
    expect(await readLive(real, "testville")).toBeNull();
    const logs: string[] = [];
    const next = await publishTown(db.sql, TOWN, real, (m) => logs.push(m));
    expect(next.finishedSeq).toBe(row!.seq);
    expect(logs.some((m) => m.includes(`release ${row!.seq}`) && m.includes("finished now"))).toBe(true);
    const live = await readLive(real, "testville");
    expect(live && "seq" in live && live.seq).toBe(next.seq);
    expect(live && "min_page" in live && typeof live.min_page).toBe("number");
  },
);

test.skipIf(!hasDb)(
  "a release that is not newer than the live file is refused before the database changes",
  async () => {
    const store = localStore(join(dir, "newer"));
    const first = await publishTown(db.sql, TOWN, store);
    await store.put(
      liveKey("testville"),
      JSON.stringify({ town: "testville", seq: first.seq + 10, manifest: {} }),
      "application/json",
    );
    const before = await count("releases", "town_id", TOWN);
    await expect(publishTown(db.sql, TOWN, store)).rejects.toBeInstanceOf(PublishRefused);
    const after = await count("releases", "town_id", TOWN);
    expect(after).toBe(before);
  },
);

test.skipIf(!hasDb)(
  "a live page older than the files need stops the publish before the database changes",
  async () => {
    const store = localStore(join(dir, "page"));
    const before = await count("releases", "town_id", TOWN);
    await expect(
      publishTown(db.sql, TOWN, store, undefined, { livePage: async () => 0 }),
    ).rejects.toMatchObject({
      why: "page_too_old",
    });
    expect(existsSync(join(dir, "page", liveKey("testville")))).toBe(false);
    const after = await count("releases", "town_id", TOWN);
    expect(after).toBe(before);
  },
);

test.skipIf(!hasDb)(
  "hiding a home takes every older release's files that name it off the store and keeps the private record",
  async () => {
    const store = localStore(join(dir, "hide"));
    await publishTown(db.sql, TOWN, store);
    const [home] = await db.sql<{ id: string }[]>`SELECT e.id FROM entities e
      WHERE e.town_id = ${TOWN} AND e.kind = 'building' AND e.stable_key = 'TV-100'`;
    const named = await db.sql<
      { blob_hash: string }[]
    >`SELECT DISTINCT blob_hash FROM artifact_entities WHERE entity_id = ${home!.id}`;
    expect(named.length).toBeGreaterThan(0);
    for (const n of named)
      expect(
        existsSync(join(dir, "hide/data/blobs", `${n.blob_hash}.json`)) ||
          existsSync(join(dir, "hide/data/blobs", `${n.blob_hash}.bin`)),
      ).toBe(true);
    // The lookups of reusable files sit in the store too, and name the home until it is hidden.
    const lookups = () =>
      readdirSync(join(dir, "hide/data/testville/cache"))
        .map((f) => readFileSync(join(dir, "hide/data/testville/cache", f), "utf8"))
        .join("\n");
    expect(lookups()).toContain(home!.id);
    await db.sql`INSERT INTO entity_restrictions (entity_id, kind, source) VALUES (${home!.id}, 'hidden', 'test')`;
    await publishTown(db.sql, TOWN, store);
    expect(lookups()).not.toContain(home!.id);
    for (const n of named)
      for (const ext of ["json", "bin"])
        expect(existsSync(join(dir, "hide/data/blobs", `${n.blob_hash}.${ext}`))).toBe(false);
    const live = JSON.parse(readFileSync(join(dir, "hide", liveKey("testville")), "utf8"));
    expect(existsSync(join(dir, "hide/data", live.manifest.url))).toBe(true);
    const kept = await count("artifact_entities", "entity_id", home!.id);
    expect(kept).toBeGreaterThan(0);
    // The home is shown again, so the tests after this one start from a town that holds it.
    await db.sql`DELETE FROM entity_restrictions WHERE source = 'test'`;
  },
);

test.skipIf(!hasDb)("a publish writes the town list the page reads when its data lives apart", async () => {
  const store = localStore(join(dir, "list"));
  await publishTown(db.sql, TOWN, store);
  const list = JSON.parse(readFileSync(join(dir, "list/data/towns.json"), "utf8")) as { slug: string }[];
  expect(list.map((t) => t.slug)).toContain("testville");
});

test.skipIf(!hasDb)(
  "a release that lost one of its files before its live file was written is left off and the next publish goes through",
  async () => {
    const real = localStore(join(dir, "wedge"));
    const failing: Store = {
      ...real,
      put: async (key, bytes, type) => {
        if (key === liveKey("testville")) throw new Error("store went away");
        return real.put(key, bytes, type);
      },
    };
    await expect(publishTown(db.sql, TOWN, failing)).rejects.toThrow("store went away");
    const [row] =
      await db.sql`SELECT r.seq, r.manifest_url FROM towns t JOIN releases r ON r.id = t.live_release_id WHERE t.id = ${TOWN}`;
    const manifest = JSON.parse(readFileSync(join(dir, "wedge/data", row!.manifest_url), "utf8")) as {
      chunks: { layers: Record<string, { url: string }> }[];
    };
    const lost = Object.values(manifest.chunks[0]!.layers)[0]!.url;
    rmSync(join(dir, "wedge/data", lost));
    const logs: string[] = [];
    const next = await publishTown(db.sql, TOWN, real, (m) => logs.push(m));
    expect(next.finishedSeq).toBeUndefined();
    expect(next.seq).toBeGreaterThan(row!.seq);
    expect(logs.some((m) => m.includes(`release ${row!.seq}`) && m.includes("cannot be finished"))).toBe(
      true,
    );
    const live = await readLive(real, "testville");
    expect(live && "seq" in live && live.seq).toBe(next.seq);
  },
);

test.skipIf(!hasDb)(
  "a file that names a home only by its key is indexed with the home, so hiding it takes that file off too",
  async () => {
    const store = localStore(join(dir, "keyed"));
    const [home] = await db.sql<{ id: string }[]>`SELECT e.id FROM entities e
      WHERE e.town_id = ${TOWN} AND e.kind = 'building' AND e.stable_key = 'TV-100'`;
    const text = JSON.stringify({ wire: { spans: { "building:TV-100:service_drop": [[0, 0]] } } });
    const hash = sha256Of(text);
    await store.put(`data/blobs/${hash}.json`, text, "application/json");
    await db.sql.begin((tx) =>
      recordArtifactEntities(tx as unknown as typeof db.sql, TOWN, [{ kind: "live", hash, text }], 1),
    );
    expect(await blobHashesFor(db.sql, [home!.id])).toContain(hash);
    await purgeHiddenFiles(db.sql, store, [home!.id], new Set());
    expect(existsSync(join(dir, "keyed/data/blobs", `${hash}.json`))).toBe(false);
    expect(await blobHashesFor(db.sql, [home!.id])).toContain(hash);
  },
);

test.skipIf(!hasDb)(
  "the packs check names a pack that is withdrawn, replaced, switched off or has a manifest that does not parse",
  async () => {
    const [v] = await db.sql<
      { id: string; name: string; version: string; manifest: unknown; pack_id: string }[]
    >`
      SELECT v.id, p.name, v.version, v.manifest, v.pack_id FROM town_packs tp
      JOIN pack_versions v ON v.id = tp.active_version_id JOIN packs p ON p.id = tp.pack_id
      WHERE tp.town_id = ${TOWN} AND tp.enabled LIMIT 1`;
    const one = [{ id: v!.id, name: v!.name, version: v!.version, manifest: v!.manifest }];
    expect(await packsProblems(db.sql, TOWN, one)).toEqual([]);
    expect(await packsProblems(db.sql, TOWN, [])).toEqual(["the release has no pack"]);
    expect((await packsProblems(db.sql, TOWN, [{ ...one[0]!, manifest: {} }])).join()).toContain(
      "does not parse",
    );
    expect((await packsProblems(db.sql, TOWN, [{ ...one[0]!, id: crypto.randomUUID() }])).join()).toContain(
      "is gone",
    );
    await db.sql`UPDATE town_packs SET enabled = false WHERE town_id = ${TOWN} AND pack_id = ${v!.pack_id}`;
    expect((await packsProblems(db.sql, TOWN, one)).join()).toContain("switched off");
    await db.sql`UPDATE town_packs SET enabled = true WHERE town_id = ${TOWN} AND pack_id = ${v!.pack_id}`;
    await db.sql`UPDATE pack_versions SET status = 'revoked' WHERE id = ${v!.id}`;
    expect((await packsProblems(db.sql, TOWN, one)).join()).toContain("withdrawn");
    await db.sql`UPDATE pack_versions SET status = 'installed' WHERE id = ${v!.id}`;
    await db.sql`UPDATE town_packs SET active_version_id = NULL WHERE town_id = ${TOWN} AND pack_id = ${v!.pack_id}`;
    expect((await packsProblems(db.sql, TOWN, one)).join()).toContain("no longer the town's active");
    await db.sql`UPDATE town_packs SET active_version_id = ${v!.id} WHERE town_id = ${TOWN} AND pack_id = ${v!.pack_id}`;
  },
);

test.skipIf(!hasDb)(
  "a pending release whose files are indexed as naming a home hidden since is left off the site",
  async () => {
    const real = localStore(join(dir, "pending-hidden"));
    const failing: Store = {
      ...real,
      put: async (key, bytes, type) => {
        if (key === liveKey("testville")) throw new Error("store went away");
        return real.put(key, bytes, type);
      },
    };
    await expect(publishTown(db.sql, TOWN, failing)).rejects.toThrow("store went away");
    const [row] =
      await db.sql`SELECT r.seq FROM towns t JOIN releases r ON r.id = t.live_release_id WHERE t.id = ${TOWN}`;
    const [home] = await db.sql<{ id: string }[]>`SELECT e.id FROM entities e
      WHERE e.town_id = ${TOWN} AND e.kind = 'building' AND e.stable_key = 'TV-100'`;
    await db.sql`INSERT INTO entity_restrictions (entity_id, kind, source) VALUES (${home!.id}, 'hidden', 'test-pending')`;
    const logs: string[] = [];
    const next = await publishTown(db.sql, TOWN, real, (m) => logs.push(m));
    expect(next.finishedSeq).toBeUndefined();
    expect(next.seq).toBeGreaterThan(row!.seq);
    expect(logs.some((m) => m.includes(`release ${row!.seq}`) && m.includes("left off the site"))).toBe(true);
    await db.sql`DELETE FROM entity_restrictions WHERE source = 'test-pending'`;
  },
);
