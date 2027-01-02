// The mode switcher in a real page on a streamed town at 390 x 669, with two invented modes (tests/fixtures/modes):
// `hover` can be used anywhere, `pier` only within reach of a start point the town lists, and the town also lists
// `ghost`, which this build lacks. Both are listed at the start point and only the first elsewhere; picking the first
// starts it where the walker stands, the other starts at the start point, the person comes back to walking, and
// `?go=<mode>` opens in one. The keys of the switcher never reach the mode under it, it covers none of the controls
// around it (Time-lapse, the round map, the saved places list), and it answers a touch. Needs a database and a browser
// (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projector } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { HILL_ORIGIN } from "../support/hill";
import { steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const CAM = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/cam1.json"), "utf8"));
/** The start point of `pier`: where the walker opens at. The other page opens 40 m south of it, out of reach. */
const DOCK = { e: CAM.position.e as number, n: CAM.position.n as number };
const frame = projector(HILL_ORIGIN);
const camera = (n: number) =>
  encodeURIComponent(JSON.stringify({ ...CAM, position: { ...CAM.position, n } }));

let db: TestDb;
let out: string;
let work: string;
let server: ReturnType<typeof serve>;
let browser: Browser;
let base: string;

beforeAll(async () => {
  db = await freshDatabase("mode_switcher");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-mode-switcher-"));
  work = mkdtempSync(join(tmpdir(), "opentown-mode-switcher-packs-"));
  // The invented town, listing the two invented modes and one this build does not have.
  const town = join(work, "zz-testville");
  cpSync(join(ROOT, "tests/fixtures/packs/zz-testville"), town, { recursive: true });
  const pack = JSON.parse(readFileSync(join(town, "pack.json"), "utf8"));
  pack.town.features = ["walk", "hover", "pier", "ghost", "minimap"];
  writeFileSync(join(town, "pack.json"), JSON.stringify(pack));
  // Squares of 200 m, as a real town has, and the start point of `pier`.
  const [lon, lat] = frame.toLonLat(DOCK.e, DOCK.n, 0);
  const extra = join(work, "zz-mode-settings");
  mkdirSync(extra);
  writeFileSync(
    join(extra, "pack.json"),
    JSON.stringify({
      name: "zz-mode-settings",
      version: "1.0.0",
      kind: "layer",
      title: "Squares of 200 m and a start point (invented)",
      applies_to: { towns: "*" },
      precedence: 200,
      settings: { "publish.chunk_size_m": 200, "pier.start_points": [{ lon, lat, yaw_deg: 0 }] },
    }),
  );
  process.env.DATABASE_URL = db.url;
  await buildSite({
    out,
    packs: [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), town, extra],
    viteEnv: { VITE_TEST_MODES: "1" },
  });
  server = serve(out, 0);
  base = `http://localhost:${server.port}`;
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 300_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  for (const d of [out, work]) if (d) rmSync(d, { recursive: true, force: true });
}, 60_000);

