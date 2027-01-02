// Saved places in a real page at 390 x 669: a house is saved, the town opens on it after a reload seen from its
// street, no saved place leaves the device in a request, and blocked storage, an empty list and a long name all hold.
// Runs on the invented town. Needs a database and a browser (the pull request's check has both).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CameraSpec, ViewReport } from "@opentown/contracts";
import { type Browser, chromium, type Page } from "playwright-core";
import { serve } from "../../scripts/serve";
import { buildSite } from "../../site/build";
import { freshDatabase, type TestDb } from "../support/db";
import { steadyIds } from "../support/picture";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const CAMERA = readFileSync(join(ROOT, "tests/fixtures/cam1.json"), "utf8");
const KEY = "opentown.saved-places.testville";

let db: TestDb;
let out: string;
let server: ReturnType<typeof serve>;
let browser: Browser;
let base: string;

beforeAll(async () => {
  db = await freshDatabase("saved_places");
  await steadyIds(db.sql);
  out = mkdtempSync(join(tmpdir(), "opentown-saved-places-"));
  process.env.DATABASE_URL = db.url;
  await buildSite({ out, packs: PACKS });
  server = serve(out, 0);
  base = `http://localhost:${server.port}`;
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
  await db?.drop();
  if (out) rmSync(out, { recursive: true, force: true });
}, 60_000);

async function ready(page: Page, path: string): Promise<void> {
  await page.goto(`${base}${path}`);
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 60_000,
  });
  expect(await page.evaluate(() => window.__opentown?.error)).toBeUndefined();
}

const report = async (page: Page) =>
  ViewReport.parse(await page.evaluate(() => JSON.parse(JSON.stringify(window.__opentown!.report!()))));

/** Taps the things in view until a plain house's card opens. */
async function tapOpensCard(page: Page): Promise<void> {
  for (const t of (await report(page)).things) {
    await page.mouse.click(t.box.x + t.box.w / 2, t.box.y + t.box.h / 2);
    try {
      await page.waitForFunction(() => !document.getElementById("inspect")!.hidden, null, { timeout: 3000 });
      const plain = await page.evaluate(
        () =>
          document.getElementById("inspect-part")!.hidden &&
          document.querySelectorAll("#inspect-homes li").length <= 1,
      );
      if (plain) return;
    } catch {
      // Not a building, or the tap landed mid-draw: the next thing.
    }
  }
  throw new Error("no thing in view opened a card");
}

test("a saved house opens the town after a reload, seen from its street, and no saved place is sent anywhere", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 669 }, deviceScaleFactor: 1 });
  const sent: string[] = [];
  page.on("request", (r) => sent.push(`${r.url()} ${r.postData() ?? ""}`));
  await ready(page, `/testville?camera=${encodeURIComponent(CAMERA)}&exact=1`);
  await tapOpensCard(page);
  const title = await page.locator("#inspect-title").innerText();

  await page.locator("#place-open").click();
  await page.getByRole("button", { name: "Save this house" }).click();
  // The name starts as the house's address and can be typed over.
  expect(await page.locator(".places .rename input").inputValue()).toBe(title);
  await page.keyboard.press("Enter");
  await page.locator(".places .more").click();
  await page.getByRole("button", { name: "Open here" }).click();
  expect(await page.locator(".places .sub").innerText()).toBe("The town opens here");

  const saved = JSON.parse((await page.evaluate((k) => localStorage.getItem(k), KEY))!);
  expect(saved.places).toHaveLength(1);
  expect(saved.openId).toBe(saved.places[0].id);
  const spot = CameraSpec.parse(saved.places[0].camera);

  await ready(page, "/testville");
  await page.waitForFunction(() => !document.getElementById("inspect")!.hidden, null, { timeout: 60_000 });
  expect(await page.locator("#inspect-title").innerText()).toBe(title);
  const r = await report(page);
  expect(Math.abs(r.place.east_m - spot.position.e)).toBeLessThan(0.5);
  expect(Math.abs(r.place.heading_deg - spot.yaw_deg)).toBeLessThan(1);

  // A link that names an area opens on that area's own start, not on the saved place.
  await ready(page, "/testville/main");
  expect(await page.locator("#inspect").isHidden()).toBe(true);
  // It stands where that area starts with no saved list at all (the spot may share a coordinate with it, so both are compared).
  const inArea = (await report(page)).place;
  await page.evaluate((k) => localStorage.removeItem(k), KEY);
  await ready(page, "/testville/main");
  const bare = (await report(page)).place;
  expect(Math.hypot(inArea.east_m - bare.east_m, inArea.north_m - bare.north_m)).toBeLessThan(0.01);
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify(saved)] as const);

  // A link with its own camera wins over the saved place.
  await ready(page, `/testville?camera=${encodeURIComponent(CAMERA)}&exact=1`);
  const own = CameraSpec.parse(JSON.parse(CAMERA));
  expect(Math.abs((await report(page)).place.east_m - own.position.e)).toBeLessThan(0.01);
  expect(await page.locator("#inspect").isHidden()).toBe(true);

  // Nothing about the place went in a request: not its id, its name, its house or its camera.
  for (const needle of [
    saved.places[0].id,
    encodeURIComponent(title),
    title,
    saved.places[0].thing,
    String(saved.places[0].camera.position.e),
  ]) {
    expect(sent.filter((s) => s.includes(needle))).toEqual([]);
  }
  await page.close();
}, 240_000);

