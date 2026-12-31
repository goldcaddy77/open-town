// The terms gate against a real database: a license id keeps its terms, a pack that asks for share-alike is held,
// a database with no packs stored yet loads incomplete cards and lists them, and a database with packs refuses a
// new source whose card is not full. Needs OPENTOWN_TEST_DATABASE_URL.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { installPack } from "../src/install";
import { loadPack } from "../src/packs";
import { syncPacks } from "../src/sync";

const BENCHES = join(import.meta.dir, "../../tests/fixtures/extra-packs/zz-benches");
const dbs: TestDb[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (dbs.length) await dbs.pop()!.drop();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** A copy of the benches pack, edited, in a folder of its own. */
type Edit = {
  name: string;
  licenses: Record<string, unknown>[];
  attributes: unknown[];
  layers: unknown[];
  sources: Record<string, unknown>[];
};
function benches(edit: (m: Edit) => void): string {
  const root = mkdtempSync(join(tmpdir(), "opentown-terms-"));
  dirs.push(root);
  cpSync(BENCHES, join(root, "pack"), { recursive: true });
  const f = join(root, "pack/pack.json");
  const m = JSON.parse(readFileSync(f, "utf8"));
  edit(m);
  writeFileSync(f, JSON.stringify(m));
  return root;
}

test("a pack cannot change the terms of a license id already stored", async () => {
  const db = await freshDatabase("terms");
  dbs.push(db);
  await installPack(db.sql, loadPack(BENCHES));
  const other = benches((m) => {
    m.name = "zz-benches-again";
    m.licenses[0]!.redistribution = "forbidden";
    m.attributes = [];
    m.layers = [];
  });
  await expect(installPack(db.sql, loadPack(join(other, "pack")))).rejects.toThrow(
    /license testville-open is already stored with other terms \(redistribution allowed to forbidden\)/,
  );
  // The same terms under a changed name or link are no change of terms.
  const same = benches((m) => {
    m.name = "zz-benches-again";
    m.licenses[0]!.name = "Testville Open Data, second printing (invented)";
    m.attributes = [];
    m.layers = [];
  });
  expect((await installPack(db.sql, loadPack(join(same, "pack")))).created).toBe(true);
});

test("a pack that asks for share-alike is listed and left out, not crashed on", async () => {
  const db = await freshDatabase("terms_sa");
  dbs.push(db);
  const root = benches((m) => {
    m.licenses[0]!.share_alike = true;
  });
  const r = await syncPacks(db.sql, [root]);
  expect(r.installed).toEqual([]);
  expect(r.heldForTerms).toHaveLength(1);
  expect(r.heldForTerms[0]!.reason).toContain("share_alike_reviewed");
  const [row] = await db.sql`SELECT count(*)::int AS n FROM packs`;
  expect(row!.n).toBe(0);
});

test("incomplete cards load into a database with no packs and are listed; a new one is refused once packs are stored", async () => {
  const db = await freshDatabase("terms_cards");
  dbs.push(db);
  const unfinished = benches((m) => {
    delete m.sources[0]!.title;
    delete m.sources[0]!.no_link_reason;
  });
  const first = await syncPacks(db.sql, [unfinished]);
  expect(first.installed).toEqual(["zz-benches@1.0.0"]);
  expect(first.incompleteCards).toEqual([
    { pack: "zz-benches", source: "benches", gaps: expect.arrayContaining(["it has no title"]) },
  ]);
  // Listed again, still not refused: the source is already stored.
  expect((await syncPacks(db.sql, [unfinished])).incompleteCards).toHaveLength(1);
  const next = benches((m) => {
    m.name = "zz-benches-next";
    delete m.sources[0]!.title;
  });
  await expect(syncPacks(db.sql, [unfinished, next])).rejects.toThrow(
    /zz-benches-next\/benches: it has no title/,
  );
});
