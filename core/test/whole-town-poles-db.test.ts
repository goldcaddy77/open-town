// A wider area beside the first one, resolved again before the publish: the first area's files must not move, poles
// included, and the count check must explain a thing that only a joined duplicate removed. On the invented town, with
// poles written here. Needs a database (OPENTOWN_TEST_DATABASE_URL); the pull request's check runs it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReleaseManifest } from "@opentown/contracts";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { publishTown } from "../src/publish";
import { addsUp, sourceEntities } from "../src/publish/count-check";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const TOWN = "zz-qq-testville";
const hasDb = Boolean(process.env.OPENTOWN_TEST_DATABASE_URL);
let db: TestDb;
let out: string;

/** Two joined poles, one that serves houses inside the area, and one at its edge that serves only the next house out. */
const POLES: [string, number, number][] = [
  ["P1", 174.779, -41.29042],
  ["P2", 174.7793, -41.29042],
  ["P3", 174.78005, -41.29042],
  ["EDGE", 174.78042, -41.2904],
];
const TREES: [string, number, number][] = [
  ["T1", 174.7794, -41.2902],
  ["T2", 174.77941, -41.2902],
];

function writePack(root: string): string {
  const pack = join(root, "zz-poles");
  cpSync(join(ROOT, "tests/fixtures/extra-packs/zz-benches"), pack, { recursive: true });
  const points = (rows: [string, number, number][]) =>
    JSON.stringify({
      type: "FeatureCollection",
      features: rows.map(([id, e, n]) => ({
        type: "Feature",
        properties: { id },
        geometry: { type: "Point", coordinates: [e, n] },
      })),
    });
  writeFileSync(join(pack, "data/poles.geojson"), points(POLES));
  writeFileSync(join(pack, "data/trees.geojson"), points(TREES));
  const source = (key: string) => ({
    key,
    connector: "geojson-file",
    path: `data/${key}.geojson`,
    publisher: "Testville Parks",
    license: "testville-open",
    attribution: "Testville Parks",
  });
  const layer = (key: string, kind: string, render: object) => ({
    key,
    title: key,
    entity_kind: kind,
    geometry: "point",
    from: key,
    id: "id",
    fields: {},
    method: "recorded",
    render,
    inspect: { title: kind, rows: [] },
  });
  const manifest = JSON.parse(readFileSync(join(pack, "pack.json"), "utf8"));
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      ...manifest,
      name: "zz-poles",
      title: "Poles and trees (invented)",
      sources: [source("poles"), source("trees")],
      attributes: [],
      layers: [
        layer("poles", "pole", { recipe: "pole", model: "kit:pole", default_height_m: 9 }),
        layer("trees", "tree", { recipe: "tree" }),
      ],
      settings: { "estimate.wires": { max_gap_m: 30 } },
    }),
  );
  return pack;
}

beforeAll(async () => {
  if (!hasDb) return;
  db = await freshDatabase("whole-town-poles");
  out = mkdtempSync(join(tmpdir(), "opentown-whole-poles-"));
  await syncPacks(db.sql, [
    join(ROOT, "packs/core"),
    join(ROOT, "packs/house-keys"),
    join(ROOT, "tests/fixtures/packs"),
    writePack(out),
  ]);
  await resolveTown(db.sql, TOWN);
}, 120_000);
afterAll(async () => {
  await db?.drop();
  if (out) rmSync(out, { recursive: true, force: true });
});

const manifestOf = () => {
  const live = JSON.parse(readFileSync(join(out, "data/testville/live.json"), "utf8"));
  return ReleaseManifest.parse(JSON.parse(readFileSync(join(out, "data", live.manifest.url), "utf8")));
};
const areaOf = (m: ReturnType<typeof manifestOf>, slug: string) => {
  const area = m.areas.find((x) => x.slug === slug)!;
  return { area, chunks: area.chunks.map((id) => m.chunks.find((c) => c.id === id)) };
};
const spansOf = async (key: string) => {
  const [r] = await db.sql<{ value: Record<string, unknown> }[]>`SELECT r.value FROM resolved r
    JOIN entities e ON e.id = r.entity_id
    WHERE e.town_id = ${TOWN} AND e.kind = 'pole' AND e.stable_key = ${key} AND r.key = 'wire.spans'`;
  return Object.keys(r?.value ?? {});
};