for (const kind of ["street", "map"] as const)
  test(`Back after picking a saved ${kind} place returns the walker to the house they stood at, and Forward returns to the place`, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 669 }, deviceScaleFactor: 1 });
    const far = { ...JSON.parse(CAMERA), position: { e: -120, n: 0, u: 1.6 } };
    // Place B: a view some way along the street.
    await ready(
      page,
      `/testville?camera=${encodeURIComponent(JSON.stringify(far))}&exact=1${kind === "map" ? "&view=map" : ""}`,
    );
    await page.locator("#place-open").click();
    await page.getByRole("button", { name: "Save this view" }).click();
    await page.keyboard.press("Enter");
    // House A: walk there and open its card.
    await ready(page, `/testville?camera=${encodeURIComponent(CAMERA)}&exact=1`);
    await tapOpensCard(page);
    const title = await page.locator("#inspect-title").innerText();
    const before = (await report(page)).place;
    const pickedB = () =>
      kind === "map"
        ? page.waitForFunction(
            () => document.getElementById("view-switch")!.classList.contains("map"),
            null,
            {
              timeout: 30_000,
            },
          )
        : page.waitForFunction((e) => Math.abs(window.__opentown!.report!().place.east_m - e) < 0.5, -120, {
            timeout: 30_000,
          });
    // Pick B.
    await page.locator("#place-open").click();
    await page.locator(".places li .go").first().click();
    await pickedB();
    // Back: the walker is where they stood before the pick, and A's card is open.
    await page.goBack();
    await page.waitForFunction(() => !document.getElementById("inspect")!.hidden, null, { timeout: 30_000 });
    const back = (await report(page)).place;
    expect(Math.abs(back.east_m - before.east_m)).toBeLessThan(0.5);
    expect(Math.abs(back.heading_deg - before.heading_deg)).toBeLessThan(1);
    expect(await page.locator("#inspect-title").innerText()).toBe(title);
    // Forward: B again.
    await page.goForward();
    await pickedB();
    await page.close();
  }, 240_000);

