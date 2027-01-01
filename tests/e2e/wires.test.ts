// Overhead wires on the invented street: poles on its south side, joined by the estimated power and communication
// spans, seen from walking height and from above. Each wire is drawn thin and dark gray. Needs a database and a
// browser (the pull request's check has both).
import { afterAll, beforeAll, expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projector } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { HILL_ORIGIN, writeHillPack } from "../support/hill";
import { pictureTest, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const frame = projector(HILL_ORIGIN);
const lonLat = (e: number, n: number): [number, number] =>
  frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const camera = (e: number, n: number, u: number, pitch: number) =>
  JSON.stringify({ position: { e, n, u }, yaw_deg: 90, pitch_deg: pitch, roll_deg: 0, vfov_deg: 60 });
/** Walking height on the road's south side looking east, and from 40 m up looking down. */
const WALK = camera(-150, -2, 1.6, 8);
const ABOVE = camera(-80, -6, 1.6, -80);
const UP = { u: 40, pitch: -80 };
/** The poles stand 25 m apart along the road's south side (the road runs east along n = 0). */
const POLES = [-120, -95, -70, -45, -20].map((e, i) => ({ id: `P${i}`, e, n: -6 }));

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

beforeAll(async () => {
  db = await freshDatabase("wires");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-wires-"));
  work = mkdtempSync(join(tmpdir(), "opentown-wires-pack-"));
  writeHillPack(join(work, "zz-hill"));
  const pack = join(work, "zz-wires");
  mkdirSync(join(pack, "data"), { recursive: true });
  writeFileSync(
    join(pack, "data/poles.geojson"),
    JSON.stringify({
      type: "FeatureCollection",
      features: POLES.map((p) => ({
        type: "Feature",
        properties: { id: p.id, use: "utility", height: 9 },
        geometry: { type: "Point", coordinates: lonLat(p.e, p.n) },
      })),
    }),
  );
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      name: "zz-wires",
      version: "1.0.0",
      kind: "layer",
      title: "Poles on an invented street",
      applies_to: { towns: "*" },
      licenses: [
        {
          id: "testville-open",
          name: "Testville Open Data (invented)",
          redistribution: "allowed",
          attribution_required: false,
        },
      ],
      sources: [
        {
          key: "poles",
          connector: "geojson-file",
          path: "data/poles.geojson",
          publisher: "Testville Works",
          license: "testville-open",
          attribution: "Testville Works",
        },
      ],
      attributes: [],
      layers: [
        {
          key: "poles",
          title: "Poles",
          entity_kind: "pole",
          geometry: "point",
          from: "poles",
          id: "id",
          fields: { "pole.height_m": { from: "height" }, "pole.kind": { from: "use" } },
          method: "recorded",
          render: { recipe: "pole", model: "kit:pole", default_height_m: 9 },
          inspect: { title: "Pole", rows: [] },
        },
      ],
    }),
  );
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: [...PACKS, join(work, "zz-hill"), pack] });
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 240_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

async function render(cam: string, lift?: { u: number; pitch: number }): Promise<PNG> {
  const page: Page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const q = `render=1&time=2026-01-15T00:00:00Z&light=light&camera=${encodeURIComponent(cam)}`;
  await page.goto(`http://localhost:${server.port}/testville?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  expect(errors).toEqual([]);
  if (lift) await page.evaluate(([h, p]) => window.__opentownLook!(h!, p!), [lift.u, lift.pitch]);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

pictureTest("wires-walking.png", () => render(WALK));
pictureTest("wires-above.png", () => render(ABOVE, UP));
