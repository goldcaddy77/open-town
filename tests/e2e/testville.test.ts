// The steel thread end to end on the invented town: an empty database to a served, walkable site,
// a deterministic headless render that matches its golden image, and a second data layer added
// with nothing but a pack folder.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, projector, ReleaseManifest } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { PNG } from "pngjs";
import { connect } from "../../core/src/db";
import { pointInRing } from "../../core/src/estimators/entrances";
import { publishTown } from "../../core/src/publish";
import { resolveTown } from "../../core/src/resolve";
import { localStore } from "../../core/src/store";
import { syncPacks } from "../../core/src/sync";
import { inspectFeature } from "../../engine/src/inspect";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "tests/fixtures/packs")];
const EXTRA = join(ROOT, "tests/fixtures/extra-packs");
const GOLDEN = join(ROOT, "tests/golden/testville-cam1.png");
const CAMERA = readFileSync(join(ROOT, "tests/fixtures/cam1.json"), "utf8");
const TOWN = "zz-qq-testville";

let db: TestDb;
let out: string;
let server: ReturnType<typeof serve>;
let browser: Browser;

beforeAll(async () => {
  db = await freshDatabase("e2e");
  out = mkdtempSync(join(tmpdir(), "opentown-site-"));
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: PACKS });
  server = serve(out, 0);
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  if (out) rmSync(out, { recursive: true, force: true });
});

const base = () => `http://localhost:${server.port}`;
const read = (p: string) => JSON.parse(readFileSync(join(out, p), "utf8"));

async function open(path: string, viewport = { width: 390, height: 640 }): Promise<Page> {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base()}${path}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  const state = await page.evaluate(() => window.__opentown);
  expect(state?.error).toBeUndefined();
  expect(errors).toEqual([]);
  return page;
}

async function render(): Promise<PNG> {
  const page = await open(
    `/testville?render=1&time=2026-01-15T00:00:00Z&camera=${encodeURIComponent(CAMERA)}`,
  );
  const buf = await page.locator("#scene").screenshot();
  await page.close();
  return PNG.sync.read(buf);
}

function meanDiff(a: PNG, b: PNG): number {
  if (a.width !== b.width || a.height !== b.height) return 255;
  let sum = 0;
  for (let i = 0; i < a.data.length; i += 4)
    sum +=
      Math.abs(a.data[i]! - b.data[i]!) +
      Math.abs(a.data[i + 1]! - b.data[i + 1]!) +
      Math.abs(a.data[i + 2]! - b.data[i + 2]!);
  return sum / ((a.data.length / 4) * 3);
}

let first: PNG;

test("an empty database becomes a served site with a valid release", () => {
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  expect(m.town.slug).toBe("testville");
  expect(read("version.json").sha).toMatch(/^[0-9a-f]{7,40}$/);
  expect(readFileSync(join(out, "_headers"), "utf8")).toContain("immutable");
  expect(read("data/towns.json")).toEqual([{ slug: "testville", name: "Testville", region: "QQ" }]);
});

test("the built bundle names no town either", () => {
  const assets = join(out, "assets");
  const js = readdirSync(assets)
    .filter((f) => f.endsWith(".js"))
    .map((f) => readFileSync(join(assets, f), "utf8").toLowerCase());
  for (const name of ["testville", "orchard way", "cambridge", "harvard"])
    for (const text of js) expect(text.includes(name)).toBe(false);
});

test("the headless render is deterministic and matches its golden image", async () => {
  first = await render();
  const second = await render();
  expect(meanDiff(first, second)).toBe(0);
  if (!existsSync(GOLDEN) || process.env.OPENTOWN_UPDATE_GOLDEN === "1")
    writeFileSync(GOLDEN, PNG.sync.write(first));
  const golden = PNG.sync.read(readFileSync(GOLDEN));
  // Software GL differs a little between platforms; a broken scene differs a lot.
  expect(meanDiff(first, golden)).toBeLessThan(6);
  // Not a blank frame: buildings and street, not only sky.
  const colours = new Set<number>();
  for (let i = 0; i < first.data.length; i += 4 * 97)
    colours.add((first.data[i]! >> 4) * 256 + (first.data[i + 1]! >> 4) * 16 + (first.data[i + 2]! >> 4));
  expect(colours.size).toBeGreaterThan(40);
}, 120_000);

