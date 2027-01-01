// Four invented houses drawn as overlapping blocks (a two-storey house with a one-storey back room, a cape with two
// dormers, a hip roof with a cross gable and a low ranch), in a row on Testville's north side with their fronts to the
// south: from the street and from above, far (all four) and near (each), in daylight and at night.
// Needs a database and a browser (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, projector, ReleaseManifest } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { readBlocks } from "../../engine/src/house/blocks";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { FAR_STREET } from "../support/far-street";
import { pictureTest, steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [
  join(ROOT, "packs/core"),
  join(ROOT, "packs/house-keys"),
  join(ROOT, "tests/fixtures/packs"),
  join(ROOT, "tests/fixtures/extra-packs/zz-blocks"),
];
/** The middle of each invented house's outline, west to east. All four stand inside the town's published area. */
const HOUSES: Record<string, [number, number]> = {
  ranch: [174.779354, -41.2902869],
  twoStorey: [174.7796166, -41.2902936],
  cape: [174.7798793, -41.2902955],
  hipCross: [174.7801419, -41.290291],
};
type Name = "ranch" | "twoStorey" | "cape" | "hipCross";

let db: TestDb;
let out: string;
let server: ReturnType<typeof serve>;
let browser: Browser;
let local: (lon: number, lat: number) => [number, number];

beforeAll(async () => {
  db = await freshDatabase("house_blocks");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-blocks-"));
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: PACKS });
  const read = (p: string) => JSON.parse(readFileSync(join(out, p), "utf8"));
  const m = ReleaseManifest.parse(read(`data/${read("data/testville/live.json").manifest.url}`));
  const P = projector(m.frame.origin);
  local = (lon, lat) => {
    const [e, n] = P.toLocal(lon, lat, 0);
    return [e, n];
  };
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 240_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  if (out) rmSync(out, { recursive: true, force: true });
}, 60_000);

/** The middle of some of the houses, in local metres. */
function middleOf(names: Name[]): [number, number] {
  const pts = names.map((n) => local(HOUSES[n]![0], HOUSES[n]![1]));
  return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
}

// Walk mode ignores a start height under render=1, so a view from above is lifted after the page opens:
// [height above the ground in metres, pitch in degrees, down negative].
type Lift = [number, number];

