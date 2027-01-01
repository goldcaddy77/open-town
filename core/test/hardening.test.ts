// One test per defect found by the first adversarial review, each failing before its fix.

import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIN_PAGE_FOR_DATA } from "@opentown/contracts";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { runPipeline } from "../src/cli";
import { connectors } from "../src/connectors";
import { assertTestDatabase, connect } from "../src/db";
import { loadPack } from "../src/packs";
import { publishTown } from "../src/publish";
import { resolveTown } from "../src/resolve";
import { pick } from "../src/resolve/pick";
import { localStore } from "../src/store";
import { revokePackVersion, syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const CORE = join(ROOT, "packs/core");
const HOUSE_KEYS = join(ROOT, "packs/house-keys");
const TV = join(ROOT, "tests/fixtures/packs");
const BENCHES = join(ROOT, "tests/fixtures/extra-packs/zz-benches");
const TOWN = "zz-qq-testville";
const dbs: TestDb[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (dbs.length) await dbs.pop()!.drop();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const fresh = async (label: string) => {
  const d = await freshDatabase(label);
  dbs.push(d);
  return d;
};
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), "opentown-hard-"));
  dirs.push(d);
  return d;
};
const dupes = async (db: TestDb) =>
  (
    await db.sql`SELECT count(*)::int AS n FROM (SELECT entity_id, role, pack_version_id FROM geometry_claims
      GROUP BY 1, 2, 3 HAVING count(*) > 1) d`
  )[0]!.n as number;

/** A copy of a pack folder with edits to its manifest. */
function copyPack(from: string, edit: (m: Record<string, unknown>) => void): string {
  const root = scratch();
  const name = from.split("/").at(-1)!;
  cpSync(from, join(root, name), { recursive: true });
  const f = join(root, name, "pack.json");
  const m = JSON.parse(readFileSync(f, "utf8"));
  edit(m);
  writeFileSync(f, JSON.stringify(m));
  return root;
}

test("an ingest that fails part way leaves nothing to duplicate on retry", async () => {
  const db = await fresh("partial");
  const real = connectors["geojson-file"].fetch;
  let failed = false;
  connectors["geojson-file"].fetch = async (s, o) => {
    if (s.key === "streets" && !failed) {
      failed = true;
      throw new Error("injected outage");
    }
    return real(s, o);
  };
  try {
    await expect(syncPacks(db.sql, [CORE, HOUSE_KEYS, TV])).rejects.toThrow(/injected outage/);
    await syncPacks(db.sql, [CORE, HOUSE_KEYS, TV]);
  } finally {
    connectors["geojson-file"].fetch = real;
  }
  expect(await dupes(db)).toBe(0);
  // Buildings only: the town's lots are footprints of their own kind.
  const [g] = await db.sql`SELECT count(*)::int AS n FROM geometry_claims gc
    JOIN entities e ON e.id = gc.entity_id WHERE gc.role = 'footprint' AND e.kind = 'building'`;
  expect(g!.n).toBe(28);
});

