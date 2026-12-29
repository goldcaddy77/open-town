// Defects the review of CAD-3256 found in building labels and homes, one test each.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { ingestPackForTown } from "../src/ingest";
import { attachWidePack, installPack } from "../src/install";
import { discoverPacks, installOrder } from "../src/packs";
import { publishTown } from "../src/publish";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const CORE = join(ROOT, "packs/core");
const HOUSE_KEYS = join(ROOT, "packs/house-keys");
const TV = join(ROOT, "tests/fixtures/packs");
const TOWN = "zz-qq-testville";
const dbs: TestDb[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (dbs.length) await dbs.pop()!.drop();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), "opentown-homes-"));
  dirs.push(d);
  return d;
};
const label = async (db: TestDb, key: string) =>
  (
    await db.sql`SELECT r.value #>> '{}' AS v, r.method FROM resolved r JOIN entities e ON e.id = r.entity_id
      WHERE e.kind = 'building' AND r.key = 'address.label' AND r.value #>> '{}' LIKE ${`${key}%`}`
  )[0];

test("a resolve that ran before linking re-derives once the links exist", async () => {
  const db = await freshDatabase("homes_links");
  dbs.push(db);
  // Install and ingest, but stop before linking, as a sync that died part way would.
  const packs = installOrder(discoverPacks([CORE, TV]));
  for (const p of packs) {
    const r = await installPack(db.sql, p);
    if (p.manifest.applies_to) await attachWidePack(db.sql, r, p.manifest);
  }
  const tv = packs.find((p) => p.manifest.name === "zz-testville")!;
  const [v] =
    await db.sql`SELECT v.id FROM pack_versions v JOIN packs p ON p.id = v.pack_id WHERE p.name = 'zz-testville'`;
  await ingestPackForTown({
    sql: db.sql,
    townId: TOWN,
    versionId: v!.id,
    manifest: tv.manifest,
    packDir: tv.dir,
  });
  await resolveTown(db.sql, TOWN);
  expect((await label(db, "11 "))!.method).toBe("reported");
  // The retried sync links; the next resolve must see it.
  await syncPacks(db.sql, [CORE, HOUSE_KEYS, TV]);
  await resolveTown(db.sql, TOWN);
  expect(await label(db, "11-13")).toEqual({ v: "11-13 ORCHARD WAY", method: "recorded" });
}, 60_000);

test("homes never publish values from a source whose licence forbids redistribution", async () => {
  const db = await freshDatabase("homes_licence");
  dbs.push(db);
  const root = scratch();
  cpSync(join(TV, "zz-testville"), join(root, "zz-testville"), { recursive: true });
  const f = join(root, "zz-testville", "pack.json");
  const m = JSON.parse(readFileSync(f, "utf8"));
  m.licenses.push({ id: "roll-closed", name: "Closed roll", redistribution: "forbidden" });
  m.sources.find((s: { key: string }) => s.key === "roll").license = "roll-closed";
  writeFileSync(f, JSON.stringify(m));
  await syncPacks(db.sql, [CORE, HOUSE_KEYS, root]);
  await resolveTown(db.sql, TOWN);
  const out = scratch();
  await publishTown(db.sql, TOWN, localStore(out));
  const text = readdirSync(join(out, "data", "blobs"))
    .map((b) => readFileSync(join(out, "data", "blobs", b), "utf8"))
    .join("\n");
  for (const word of ["Semi", "Flat", "Detached"]) expect(text.includes(word)).toBe(false);
  // The pair is still two homes, from its address point alone.
  expect(text).toContain("11-13 ORCHARD WAY");
}, 60_000);

/** A separate address pack with one point, so its versions change without the buildings'. */
function pointPack(version: string, at: [number, number]): string {
  const root = scratch();
  const dir = join(root, "zz-tv-points");
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(
    join(dir, "data", "p.geojson"),
    JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { pid: "P-15", no: "15-17", full: "15-17 ORCHARD WAY", road: "ORCHARD WAY" },
          geometry: { type: "Point", coordinates: at },
        },
      ],
    }),
  );
  writeFileSync(
    join(dir, "pack.json"),
    JSON.stringify({
      name: "zz-tv-points",
      version,
      kind: "layer",
      title: "More Testville points",
      applies_to: { towns: [TOWN] },
      precedence: 20,
      licenses: [{ id: "tvp", name: "Invented", redistribution: "allowed" }],
      sources: [
        {
          key: "p",
          connector: "geojson-file",
          path: "data/p.geojson",
          publisher: "T",
          license: "tvp",
          attribution: "T",
        },
      ],
      layers: [
        {
          key: "more-addresses",
          entity_kind: "address",
          geometry: "point",
          from: "p",
          id: "pid",
          fields: {
            "address.number": { from: "no", leading_number: true },
            "address.number_label": { from: "no" },
            "address.label": { from: "full" },
            "address.street": { from: "road" },
          },
          method: "recorded",
        },
      ],
    }),
  );
  return root;
}

test("an address point corrected out of a building stops counting there", async () => {
  const db = await freshDatabase("homes_moved");
  dbs.push(db);
  // First inside house 15, then corrected to the middle of the street.
  await syncPacks(db.sql, [CORE, HOUSE_KEYS, TV, pointPack("1.0.0", [174.7806671, -41.2902893])]);
  await resolveTown(db.sql, TOWN);
  expect((await label(db, "15"))!.v).toBe("15-17 ORCHARD WAY");
  await syncPacks(db.sql, [CORE, HOUSE_KEYS, TV, pointPack("1.0.1", [174.7806671, -41.2905])]);
  await resolveTown(db.sql, TOWN);
  expect(await label(db, "15")).toEqual({ v: "15 ORCHARD WAY", method: "reported" });
}, 60_000);