test("walking moves along the street and never enters a house", async () => {
  const page = await open("/testville");
  const hold = async (key: string, ms: number) => {
    await page.keyboard.down(key);
    await page.waitForTimeout(ms);
    await page.keyboard.up(key);
  };
  const where = () => page.evaluate(() => window.__opentownWhere!());
  const start = await where();
  // Forward along the street (east) at a walk, then running with Shift: the run covers far more.
  await hold("w", 1500);
  const walked = await where();
  expect(walked[0] - start[0]).toBeGreaterThan(1.5);
  await page.keyboard.down("Shift");
  await hold("w", 1500);
  await page.keyboard.up("Shift");
  const along = await where();
  expect(along[0] - walked[0]).toBeGreaterThan(2 * (walked[0] - start[0]));
  expect(along[0] - start[0]).toBeGreaterThan(8);
  // Sideways (north), toward the houses, for far longer than a front garden is deep. Sampled as it
  // goes: the walker may slide along a wall and round a corner, but is never inside a house.
  await page.keyboard.down("a");
  const samples: [number, number][] = [];
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(150);
    samples.push(await where());
  }
  await page.keyboard.up("a");
  const inside = await page.evaluate(
    (pts) => pts.filter(([e, n]) => window.__opentownInside!(e, n)).length,
    samples,
  );
  expect(inside).toBe(0);
  expect(samples.at(-1)![1] - along[1]).toBeGreaterThan(5);
  await page.close();
}, 60_000);

test("on a phone, tapping each half of a two-family shows that half's home first", async () => {
  // Standing in the street in front of the pair, facing it (north).
  const cam = { position: { e: -30, n: 2, u: 1.6 }, yaw_deg: 0, pitch_deg: 4, roll_deg: 0, vfov_deg: 60 };
  const page = await open(`/testville?camera=${encodeURIComponent(JSON.stringify(cam))}`);
  const tapAt = async (x: number) => {
    // A tap is dropped when the slow software renderer delays its release past the tap limit, so a
    // tap that opened nothing is made again; what it opens is still checked exactly.
    for (let attempt = 0; attempt < 4; attempt++) {
      await page.mouse.click(x, 320);
      const opened = await page
        .waitForFunction(() => !document.getElementById("inspect")!.hidden, null, { timeout: 4000 })
        .then(
          () => true,
          () => false,
        );
      if (opened) break;
    }
    await page.waitForFunction(() => !document.getElementById("inspect")!.hidden, null, { timeout: 1000 });
    const r = await page.evaluate(() => ({
      title: document.getElementById("inspect-title")!.textContent,
      homes: [...document.querySelectorAll("#inspect-homes li strong")].map((e) => e.textContent),
    }));
    await page.click("#inspect .close");
    return r;
  };
  // Numbers rise eastward, so the western (left) half is 11 and the eastern (right) half is 13.
  const left = await tapAt(390 * 0.3);
  const right = await tapAt(390 * 0.7);
  expect(left.title).toBe("11 Orchard Way");
  expect(left.homes).toEqual(["11 Orchard Way", "13 Orchard Way"]);
  expect(right.title).toBe("13 Orchard Way");
  expect(right.homes).toEqual(["13 Orchard Way", "11 Orchard Way"]);
  await page.close();
}, 60_000);