test("an empty list, blocked storage and a long name hold at phone size, light and dark", async () => {
  for (const scheme of ["light", "dark"] as const) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 669 },
      deviceScaleFactor: 1,
      colorScheme: scheme,
    });
    // Storage that refuses every save, as a full or blocked one does.
    await page.addInitScript(() => {
      if (!location.search.includes("blocked=1")) return;
      Storage.prototype.setItem = () => {
        throw new DOMException("full", "QuotaExceededError");
      };
    });
    await ready(page, "/testville?blocked=1");
    await page.locator("#place-open").click();
    expect(await page.locator(".places").innerText()).toContain("No saved places yet");
    await page.getByRole("button", { name: "Save this view" }).click();
    expect(await page.locator(".places").innerText()).toContain("could not be saved");
    expect(await page.locator(".places li").count()).toBe(0);
    await page.close();
  }

  const page = await browser.newPage({ viewport: { width: 390, height: 669 }, deviceScaleFactor: 1 });
  await ready(page, "/testville");
  await page.locator("#place-open").click();
  await page.getByRole("button", { name: "Save this view" }).click();
  await page.locator(".places .rename input").fill("A very long name ".repeat(12));
  await page.keyboard.press("Enter");
  // Twelve more, so the list is longer than the screen and scrolls inside itself.
  for (let i = 0; i < 12; i++)
    await page
      .getByRole("button", { name: "Save this view" })
      .click()
      .then(() => page.keyboard.press("Enter"));
  const box = (await page.locator("#places-list").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y + box.height).toBeLessThanOrEqual(669);
  // Only the rows scroll: the buttons under them stay in sight.
  expect(await page.locator("#places-list ul").evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
  expect(await page.locator("#places-list").evaluate((e) => e.scrollHeight <= e.clientHeight)).toBe(true);
  // The ⋯ menu shows all three choices inside the panel, on the last row too, without scrolling the list.
  await page.locator(".places .more").last().click();
  const panel = (await page.locator("#places-list").boundingBox())!;
  for (const name of ["Open here", "Rename", "Delete"]) {
    const b = (await page.getByRole("button", { name, exact: true }).boundingBox())!;
    expect(b.y).toBeGreaterThanOrEqual(panel.y);
    expect(b.y + b.height).toBeLessThanOrEqual(panel.y + panel.height);
  }
  await page.locator(".places .more").last().click();
  // Delete offers Undo.
  await page.locator(".places .more").first().click();
  await page.getByRole("button", { name: "Delete" }).click();
  const undo = (await page.getByRole("button", { name: "Undo" }).boundingBox())!;
  const shown = (await page.locator("#places-list").boundingBox())!;
  expect(undo.y + undo.height).toBeLessThanOrEqual(shown.y + shown.height);
  await page.getByRole("button", { name: "Undo" }).click();
  expect(await page.locator(".places li").count()).toBe(13);
  await page.close();
}, 240_000);

test("a typed name is kept when the list closes or another button is tapped, and Escape drops it", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 669 }, deviceScaleFactor: 1 });
  await ready(page, "/testville");
  await page.locator("#place-open").click();
  // Tap the town outside the list while the name is still being typed.
  await page.getByRole("button", { name: "Save this view" }).click();
  await page.locator(".places .rename input").fill("Home");
  await page.mouse.click(200, 620);
  await page.locator("#place-open").click();
  expect(await page.locator(".places li").first().innerText()).toContain("Home");
  // Tap another button instead: the first name is kept and the second place is added.
  await page.getByRole("button", { name: "Save this view" }).click();
  await page.locator(".places .rename input").fill("Shop");
  await page.getByRole("button", { name: "Save this view" }).click();
  const names = await page.locator(".places li .go span:first-child").allInnerTexts();
  expect(names).toContain("Shop");
  expect(names.filter((n) => n === "Home").length).toBe(1);
  // Escape leaves the name as it was.
  await page.locator(".places .rename input").fill("Never kept");
  await page.keyboard.press("Escape");
  expect(await page.locator(".places").innerText()).not.toContain("Never kept");
  await page.close();
}, 240_000);

