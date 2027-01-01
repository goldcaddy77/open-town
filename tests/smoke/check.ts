// The smoke check: would a visitor get a town they can look at, tap and walk in? It throws on the first answer
// that is no. It times nothing and compares no picture; the browser tests in tests/e2e do that.
import type { Browser, Page } from "playwright-core";
import { PNG } from "pngjs";
import { BLANK_COLOURS, colourCount } from "../support/picture";
import { HOUSE_QUERY, PHONE, tapHouse, waitForReady } from "../support/site";

export interface SmokeOptions {
  /** How long the page may take to say it is ready. */
  readyMs?: number;
  /** Breaks the page before it loads, so a test can show the check turns red. */
  sabotage?: (page: Page) => Promise<unknown>;
}

async function step<T>(failure: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    throw new Error(`${failure}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Only the canvas: the buttons and hints laid over it would count as colours of a frame nobody drew. */
const CANVAS_ONLY = "body * { visibility: hidden !important } #scene { visibility: visible !important }";

async function visit(page: Page, url: string, readyMs: number): Promise<void> {
  await page.goto(`${url}/testville?${HOUSE_QUERY}`);
  await step("the page never said it was ready", () => waitForReady(page, readyMs));
  const error = await page.evaluate(() => window.__opentown?.error);
  if (error) throw new Error(`the page could not load: ${error}`);

  const frame = await step("no frame could be read", () =>
    page.locator("#scene").screenshot({ style: CANVAS_ONLY, timeout: 15_000 }),
  );
  const colours = colourCount(PNG.sync.read(frame));
  if (colours <= BLANK_COLOURS) throw new Error(`the frame is blank: ${colours} colours`);

  await step("a tap on a house did not open it", () => tapHouse(page));

  const from = await page.evaluate(() => window.__opentownWhere!());
  await page.keyboard.down("s");
  await step("walking did not move the visitor", () =>
    page.waitForFunction(
      ([e, n]) => {
        const now = window.__opentownWhere!();
        return Math.hypot(now[0] - e!, now[1] - n!) > 1;
      },
      from,
      { timeout: 15_000 },
    ),
  );
  await page.keyboard.up("s");
}

export async function smoke(browser: Browser, url: string, options: SmokeOptions = {}): Promise<void> {
  const page = await browser.newPage(PHONE);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const threw = () => (errors.length ? `the page threw: ${errors.join("; ")}` : null);
  try {
    await options.sabotage?.(page);
    try {
      await visit(page, url, options.readyMs ?? 45_000);
    } catch (e) {
      // An error the page threw is the likelier cause of whatever failed after it.
      const why = threw();
      if (why) throw new Error(`${why} (then ${e instanceof Error ? e.message : String(e)})`);
      throw e;
    }
    const why = threw();
    if (why) throw new Error(why);
  } finally {
    await page.close();
  }
}
