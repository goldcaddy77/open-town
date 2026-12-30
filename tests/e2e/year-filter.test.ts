// A building born after the year shown and one demolished before it draw neither the building nor its shadow;
// both appear when the year is inside their range. Needs no database: a small page uses the engine's chunk materials.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { type Browser, chromium } from "playwright-core";
import { PNG } from "pngjs";

let browser: Browser;
let js: string;

beforeAll(async () => {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "../../engine/test/year-filter-page.ts")],
    target: "browser",
  });
  expect(built.success).toBe(true);
  js = await built.outputs[0]!.text();
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

// The page is 200 px for 60 m, looking straight down, +z toward the bottom: a cube at x = -10 or 10 sits around column 67 or 133.
const centre = (x: number) => ({ x: Math.round(100 + (x / 60) * 200), y: 100 });

async function pictureAt(seq: number): Promise<PNG> {
  const page = await browser.newPage({ viewport: { width: 200, height: 200 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text())); // shader compile failures land here
  await page.setContent(`<body><script type="module">${js}</script></body>`);
  await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true, null, {
    timeout: 60_000,
  });
  await page.evaluate((s) => (window as unknown as { show(n: number): void }).show(s), seq);
  const png = PNG.sync.read(await page.screenshot());
  await page.close();
  expect(errors).toEqual([]);
  return png;
}

const px = (p: PNG, x: number, y: number): [number, number, number] => {
  const i = (p.width * y + x) * 4;
  return [p.data[i]!, p.data[i + 1]!, p.data[i + 2]!];
};
/** Pixels in a 24 px box around a building that are not the ground's grey or the white page. */
function marked(p: PNG, x: number): number {
  let n = 0;
  const c = centre(x);
  for (let dy = -12; dy <= 12; dy++)
    for (let dx = -12; dx <= 12; dx++) {
      const [r, g, b] = px(p, c.x + dx, c.y + dy);
      if (Math.abs(r - g) > 25 || Math.abs(g - b) > 25) n++; // coloured: the red or blue building
    }
  return n;
}
/** Brightness of the ground in the shadow a building casts: the sun leans toward +z, so it falls about 6 m past the
 * building's centre, below its roof (which covers 3 m each way) on the picture. */
const shadowSpot = (p: PNG, x: number) => px(p, centre(x).x, centre(x).y + 20)[0];

test("a building born later and one demolished earlier draw neither building nor shadow, then both appear in range", async () => {
  const before = await pictureAt(7); // seq 7: version 0 not born (10), version 1 gone (died 5)
  expect(marked(before, -10)).toBe(0);
  expect(marked(before, 10)).toBe(0);
  // No shadow either: the ground where each shadow would fall is as bright as the ground far from both.
  const far = px(before, 100, 20)[0];
  expect(far).toBeGreaterThan(150);
  expect(Math.abs(shadowSpot(before, -10) - far)).toBeLessThan(2);
  expect(Math.abs(shadowSpot(before, 10) - far)).toBeLessThan(2);

  const born = await pictureAt(12); // inside version 0's range only
  expect(marked(born, -10)).toBeGreaterThan(100);
  expect(marked(born, 10)).toBe(0);
  expect(shadowSpot(born, -10)).toBeLessThan(far - 40); // its shadow is on the ground
  expect(Math.abs(shadowSpot(born, 10) - far)).toBeLessThan(2);

  const standing = await pictureAt(2); // inside version 1's range only
  expect(marked(standing, 10)).toBeGreaterThan(100);
  expect(marked(standing, -10)).toBe(0);
  expect(shadowSpot(standing, 10)).toBeLessThan(far - 40);
  expect(Math.abs(shadowSpot(standing, -10) - far)).toBeLessThan(2);
}, 120_000);
