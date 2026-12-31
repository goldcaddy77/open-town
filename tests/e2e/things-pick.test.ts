// The list of the town's things and a pick in the browser name a thing by the same id, for a tree, a pole and a
// fence. The three are an invented layer on the invented town, written here so the test needs no committed data.
// Needs a database and a browser (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projector, type ViewReport } from "@opentown/contracts";
import { type Browser, chromium } from "playwright-core";
import { listThings, type ThingRow } from "../../core/src/publish/corrections";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
/** The invented town's frame origin: positions below are metres east and north of it, in open ground. */
const P = projector({ lon: 174.7805, lat: -41.2905, h_m: 0 });
const lonLat = (e: number, n: number) =>
  P.toLonLat(e, n, 0)
    .slice(0, 2)
    .map((v) => Math.round(v * 1e7) / 1e7);
const TOWN = "zz-qq-testville";

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

const layer = (key: string, kind: string, geometry: string, render: object) => ({
  key,
  title: key,
  entity_kind: kind,
  geometry,
  from: key,
  id: "id",
  fields: {},
  method: "recorded",
  render,
  inspect: { title: key, rows: [] },
});
const collection = (features: object[]) => JSON.stringify({ type: "FeatureCollection", features });

beforeAll(async () => {
  db = await freshDatabase("things_pick");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-things-pick-"));
  work = mkdtempSync(join(tmpdir(), "opentown-things-pick-pack-"));
  const pack = join(work, "zz-pick");
  mkdirSync(join(pack, "data"), { recursive: true });
  const at = (id: string, e: number, n: number) => ({
    type: "Feature",
    properties: { id },
    geometry: { type: "Point", coordinates: lonLat(e, n) },
  });
  writeFileSync(join(pack, "data/trees.geojson"), collection([at("T1", 100, -200)]));
  writeFileSync(join(pack, "data/poles.geojson"), collection([at("P1", 125, -200)]));
  writeFileSync(
    join(pack, "data/fences.geojson"),
    collection([
      {
        type: "Feature",
        properties: { id: "F1" },
        // The ends differ by 0.05 m north to south on purpose: GEOS 3.9.0 cuts an exactly level line to nothing.
        geometry: { type: "LineString", coordinates: [lonLat(96, -174.95), lonLat(104, -175)] },
      },
    ]),
  );
  const source = (key: string) => ({
    key,
    connector: "geojson-file",
    path: `data/${key}.geojson`,
    publisher: "Testville Parks",
    license: "testville-open",
    attribution: "Testville Parks",
  });
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      name: "zz-pick",
      version: "1.0.0",
      kind: "layer",
      title: "A tree, a pole and a fence (invented)",
      applies_to: { towns: "*" },
      licenses: [
        {
          id: "testville-open",
          name: "Testville Open Data (invented)",
          redistribution: "allowed",
          attribution_required: false,
        },
      ],
      sources: [source("trees"), source("poles"), source("fences")],
      attributes: [],
      layers: [
        layer("trees", "tree", "point", { recipe: "tree" }),
        layer("poles", "pole", "point", { recipe: "pole", model: "kit:pole", default_height_m: 9 }),
        layer("fences", "fence", "line", { recipe: "barrier", default_kind: "picket" }),
      ],
    }),
  );
  // The invented town publishes only what its areas cover: one more area covers the three.
  const areaPack = join(work, "zz-pick-area");
  mkdirSync(areaPack, { recursive: true });
  writeFileSync(
    join(areaPack, "pack.json"),
    JSON.stringify({
      name: "zz-pick-area",
      version: "1.0.0",
      kind: "area",
      title: "Pick area (invented)",
      town_id: TOWN,
      areas: [
        { slug: "pick", title: "Pick", select: { layer: "trees", where: {}, buffer_m: 40 }, published: true },
      ],
    }),
  );
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: [...PACKS, pack, areaPack] });
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 240_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

test("an id the list prints is the id a pick gives in the browser, for a tree, a pole and a fence", async () => {
  const listed: ThingRow[] = await listThings(db.sql, TOWN);
  const row = (kind: string) => {
    const found = listed.filter(
      (r) => r.kind === kind && r.present && ["T1", "P1", "F1"].includes(r.stable_key),
    );
    expect(found).toHaveLength(1);
    return found[0]!;
  };
  const page = await browser.newPage({ viewport: { width: 390, height: 640 }, deviceScaleFactor: 1 });
  // Each thing is seen from 14 m straight in front of it, the others out of the view, so nothing stands in its way.
  for (const [kind, layerKey, from] of [
    ["tree", "trees", { e: 100, n: -214 }],
    ["pole", "poles", { e: 125, n: -214 }],
    ["fence", "fences", { e: 100, n: -189 }],
  ] as const) {
    const camera = JSON.stringify({
      position: { ...from, u: 1.6 },
      yaw_deg: 0,
      pitch_deg: 8,
      roll_deg: 0,
      vfov_deg: 60,
    });
    await page.goto(`http://localhost:${server.port}/testville/pick?camera=${encodeURIComponent(camera)}`);
    await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
      timeout: 60_000,
    });
    expect(await page.evaluate(() => window.__opentown?.error)).toBeUndefined();
    const things = (await page.evaluate(() =>
      JSON.parse(JSON.stringify(window.__opentown!.report!())),
    )) as ViewReport;
    const want = row(kind);
    const seen = things.things.find((t) => t.id === want.id);
    // The thing is in front of the camera, and the report names it by the id the list printed.
    expect(
      seen,
      `${kind} ${want.id} is in the view; the view holds ${things.things.map((t) => t.layer).join(",")}`,
    ).toBeDefined();
    // Pick across its box: every pick that lands on this layer names the listed id.
    const ids = await page.evaluate(
      ({ box, layerKey }) => {
        const found = new Set<string>();
        for (let j = 1; j < 12; j++)
          for (let i = 1; i < 12; i++) {
            const r = window.__opentown!.pick!(box.x + (box.w * i) / 12, box.y + (box.h * j) / 12);
            if (r.thing?.layer === layerKey) found.add(r.thing.id);
          }
        return [...found];
      },
      { box: seen!.box, layerKey },
    );
    expect(ids).toEqual([want.id]);
  }
}, 180_000);