test("Settings opens from the places list, changes the round map at once, is kept over a reload, and resets", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 669 } });
  await ready(page, `/testville?camera=${encodeURIComponent(CAMERA)}&exact=1`);
  await page.waitForFunction(() => !document.getElementById("round-map")!.hidden, null, { timeout: 30_000 });
  // The round map names its radius once it has drawn, which can be a moment after it shows.
  const labelHas = (text: string) =>
    page.waitForFunction(
      (t) => document.getElementById("round-map")?.getAttribute("aria-label")?.includes(t),
      text,
      { timeout: 30_000 },
    );
  await labelHas("200 metres");
  await page.locator("#place-open").click();
  await page.getByRole("button", { name: "Settings" }).click();
  const radius = page.getByLabel("Map shows");
  expect(await radius.inputValue()).toBe("200");
  await radius.fill("300");
  await page.waitForFunction(() =>
    document.getElementById("round-map")!.getAttribute("aria-label")!.includes("300 metres"),
  );
  await page.getByLabel("Map size").fill("80");
  expect(await page.locator("#round-map").evaluate((e) => e.getBoundingClientRect().width)).toBe(80);
  await page.getByLabel("Show the map").uncheck();
  expect(await page.locator("#round-map").isHidden()).toBe(true);
  // At the largest size with the map hidden, the switch that stands in its place is clear of the stick.
  await page.getByLabel("Map size").fill("160");
  const apart = await page.evaluate(() => {
    const box = (id: string) => document.getElementById(id)!.getBoundingClientRect();
    const a = box("stick");
    const b = box("view-switch");
    return {
      switchShown: !document.getElementById("view-switch")!.hidden,
      met: a.top < b.bottom && a.bottom > b.top && a.left < b.right && a.right > b.left,
    };
  });
  expect(apart).toEqual({ switchShown: true, met: false });
  await page.getByLabel("Show the map").check();
  // On a narrow screen the largest size is held so the stick and the map do not meet.
  await page.setViewportSize({ width: 320, height: 568 });
  // The page refits on its resize event, which arrives after the viewport change: wait for it.
  await page.waitForFunction(() => document.getElementById("round-map")!.getBoundingClientRect().width < 160);
  const gap = await page.evaluate(() => {
    const a = document.getElementById("stick")!.getBoundingClientRect();
    const b = document.getElementById("round-map")!.getBoundingClientRect();
    return b.left - a.right;
  });
  expect(gap).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Back" }).click();
  expect(await page.getByRole("button", { name: "Settings" }).isVisible()).toBe(true);
  // Kept on the device: a reload opens with the same radius.
  await ready(page, `/testville?camera=${encodeURIComponent(CAMERA)}&exact=1`);
  await page.waitForFunction(() => !document.getElementById("round-map")!.hidden, null, { timeout: 30_000 });
  await labelHas("300 metres");
  await page.locator("#place-open").click();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Reset to normal" }).click();
  expect(await page.getByLabel("Map shows").inputValue()).toBe("200");
  expect(await page.getByLabel("Map size").inputValue()).toBe("120");
  await page.waitForFunction(() =>
    document.getElementById("round-map")!.getAttribute("aria-label")!.includes("200 metres"),
  );
  await page.close();
}, 240_000);

test("the open places list and its settings keep the Time-lapse button and the hint off their words, at phone size, light and dark", async () => {
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 664 },
      deviceScaleFactor: 1,
      colorScheme,
    });
    // The Time-lapse button is on streamed pages only.
    await ready(page, `/testville?stream_over=1&camera=${encodeURIComponent(CAMERA)}&exact=1`);
    // The button the panel must cover has to be there, or the check below proves nothing.
    const lapse = page.getByRole("button", { name: "Time-lapse", exact: true });
    await lapse.waitFor({ timeout: 90_000 });
    await page.locator("#place-open").click();
    // The top element at each corner (a few pixels in, clear of the rounding) and in the middle belongs to the panel.
    const foreign = () =>
      page.evaluate(() => {
        const panel = document.getElementById("places-list")!;
        const b = panel.getBoundingClientRect();
        const inset = 8;
        // Corners, middle and a grid between them, since the button stands over the panel's top edge, not its corner.
        const spots: [string, number, number][] = [];
        for (const fy of [0, 0.25, 0.5, 0.75, 1])
          for (const fx of [0, 0.25, 0.5, 0.75, 1])
            spots.push([
              `${fx},${fy}`,
              b.left + inset + fx * (b.width - 2 * inset),
              b.top + inset + fy * (b.height - 2 * inset),
            ]);
        return spots
          .filter(([, x, y]) => !panel.contains(document.elementFromPoint(x, y)))
          .map(([name, x, y]) => `${name}: ${document.elementFromPoint(x, y)?.outerHTML.slice(0, 80)}`);
      });
    expect(await foreign()).toEqual([]);
    // The "i" button is not under the panel: it is still the top element at its own middle.
    const infoFree = () =>
      page.evaluate(() => {
        const i = document.getElementById("credits-open")!.getBoundingClientRect();
        return (
          document.elementFromPoint(i.left + i.width / 2, i.top + i.height / 2)?.closest("#credits-open") !==
          null
        );
      });
    expect(await infoFree()).toBe(true);
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByLabel("Map shows").waitFor();
    expect(await foreign()).toEqual([]);
    expect(await infoFree()).toBe(true);
    await page.close();
  }
}, 240_000);
