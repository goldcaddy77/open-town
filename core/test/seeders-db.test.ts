// Key packs reach a town that never lists them, and only the two seeders are seeder output.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { resolveTown, townSettings } from "../src/resolve";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const CORE = join(ROOT, "packs/core");
const KEYS = join(ROOT, "packs/street-keys");
const HOUSE = join(ROOT, "packs/house-keys");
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

async function expectKeySettings(db: TestDb) {
  const s = await townSettings(db.sql, TOWN);
  // From the core pack and the key pack, neither listed by the town.
  expect(s["walk.speed_mps"]).toBe(2.2);
  expect(s["tree.default_habit"]).toBe("round");
  expect(s["tree.habit_table"]).toEqual({});
  // The town's own settings still win over the core defaults.
  expect(s["publish.chunk_size_m"]).toBe(120);
  expect(Array.isArray(s["estimate.palette"]) && (s["estimate.palette"] as unknown[]).length).toBe(3);
}

test("a setting in a key pack is read for a town that never lists it", async () => {
  const db = await fresh("keys_after");
  await syncPacks(db.sql, [CORE, KEYS, HOUSE, TV]);
  await expectKeySettings(db);
});

test("the house key pack attaches to a town that never lists it", async () => {
  const db = await fresh("house_keys");
  await syncPacks(db.sql, [CORE, KEYS, HOUSE, TV]);
  const rows = await db.sql`SELECT p.name FROM town_packs tp JOIN packs p ON p.id = tp.pack_id
    JOIN towns t ON t.id = tp.town_id WHERE t.id = ${TOWN}`;
  const names = rows.map((r) => r.name);
  expect(names).toContain("house-keys");
  expect(names).toContain("street-keys");
});

test("a key pack synced after the town exists still reaches it", async () => {
  const db = await fresh("keys_before");
  await syncPacks(db.sql, [CORE, TV]);
  await syncPacks(db.sql, [CORE, KEYS, HOUSE, TV]);
  await expectKeySettings(db);
});

test("a pack named core-* that is not a seeder keeps its claims", async () => {
  const db = await fresh("core_claims");
  await syncPacks(db.sql, [CORE, KEYS, HOUSE, TV, BENCHES]);
  const root = mkdtempSync(join(tmpdir(), "opentown-seeders-"));
  dirs.push(root);
  mkdirSync(join(root, "core-extras"));
  writeFileSync(
    join(root, "core-extras", "pack.json"),
    JSON.stringify({
      name: "core-extras",
      version: "1.0.0",
      kind: "core",
      title: "A core pack that carries a claim",
      applies_to: { towns: [TOWN] },
      claims: [
        {
          entity: { kind: "building", stable_key: "TV-100" },
          key: "wall.color",
          value: "#123456",
          method: "surveyed",
        },
      ],
    }),
  );
  await syncPacks(db.sql, [CORE, KEYS, HOUSE, TV, BENCHES, root]);
  await resolveTown(db.sql, TOWN);
  const [r] = await db.sql`SELECT r.value FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE e.stable_key = 'TV-100' AND r.key = 'wall.color'`;
  expect(r!.value).toBe("#123456");
  // The seeder pass saw the claim, so the estimates did not pick a colour for that building.
  const [n] = await db.sql`SELECT count(*)::int AS n FROM claims c JOIN entities e ON e.id = c.entity_id
    JOIN pack_versions v ON v.id = c.pack_version_id JOIN packs p ON p.id = v.pack_id
    WHERE e.stable_key = 'TV-100' AND c.key = 'wall.color' AND p.name = 'core-estimates'`;
  expect(n!.n).toBe(0);
});
