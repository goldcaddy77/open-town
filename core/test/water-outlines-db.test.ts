// A water outline is published when it touches the area, whatever square its middle is in, and is filed whole in every
// square it touches; one that does not touch the area is left out. On the invented town, with two lakes written here.
// Needs a database (OPENTOWN_TEST_DATABASE_URL); the pull request's check runs it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, ReleaseManifest } from "@opentown/contracts";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { writeHillPack } from "../../tests/support/hill";
import { publishTown } from "../src/publish";
import { addsUp } from "../src/publish/count-check";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const TOWN = "zz-qq-testville";
const hasDb = Boolean(process.env.OPENTOWN_TEST_DATABASE_URL);
let db: TestDb;
let out: string;

const box = (w: number, s: number, e: number, n: number) => [
  [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ],
];
/** One lake that reaches into the area from the east with its middle past the edge, and one far from it. */
const LAKES: [string, number[][][]][] = [
  ["EDGE-LAKE", box(174.7797, -41.2906, 174.7825, -41.2902)],
  ["FAR-LAKE", box(174.79, -41.2906, 174.7925, -41.2902)],
];

function writePack(root: string): string {
  const pack = join(root, "zz-lakes");
  cpSync(join(ROOT, "tests/fixtures/extra-packs/zz-benches"), pack, { recursive: true });
  writeFileSync(
    join(pack, "data/lakes.geojson"),
    JSON.stringify({
      type: "FeatureCollection",
      features: LAKES.map(([id, coordinates]) => ({
        type: "Feature",
        properties: { id },
        geometry: { type: "Polygon", coordinates },
      })),
    }),
  );
  const manifest = JSON.parse(readFileSync(join(pack, "pack.json"), "utf8"));
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      ...manifest,
      name: "zz-lakes",
      title: "Lakes (invented)",
      sources: [
        {
          key: "lakes",
          connector: "geojson-file",
          path: "data/lakes.geojson",
          publisher: "Testville Parks",
          license: "testville-open",
          attribution: "Testville Parks",
        },
      ],
      attributes: [],
      layers: [
        {
          key: "lakes",
          title: "Lakes",
          entity_kind: "pond",
          geometry: "polygon",
          from: "lakes",
          id: "id",
          fields: {},
          method: "recorded",
          render: { recipe: "surface", look: "water", level: true },
          inspect: { title: "pond", rows: [] },
        },
      ],
    }),
  );
  return pack;
}

beforeAll(async () => {
  if (!hasDb) return;
  db = await freshDatabase("water-outlines");
  out = mkdtempSync(join(tmpdir(), "opentown-water-outlines-"));
  // The water level is worked out from the ground, so the town needs some: an invented hill.
  const hill = join(out, "zz-hill");
  writeHillPack(hill);
  await syncPacks(db.sql, [
    join(ROOT, "packs/core"),
    join(ROOT, "packs/house-keys"),
    join(ROOT, "tests/fixtures/packs"),
    writePack(out),
    hill,
  ]);
  await resolveTown(db.sql, TOWN);
}, 120_000);
afterAll(async () => {
  await db?.drop();
  if (out) rmSync(out, { recursive: true, force: true });
});

test.skipIf(!hasDb)(
  "a lake whose middle is past the area's edge is published whole in every square it touches, and one that does not touch is not",
  async () => {
    const result = await publishTown(db.sql, TOWN, localStore(out), undefined, {
      packDirs: [join(out, "zz-lakes"), join(out, "zz-hill")],
    });
    const live = JSON.parse(readFileSync(join(out, "data/testville/live.json"), "utf8"));
    const m = ReleaseManifest.parse(JSON.parse(readFileSync(join(out, "data", live.manifest.url), "utf8")));
    // Each square that holds a lakes file, and the lakes in it.
    const filed = new Map<string, Chunk["features"]>();
    for (const c of m.chunks) {
      const ref = c.layers.lakes;
      if (ref)
        filed.set(c.id, (JSON.parse(readFileSync(join(out, "data", ref.url), "utf8")) as Chunk).features);
    }
    const squaresOf = (id: string) => [...filed].filter(([, fs]) => fs.some((f) => f.properties._id === id));
    const ids = await db.sql<
      { id: string; stable_key: string }[]
    >`SELECT id::text AS id, stable_key FROM entities
      WHERE town_id = ${TOWN} AND kind = 'pond'`;
    const idOf = (key: string) => ids.find((r) => r.stable_key.toUpperCase().includes(key))?.id ?? "";
    const edgeId = idOf("EDGE-LAKE");
    expect(edgeId).not.toBe("");
    // The far lake may not be stored at all, or stored and left out: either way no square holds it.
    const everyLake = new Set([...filed].flatMap(([, fs]) => fs.map((f) => String(f.properties._id))));
    expect([...everyLake]).toEqual([edgeId]);
    const edge = squaresOf(edgeId);
    // 120 m squares: the lake is about 230 m across.
    expect(edge.length).toBeGreaterThanOrEqual(2);
    // Whole in each square, at one level worked out once.
    const levels = edge.map(
      ([, fs]) => fs.find((f) => f.properties._id === edgeId)!.properties["water.level_m"],
    );
    expect(typeof levels[0]).toBe("number");
    expect(new Set(levels).size).toBe(1);
    // Counted once.
    const lakes = result.countCheck.find((c) => c.layer === "lakes")!;
    expect(lakes.published).toBe(1);
    for (const c of result.countCheck) expect(addsUp(c), JSON.stringify(c)).toBe(true);
  },
  120_000,
);

test.skipIf(!hasDb)(
  "a wider area added later lists every square the lake is filed in, so none of them grows lawn over it",
  async () => {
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
      join(out, "zz-lakes"),
      join(out, "zz-hill"),
    ]);
    await resolveTown(db.sql, TOWN);
    await publishTown(db.sql, TOWN, localStore(out), undefined, {
      packDirs: [join(out, "zz-lakes"), join(out, "zz-hill")],
    });
    const live = JSON.parse(readFileSync(join(out, "data/testville/live.json"), "utf8"));
    const m = ReleaseManifest.parse(JSON.parse(readFileSync(join(out, "data", live.manifest.url), "utf8")));
    const holding = m.chunks
      .filter((c) => c.layers.lakes)
      .map((c) => c.id)
      .sort();
    expect(holding.length).toBeGreaterThanOrEqual(2);
    for (const slug of ["main", "whole"]) {
      const listed = m.areas.find((a) => a.slug === slug)!.chunks;
      for (const id of holding) expect(listed, `${slug} lists ${id}`).toContain(id);
    }
  },
  120_000,
);