test("two syncs at once ingest once", async () => {
  const db = await fresh("concurrent");
  await syncPacks(db.sql, [CORE, HOUSE_KEYS]);
  const other = connect(db.url);
  try {
    const results = await Promise.allSettled([
      syncPacks(db.sql, [CORE, HOUSE_KEYS, TV]),
      syncPacks(other, [CORE, HOUSE_KEYS, TV]),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
  } finally {
    await other.end();
  }
  expect(await dupes(db)).toBe(0);
});

test("a revoked version on disk does not come back on the next sync", async () => {
  const db = await fresh("revoke");
  await syncPacks(db.sql, [CORE, HOUSE_KEYS, TV, BENCHES]);
  const v2 = copyPack(BENCHES, (m) => {
    m.version = "1.0.1";
  });
  await syncPacks(db.sql, [CORE, HOUSE_KEYS, TV, v2]);
  await revokePackVersion(db.sql, "zz-benches", "1.0.1", "test");
  await syncPacks(db.sql, [CORE, HOUSE_KEYS, TV, v2]);
  const [tp] = await db.sql`SELECT v.version, v.status, tp.enabled FROM town_packs tp
    JOIN pack_versions v ON v.id = tp.active_version_id JOIN packs p ON p.id = tp.pack_id WHERE p.name = 'zz-benches'`;
  expect({ ...tp }).toEqual({ version: "1.0.0", status: "active", enabled: true });
  await resolveTown(db.sql, TOWN);
  const [b] = await db.sql`SELECT count(*)::int AS n FROM resolved WHERE key = 'bench.seats'`;
  expect(b!.n).toBe(4);
});

test("a resolve that dies while writing estimates writes them on the next run", async () => {
  const db = await fresh("seeder");
  await syncPacks(db.sql, [CORE, HOUSE_KEYS, TV]);
  await db.sql.unsafe(`CREATE FUNCTION boom() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.method = 'estimated' THEN RAISE EXCEPTION 'injected crash'; END IF; RETURN NEW; END $$`);
  await db.sql.unsafe("CREATE TRIGGER boom BEFORE INSERT ON claims FOR EACH ROW EXECUTE FUNCTION boom()");
  await expect(resolveTown(db.sql, TOWN)).rejects.toThrow(/injected crash/);
  await db.sql.unsafe("DROP TRIGGER boom ON claims");
  await resolveTown(db.sql, TOWN);
  const [r] =
    await db.sql`SELECT count(*)::int AS n FROM resolved WHERE key = 'roof.form' AND method = 'estimated'`;
  expect(r!.n).toBeGreaterThan(20);
});

test("a database URL that names its database in the query is refused", () => {
  expect(() => assertTestDatabase("postgres://h/scratch_test?dbname=postgres")).toThrow(/path instead/);
  expect(() => connect("postgres://h/x_test?database=prod")).toThrow(/path instead/);
});

test("the personal-data gate refuses owner mailing fields and wildcards", () => {
  for (const field of ["OWN_ADDR", "M_City", "GRANTEE", "CreatedBy", "*", "a,b"]) {
    const root = copyPack(join(TV, "zz-testville"), (m) => {
      const layers = m.layers as { fields: Record<string, unknown> }[];
      layers[0]!.fields["building.style"] = { from: field };
      // A query connector, so field names would reach a request.
      const sources = m.sources as { key: string; connector: string; url?: string; path?: string }[];
      const src = sources.find((x) => x.key === "structures")!;
      src.connector = "arcgis-featureserver";
      src.url = "https://example.invalid/FeatureServer/0";
      delete src.path;
    });
    expect(() => loadPack(join(root, "zz-testville"))).toThrow(/personal|identifiers/);
  }
});

test("a pack path cannot leave its folder, but ./ is fine", () => {
  const ok = copyPack(BENCHES, (m) => {
    (m.sources as { path: string }[])[0]!.path = "./data/benches.geojson";
  });
  expect(() => loadPack(join(ok, "zz-benches"))).not.toThrow();
  const root = copyPack(BENCHES, (m) => {
    (m.sources as { path: string }[])[0]!.path = "../outside.geojson";
  });
  expect(() => loadPack(join(root, "zz-benches"))).toThrow(/inside the pack folder/);
});

test("an outline from a source that forbids redistribution is never published", async () => {
  const db = await fresh("forbidden");
  const root = copyPack(BENCHES, (m) => {
    m.name = "zz-closed-benches";
    m.licenses = [{ id: "closed", name: "Closed", redistribution: "forbidden" }];
    (m.sources as { license: string }[])[0]!.license = "closed";
    (m.layers as { key: string; entity_kind: string }[])[0]!.key = "closed-benches";
    (m.layers as { key: string; entity_kind: string }[])[0]!.entity_kind = "closed_bench";
    m.attributes = [];
    (m.layers as { fields: unknown }[])[0]!.fields = {};
  });
  await syncPacks(db.sql, [CORE, HOUSE_KEYS, TV, root]);
  await resolveTown(db.sql, TOWN);
  const out = scratch();
  await publishTown(db.sql, TOWN, localStore(out));
  const live = JSON.parse(readFileSync(join(out, "data/testville/live.json"), "utf8"));
  const m = JSON.parse(readFileSync(join(out, "data", live.manifest.url), "utf8"));
  expect(m.chunks.some((c: { layers: Record<string, unknown> }) => "closed-benches" in c.layers)).toBe(false);
});

test("a corrections pack named before its target still applies on a fresh database", async () => {
  const db = await fresh("order");
  const root = scratch();
  mkdirSync(join(root, "aa-fix"));
  writeFileSync(
    join(root, "aa-fix", "pack.json"),
    JSON.stringify({
      name: "aa-fix",
      version: "1.0.0",
      kind: "corrections",
      title: "A correction",
      applies_to: { towns: [TOWN] },
      precedence: 50,
      claims: [
        { entity: { kind: "bench", stable_key: "B1" }, key: "bench.seats", value: 99, method: "surveyed" },
      ],
    }),
  );
  // Its target lives in a layer pack whose name sorts after it.
  await syncPacks(db.sql, [CORE, HOUSE_KEYS, root, TV, BENCHES]);
  await resolveTown(db.sql, TOWN);
  const [r] = await db.sql`SELECT r.value FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE e.stable_key = 'B1' AND r.key = 'bench.seats'`;
  expect(r!.value).toBe(99);
});

test("unpublishing a town's last area withdraws it instead of failing", async () => {
  const db = await fresh("unpublish");
  const out = scratch();
  process.env.DATABASE_URL = db.url;
  await runPipeline({ packs: [CORE, TV], store: `file://${out}` });
  const hidden = copyPack(join(TV, "zz-testville"), (m) => {
    m.version = "1.0.1";
    (m.areas as { published: boolean }[])[0]!.published = false;
  });
  await runPipeline({ packs: [CORE, hidden], store: `file://${out}` });
  expect(JSON.parse(readFileSync(join(out, "data/testville/live.json"), "utf8"))).toEqual({
    town: "testville",
    withdrawn: true,
    min_page: MIN_PAGE_FOR_DATA,
  });
});

test("equally strong claims resolve the same way whatever their ids", () => {
  const c = (id: string, value: number) => ({
    id,
    value,
    method: "recorded" as const,
    confidence: "medium" as const,
    precedence: 10,
    as_of: null,
    source_key: null,
  });
  expect(pick([c("a", 1920), c("b", 2023)])!.value).toBe(pick([c("b", 1920), c("a", 2023)])!.value);
});

test("append-only tables refuse TRUNCATE", async () => {
  const db = await fresh("truncate");
  await expect(db.sql`TRUNCATE claims CASCADE`).rejects.toThrow(/append-only/);
});