async function render(camera: object, light: "light" | "dark", lift?: Lift): Promise<PNG> {
  const page: Page = await browser.newPage({ viewport: { width: 1000, height: 560 }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const q = `render=1&time=2026-01-15T00:00:00Z&light=${light}&camera=${encodeURIComponent(JSON.stringify(camera))}`;
  await page.goto(`http://localhost:${server.port}/testville?${q}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect((await page.evaluate(() => window.__opentown))?.error).toBeUndefined();
  if (lift) await page.evaluate(([u, p]) => window.__opentownLook!(u!, p!), lift);
  expect(errors).toEqual([]);
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

/**
 * From the street, at eye height, looking at the houses: `standoff` metres south of their middle (the road, or its north sidewalk), and
 * `aside` metres west of it, turned to face them. A far view stands well to one side, along the row, so the south
 * side of the street is behind the camera.
 */
const street = (names: Name[], standoff: number, aside = 0) => {
  const [e, n] = middleOf(names);
  const yaw = (Math.atan2(aside, standoff) * 180) / Math.PI;
  return {
    position: { e: e - aside, n: n - standoff, u: 1.6 },
    yaw_deg: yaw,
    pitch_deg: 4,
    roll_deg: 0,
    vfov_deg: 60,
  };
};
/** The far view of the row: see FAR_STREET. */
const farStreet = (names: Name[]) => {
  const [e] = middleOf(names);
  return {
    position: { e: e + FAR_STREET.eastOfMiddleM, n: FAR_STREET.eyeNorthM, u: FAR_STREET.eyeHeightM },
    yaw_deg: FAR_STREET.yaw_deg,
    pitch_deg: FAR_STREET.pitch_deg,
    roll_deg: 0,
    vfov_deg: FAR_STREET.vfov_deg,
  };
};
/** From above: on the road or the front of the lots (never inside a house), looking north at the roofs. */
const above = (names: Name[], standoff: number, pitch: number) => {
  const [e, n] = middleOf(names);
  return {
    position: { e, n: n - standoff, u: 1.6 },
    yaw_deg: 0,
    pitch_deg: pitch,
    roll_deg: 0,
    vfov_deg: 60,
  };
};

test("the release carries the four houses with their blocks and parts, and no block is refused", () => {
  const read = (p: string) => JSON.parse(readFileSync(join(out, "data", p), "utf8"));
  const live = JSON.parse(readFileSync(join(out, "data/testville/live.json"), "utf8"));
  const m = ReleaseManifest.parse(read(live.manifest.url));
  const features = m.chunks
    .flatMap((c) => Object.values(c.layers))
    .flatMap((l) => (read(l.url) as Chunk).features)
    .filter((f) => f.properties["form.blocks"]);
  expect(features).toHaveLength(4);
  type Home = { frame?: { first_floor_m: number } };
  type Part = { part: { kind: string } };
  const rows = features.map((f) => {
    const p = f.properties;
    const house = p.house as { homes: Home[]; parts: Part[]; issues: { code: string }[] };
    const ring = (f.geometry as { coordinates: [number, number][][] }).coordinates[0]!.map(([lon, lat]) =>
      local(lon!, lat!),
    );
    const toLocal = (lon: number, lat: number) => local(lon, lat);
    const read = readBlocks(p["form.blocks"], toLocal, ring);
    return {
      eaveM:
        Math.round(
          ((p["height.eave_elevation_m"] as number) - (p["height.base_elevation_m"] as number)) * 100,
        ) / 100,
      floorM: house.homes[0]?.frame?.first_floor_m,
      dormers: house.parts.filter((x) => x.part.kind === "dormer").length,
      doors: house.parts.filter((x) => x.part.kind === "door").length,
      refused: [...read.issues, ...house.issues].map((i) => i.code),
    };
  });
  // The pack's surveyed base, eave and top, taken together, beat the town's measured ones: eave over base is what the pack says.
  expect(rows.map((r) => r.eaveM).sort()).toEqual([2.5, 2.5, 3.2, 5.2]);
  // No block is refused, by the page's reading or by the estimator.
  expect(rows.flatMap((r) => r.refused).filter((c) => c.startsWith("block_"))).toEqual([]);
  // The two houses under 2.8 m of eave stand lower on the ground; the cape has its two dormers; every house has a door.
  for (const r of rows.filter((r) => r.eaveM < 2.8)) expect(r.floorM).toBeLessThanOrEqual(0.3);
  expect(rows.map((r) => r.dormers).sort()).toEqual([0, 0, 0, 2]);
  for (const r of rows) expect(r.doors).toBeGreaterThan(0);
}, 60_000);

// The far view stands just north of the sidewalk, east of the row, looking west-northwest along it with a narrow lens: the
// four houses are in the frame, every neighbour stands behind them, and no road surface is in it
// (tests/guards/far-street.test.ts holds the numbers).
const ALL: Name[] = ["ranch", "twoStorey", "cape", "hipCross"];
// Far: all four together, from the road along the row and from above, in both lights.
pictureTest("house-blocks-street-far-light.png", () => render(farStreet(ALL), "light"));
pictureTest("house-blocks-street-far-dark.png", () => render(farStreet(ALL), "dark"));
pictureTest("house-blocks-above-far-light.png", () => render(above(ALL, 24, -55), "light", [40, -55]));
pictureTest("house-blocks-above-far-dark.png", () => render(above(ALL, 24, -55), "dark", [40, -55]));
// Near: each house alone, from the street in daylight and from above at night.
const FILE: Record<Name, string> = {
  ranch: "ranch",
  twoStorey: "two-storey",
  cape: "cape",
  hipCross: "hip-cross",
};
for (const name of ALL) {
  pictureTest(`house-blocks-street-near-${FILE[name]}-light.png`, () => render(street([name], 22), "light"));
  pictureTest(`house-blocks-above-near-${FILE[name]}-dark.png`, () =>
    render(above([name], 16, -45), "dark", [16, -45]),
  );
}