/** A phone, streamed, standing at `n` (the start point is at DOCK.n). */
async function open(n: number, more = "", saved = false): Promise<{ page: Page; errors: string[] }> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 669 },
    deviceScaleFactor: 1,
    hasTouch: true,
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  if (saved)
    await page.addInitScript(
      (l) => localStorage.setItem("opentown.saved-places.testville", JSON.stringify(l)),
      {
        places: [{ id: "a", name: "A saved place", camera: CAM, view: "street" }],
        openId: null,
      },
    );
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  await page.goto(`${base}/testville?stream_over=1&camera=${camera(n)}&exact=1&light=light${more}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 120_000,
  });
  expect(await page.evaluate(() => window.__opentown?.error)).toBeUndefined();
  // Really streamed: the town's tile files are read only then.
  expect(requests.some((u) => new URL(u).pathname.endsWith(".bin"))).toBe(true);
  return { page, errors };
}

const label = (page: Page) => page.locator("#mode-open").getAttribute("aria-label");
const names = (page: Page) =>
  page.locator("#mode-menu button").evaluateAll((b) => b.map((x) => x.getAttribute("aria-label")));
const hint = (page: Page) => page.locator("#hint").textContent();
/** Waits for a few drawn frames, so a key held or pressed has reached whatever reads it every frame. */
const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        let left = 20;
        const tick = () => (--left > 0 ? requestAnimationFrame(tick) : done());
        requestAnimationFrame(tick);
      }),
  );
const where = (page: Page) => page.evaluate(() => window.__opentownWhere!());

/** The boxes of the switcher, its open row and every control round it, as they lie now. */
function overlaps(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const box = (e: Element | null) => {
      if (!e || (e as HTMLElement).hidden || getComputedStyle(e).display === "none") return null;
      const b = e.getBoundingClientRect();
      return b.width ? { l: b.left, r: b.right, t: b.top, b: b.bottom } : null;
    };
    const timeLapse = [...document.querySelectorAll("button")].find((b) => b.textContent === "Time-lapse");
    const mine: [string, Element | null][] = [
      ["switcher", document.getElementById("mode-open")],
      ["row", document.getElementById("mode-menu")],
    ];
    const others: [string, Element | null][] = [
      ["Time-lapse", timeLapse ?? null],
      ...["place-open", "credits-open", "stick", "round-map", "view-switch", "action"].map(
        (id): [string, Element | null] => [id, document.getElementById(id)],
      ),
    ];
    const hits: string[] = [];
    for (const [a, ae] of mine)
      for (const [b, be] of others) {
        const x = box(ae);
        const y = box(be);
        if (x && y && x.l < y.r && x.r > y.l && x.t < y.b && x.b > y.t) hits.push(`${a} covers ${b}`);
      }
    return hits;
  });
}

/** The pressed and the unpressed icon of the open row: colours of the button and of its drawing. */
const looks = (page: Page) =>
  page.evaluate(() => {
    const of = (pressed: string) => {
      const b = document.querySelector(`#mode-menu button[aria-pressed="${pressed}"]`)!;
      return { back: getComputedStyle(b).backgroundColor, icon: getComputedStyle(b).color };
    };
    return { pressed: of("true"), plain: of("false") };
  });

test("away from the start point only the mode usable anywhere is listed, it starts where the walker stands, and the keys and boxes hold", async () => {
  const { page, errors } = await open(DOCK.n - 40);
  const opener = page.locator("#mode-open");
  await opener.waitFor({ state: "visible", timeout: 60_000 });
  expect(await label(page)).toBe("Way of getting around: Walk");
  // Time-lapse is on every streamed page, and the switcher stands to the right of it.
  const timeLapse = page.getByRole("button", { name: "Time-lapse", exact: true });
  await timeLapse.waitFor({ timeout: 60_000 });
  expect(await overlaps(page)).toEqual([]);
  // One tap by touch opens the row: Walk and Hover only (`pier` needs its start point, `ghost` is not built).
  await opener.tap();
  expect(await names(page)).toEqual(["Walk", "Hover"]);
  expect(await overlaps(page)).toEqual([]);
  expect(await timeLapse.isHidden()).toBe(true);
  // Light and dark differ only in colour: the pressed icon stands out from the others in both.
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const { pressed, plain } = await looks(page);
    expect(pressed.back).not.toBe(plain.back);
    expect(pressed.icon).not.toBe(plain.icon);
    expect(pressed.icon).not.toBe(pressed.back);
  }
  // Hover starts with no start point: where the walker stands.
  const [e, n] = await where(page);
  await page.locator("#mode-menu button[data-mode=hover]").tap();
  await page.waitForFunction(() => document.getElementById("hint")?.textContent?.startsWith("Hover at"));
  expect(await hint(page)).toBe(`Hover at ${Math.round(e)},${Math.round(n)}`);
  expect(await label(page)).toBe("Way of getting around: Hover");
  expect(await timeLapse.isVisible()).toBe(true);
  // Escape in the open row only closes the row: the mode stays, although it leaves on Escape of its own.
  await opener.focus();
  await page.keyboard.press("Enter");
  await page.locator("#mode-menu").waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await page.locator("#mode-menu").waitFor({ state: "hidden" });
  await frames(page);
  expect(await label(page)).toBe("Way of getting around: Hover");
  expect(await hint(page)).toBe(`Hover at ${Math.round(e)},${Math.round(n)}`);
  // The person in the row puts the walker back on their feet.
  await opener.tap();
  await page.locator("#mode-menu button[data-mode=walk]").tap();
  await page.waitForFunction(() => !document.getElementById("hint")?.textContent?.startsWith("Hover at"));
  expect(await label(page)).toBe("Way of getting around: Walk");
  expect(errors).toEqual([]);
  await page.context().close();
}, 240_000);