test("every home has an estimated door and a walk to the sidewalk that crosses no building or neighbour's lot", () => {
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  const P = projector(m.frame.origin);
  const local = ([lon, lat]: number[]) => P.toLocal(lon!, lat!, 0).slice(0, 2) as [number, number];
  const feats = m.chunks.flatMap((c) =>
    c.layers.structures ? (read(`data/${c.layers.structures.url}`) as Chunk).features : [],
  );
  const rings = new Map(
    feats.map((f) => {
      const g = f.geometry as { type: string; coordinates: number[][][] | number[][][][] };
      const outer = (
        g.type === "Polygon" ? g.coordinates[0] : (g.coordinates as number[][][][])[0]![0]
      ) as number[][];
      return [f.properties._id, outer.map(local)] as const;
    }),
  );
  const houses = feats.filter((f) => f.properties["structure.kind"] !== "outbuilding");
  expect(houses.length).toBeGreaterThan(0);
  // The lots the town's council records, each a ring in local metres.
  const lots = (
    JSON.parse(
      readFileSync(join(import.meta.dir, "../fixtures/packs/zz-testville/data/lots.geojson"), "utf8"),
    ).features as { geometry: { coordinates: number[][][] } }[]
  ).map((l) => l.geometry.coordinates[0]!.map(local));
  expect(lots.length).toBeGreaterThan(houses.length - 3);
  const mean = (r: [number, number][]): [number, number] => [
    r.reduce((t, q) => t + q[0], 0) / r.length,
    r.reduce((t, q) => t + q[1], 0) / r.length,
  ];
  for (const f of houses) {
    const p = f.properties as Record<string, any>;
    const homes = p.homes?.homes?.length ?? 1;
    expect(p["door.positions"]).toHaveLength(homes);
    expect(p["front_walk.paths"]).toHaveLength(homes);
    expect(p._p["door.positions"][0]).toBe("estimated");
    expect(p._p["front_walk.paths"][0]).toBe("estimated");
    for (const w of p["front_walk.paths"] as { path: number[][]; reaches_sidewalk: boolean }[]) {
      expect(w.reaches_sidewalk).toBe(true);
      const pts = w.path.map(local);
      // A building's own lot is the one it stands in; every other lot is a neighbour's.
      const centre = mean(rings.get(p._id)!);
      const neighbours = lots.filter((l) => !pointInRing(centre, l));
      expect(neighbours.length).toBeGreaterThan(0);
      for (let i = 0; i + 1 < pts.length; i++)
        for (let t = 0; t <= 1; t += 0.05) {
          const a = pts[i]!;
          const b = pts[i + 1]!;
          const x = a[0] + (b[0] - a[0]) * t;
          const y = a[1] + (b[1] - a[1]) * t;
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          // The centre line and both edges of the 1 m strip.
          for (const side of [-0.5, 0, 0.5])
            for (const lot of neighbours)
              expect(
                pointInRing([x - ((b[1] - a[1]) / len) * side, y + ((b[0] - a[0]) / len) * side], lot),
              ).toBe(false);
        }
      for (const [id, ring] of rings) {
        if (id === p._id) continue;
        for (let i = 0; i + 1 < pts.length; i++)
          for (let t = 0; t <= 1; t += 0.05)
            expect(
              pointInRing(
                [
                  pts[i]![0] + (pts[i + 1]![0] - pts[i]![0]) * t,
                  pts[i]![1] + (pts[i + 1]![1] - pts[i]![1]) * t,
                ],
                ring,
              ),
            ).toBe(false);
      }
    }
  }
});

test("tapping a house says its door and walk are estimated", async () => {
  const cam = { position: { e: -140, n: 2, u: 1.6 }, yaw_deg: 0, pitch_deg: 4, roll_deg: 0, vfov_deg: 60 };
  const page = await open(`/testville?camera=${encodeURIComponent(JSON.stringify(cam))}`);
  await page.mouse.click(195, 320);
  await page.waitForFunction(() => !document.getElementById("inspect")!.hidden, null, { timeout: 5000 });
  expect(await page.locator("#inspect").innerText()).toContain("Door and walk are estimated");
  await page.close();
}, 60_000);

test("a single house reads as before: its own address and no homes list", async () => {
  const cam = { position: { e: -140, n: 2, u: 1.6 }, yaw_deg: 0, pitch_deg: 4, roll_deg: 0, vfov_deg: 60 };
  const page = await open(`/testville?camera=${encodeURIComponent(JSON.stringify(cam))}`);
  await page.mouse.click(195, 320);
  await page.waitForFunction(() => !document.getElementById("inspect")!.hidden, null, { timeout: 5000 });
  const r = await page.evaluate(() => ({
    title: document.getElementById("inspect-title")!.textContent,
    homes: document.querySelectorAll("#inspect-homes li").length,
  }));
  expect(r).toEqual({ title: "1 Orchard Way", homes: 0 });
  await page.close();
}, 60_000);

test("a new layer is a pack folder: no code changes, new entities, new pixels, inspectable", async () => {
  const sql = connect(db.url);
  try {
    const r = await syncPacks(sql, [...PACKS, EXTRA]);
    expect(r.installed).toEqual(["zz-benches@1.0.0"]);
    await resolveTown(sql, TOWN);
    await publishTown(sql, TOWN, localStore(out));
  } finally {
    await sql.end();
  }
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  const layer = m.layers.find((l) => l.key === "benches");
  expect(layer?.render?.recipe).toBe("prop");
  const benches = m.chunks.flatMap((c) =>
    c.layers.benches ? (read(`data/${c.layers.benches.url}`) as Chunk).features : [],
  );
  expect(benches.length).toBe(2);
  const info = inspectFeature(m, layer!, benches[0]!);
  expect(info.title).toBe("Bench");
  expect(info.rows.map((x) => x.key)).toEqual(["bench.seats", "bench.material"]);
  const withBenches = await render();
  expect(meanDiff(first, withBenches)).toBeGreaterThan(0);
}, 120_000);
