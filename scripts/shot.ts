// Screenshots of a built site at phone width, for review.  bun scripts/shot.ts DIR PATH OUT.png [--tap x,y]...
import { chromium, devices } from "playwright-core";
import { serve } from "./serve";

export async function shoot(
  dir: string,
  path: string,
  out: string,
  opts: { taps?: [number, number][]; slow?: number; wait?: number } = {},
) {
  const server = serve(dir, 0);
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  try {
    const ctx = await browser.newContext({ ...devices["iPhone 13"], viewport: { width: 390, height: 780 } });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    if (opts.slow) {
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: opts.slow });
    }
    const t0 = Date.now();
    await page.goto(`http://localhost:${server.port}${path}`);
    await page.waitForFunction(
      () => window.__opentown && (window.__opentown.ready || window.__opentown.error),
      null,
      { timeout: 120000 },
    );
    const loadMs = Date.now() - t0;
    await page.waitForTimeout(opts.wait ?? 1500);
    for (const [x, y] of opts.taps ?? []) {
      await page.touchscreen.tap(x, y);
      await page.waitForTimeout(800);
    }
    await page.screenshot({ path: out });
    const state = await page.evaluate(() => window.__opentown);
    return { loadMs, state, errors };
  } finally {
    await browser.close();
    server.stop(true);
  }
}

if (import.meta.main) {
  const [dir, path, out, ...rest] = process.argv.slice(2);
  const taps: [number, number][] = [];
  for (let i = 0; i < rest.length; i++)
    if (rest[i] === "--tap") taps.push(rest[++i]!.split(",").map(Number) as [number, number]);
  const slow = rest.includes("--slow") ? 4 : undefined;
  console.log(JSON.stringify(await shoot(dir!, path!, out!, { taps, slow }), null, 1));
}