test("at the start point both modes are listed, one starts at the start point after the other without its own way out, and the arrows only move in the row", async () => {
  const { page, errors } = await open(DOCK.n, "", true);
  const opener = page.locator("#mode-open");
  await opener.waitFor({ state: "visible", timeout: 60_000 });
  await opener.focus();
  await page.keyboard.press("Enter");
  expect(await names(page)).toEqual(["Walk", "Hover", "Pier"]);
  expect(await overlaps(page)).toEqual([]);
  // The arrows move in the row: the walker, who would walk on the arrows, stays where they stand.
  const before = await where(page);
  await page.keyboard.press("ArrowRight");
  expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.mode)).toBe("hover");
  await page.keyboard.down("ArrowRight");
  await frames(page);
  await page.keyboard.up("ArrowRight");
  expect(await where(page)).toEqual(before);
  // The held arrow moved the focus on to the last one in the row; back one puts it on Hover.
  expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.mode)).toBe("pier");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.getElementById("hint")?.textContent?.startsWith("Hover at"));
  // From Hover (which has no way out of its own) to Pier: it begins at the start point the town lists.
  await opener.tap();
  await page.locator("#mode-menu button[data-mode=pier]").tap();
  await page.waitForFunction(() => document.getElementById("hint")?.textContent?.startsWith("Pier at"));
  const [pe, pn] = (await hint(page))!.replace("Pier at ", "").split(",").map(Number);
  expect(Math.abs(pe! - DOCK.e)).toBeLessThanOrEqual(1);
  expect(Math.abs(pn! - DOCK.n)).toBeLessThanOrEqual(1);
  expect(await label(page)).toBe("Way of getting around: Pier");
  // And back to the person.
  await opener.tap();
  await page.locator("#mode-menu button[data-mode=walk]").tap();
  await page.waitForFunction(() => !document.getElementById("hint")?.textContent?.startsWith("Pier at"));
  expect(await label(page)).toBe("Way of getting around: Walk");
  // The open saved places list hangs from the bar, and the switcher, which lies beneath it, covers none of it.
  await page.locator("#place-open").tap();
  await page.locator("#places-list").waitFor({ state: "visible" });
  const covered = await page.evaluate(() => {
    const a = document.getElementById("places-list")!.getBoundingClientRect();
    const b = document.getElementById("mode-open")!.getBoundingClientRect();
    const l = Math.max(a.left, b.left);
    const r = Math.min(a.right, b.right);
    const t = Math.max(a.top, b.top);
    const d = Math.min(a.bottom, b.bottom);
    if (l >= r || t >= d) return false;
    const top = document.elementFromPoint((l + r) / 2, (t + d) / 2);
    return !top?.closest("#places-list");
  });
  expect(covered).toBe(false);
  expect(errors).toEqual([]);
  await page.context().close();
}, 240_000);

test("?go= opens in a mode the town lists and the build has, takes the nearest start point, and a mode the build lacks changes nothing", async () => {
  const { page, errors } = await open(DOCK.n - 40, "&go=pier");
  await page.waitForFunction(
    () => document.getElementById("hint")?.textContent?.startsWith("Pier at"),
    null,
    {
      timeout: 60_000,
    },
  );
  expect(await label(page)).toBe("Way of getting around: Pier");
  await page.waitForFunction(() => new URLSearchParams(location.search).get("go") === "pier");
  await page.context().close();
  const ghost = await open(DOCK.n, "&go=ghost");
  await ghost.page.locator("#mode-open").waitFor({ state: "visible", timeout: 60_000 });
  expect(await label(ghost.page)).toBe("Way of getting around: Walk");
  expect(new URL(ghost.page.url()).searchParams.get("go")).toBeNull();
  expect(errors).toEqual([]);
  expect(ghost.errors).toEqual([]);
  await ghost.page.context().close();
}, 240_000);