test.skipIf(!hasDb)(
  "adding a wider area and resolving again leaves the first area's files as they were, while the wider one draws the edge pole's drop",
  async () => {
    const store = localStore(out);
    await publishTown(db.sql, TOWN, store);
    const before = areaOf(manifestOf(), "main");
    expect(await spansOf("EDGE")).toEqual([]);

    // The wider area arrives the way a real one does: the town pack's next version, with a second area.
    const town = join(out, "zz-testville");
    cpSync(join(ROOT, "tests/fixtures/packs/zz-testville"), town, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(town, "pack.json"), "utf8"));
    manifest.version = "99.0.0";
    manifest.areas.push({
      slug: "whole",
      title: "Whole town",
      select: { layer: "addresses", where: {}, buffer_m: 0, edge: "town_line", read_cards: false },
      start_camera: { position: { e: 0, n: 0, u: 1.6 }, yaw_deg: 0, pitch_deg: 0, roll_deg: 0, vfov_deg: 60 },
      published: true,
      listed: false,
      default: false,
    });
    writeFileSync(join(town, "pack.json"), JSON.stringify(manifest));
    await syncPacks(db.sql, [
      join(ROOT, "packs/core"),
      join(ROOT, "packs/house-keys"),
      town,
      join(out, "zz-poles"),
    ]);
    await resolveTown(db.sql, TOWN);
    const drops = await spansOf("EDGE");
    expect(drops.length).toBeGreaterThan(0);
    expect(drops.every((k) => k.startsWith("building:"))).toBe(true);

    const second = await publishTown(db.sql, TOWN, store);
    const m = manifestOf();
    const after = areaOf(m, "main");
    expect(after.area).toEqual(before.area);
    expect(after.chunks).toEqual(before.chunks);
    const own = m.areas.find((a) => a.slug === "whole")!.chunks.filter((c) => c.endsWith("@whole"));
    const drawn = own.flatMap((id) =>
      Object.values(m.chunks.find((c) => c.id === id)!.layers).map((l) =>
        readFileSync(join(out, "data", (l as { url: string }).url), "utf8"),
      ),
    );
    expect(drawn.some((f) => f.includes(drops[0]!))).toBe(true);
    for (const c of second.countCheck) expect(addsUp(c), JSON.stringify(c)).toBe(true);
  },
  120_000,
);

test.skipIf(!hasDb)("a thing that only a joined duplicate says is gone is counted as gone", async () => {
  const id = (key: string) =>
    db.sql`(SELECT id FROM entities WHERE town_id = ${TOWN} AND kind = 'tree' AND stable_key = ${key})`;
  await db.sql`UPDATE entities SET suppressed_by = ${id("T1")} WHERE id = ${id("T2")}`;
  // The duplicate says the thing is not there; the survivor's own record says nothing.
  await db.sql`INSERT INTO resolved (entity_id, key, claim_id, value, method, confidence, resolve_run_id)
    SELECT ${id("T2")}, 'thing.present', r.claim_id, 'false'::jsonb, 'seen', 'high', r.resolve_run_id FROM resolved r LIMIT 1`;
  const versions = await db.sql<
    { v: string }[]
  >`SELECT DISTINCT pack_version_id::text AS v FROM coverage_areas WHERE town_id = ${TOWN}`;
  const read = (isBuilding: boolean) =>
    sourceEntities(
      db.sql,
      TOWN,
      "tree",
      "point",
      new Set(),
      new Set(),
      versions.map((r) => r.v),
      isBuilding,
    );
  const t1 = (
    await db.sql<
      { id: string }[]
    >`SELECT id::text AS id FROM entities WHERE town_id = ${TOWN} AND kind = 'tree' AND stable_key = 'T1'`
  )[0]!.id;
  expect((await read(false)).find((r) => r.id === t1)).toMatchObject({ suppressed: false, gone: true });
  expect((await read(true)).find((r) => r.id === t1)).toMatchObject({ gone: false });
});
