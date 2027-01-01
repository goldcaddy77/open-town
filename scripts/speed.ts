// Phone speed counts on the invented town, held to a committed baseline so the town only gets lighter.
//   bun scripts/speed.ts            measure, print the table, fail when a count is over the baseline
//   bun scripts/speed.ts --update   measure and write the baseline (lowers what got lighter)
// Needs OPENTOWN_TEST_DATABASE_URL and a browser, like the end-to-end tests.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { buildSite } from "../site/build";
import { freshDatabase } from "../tests/support/db";
import { steadyIds } from "../tests/support/picture";
import { serve } from "./serve";

const ROOT = join(import.meta.dir, "..");
export const BASELINE_PATH = join(ROOT, "tests/speed-baseline.json");
/** A count may sit this far over the baseline before it fails: 2%. */
export const TOLERANCE = 0.02;

export const METRICS = [
  { key: "triangles", label: "triangles, without shadows" },
  { key: "shadowTriangles", label: "triangles, shadow pass" },
  { key: "drawCalls", label: "draw calls" },
  { key: "shapeMb", label: "shape memory (MB)" },
  { key: "textureMb", label: "texture memory (MB)" },
] as const;
export type MetricKey = (typeof METRICS)[number]["key"];
export type Counts = Record<MetricKey, number>;
/** What was counted at each fixed view, by view name. */
export type CountsByView = Record<string, Counts>;

export interface Baseline {
  /** The invented town the counts are taken on, as its address path. */
  town: string;
  /** The counts the town is held to, by view name. */
  views: CountsByView;
  /** A count that must cost more than its baseline, by "view.metric": the approved count and one line of why. */
  reasons: Record<string, Reason>;
}

export interface Reason {
  /** The most the count may be, within the tolerance; a higher count fails again. */
  count: number;
  why: string;
}

export interface Row {
  view: string;
  metric: MetricKey;
  label: string;
  now: number;
  baseline: number | null;
  /** Percent over (positive) or under (negative) the baseline; null with no baseline. */
  changePct: number | null;
  reason?: string;
  status: "ok" | "lighter" | "reason" | "no baseline" | "FAIL";
}

/** Compares what was counted with the baseline. A count more than 2% over fails unless the baseline names a reason for it, and a reason only covers its own approved count. Once the baseline holds any view, a view or count missing from it fails. */
export function compare(now: CountsByView, baseline: Baseline): { rows: Row[]; failures: string[] } {
  const rows: Row[] = [];
  const failures: string[] = [];
  const seeded = Object.keys(baseline.views).length > 0;
  for (const view of Object.keys(baseline.views))
    if (!now[view]) failures.push(`The ${view} view is in the baseline and was not measured.`);
  for (const [view, counts] of Object.entries(now)) {
    const held = baseline.views[view];
    for (const m of METRICS) {
      const value = counts[m.key];
      const base = held?.[m.key] ?? null;
      const reason = usableReason(baseline, `${view}.${m.key}`);
      let status: Row["status"] = "ok";
      let changePct: number | null = null;
      if (base === null) {
        status = "no baseline";
        if (seeded)
          failures.push(
            `${m.label} at the ${view} view has no baseline. Run bun scripts/speed.ts --update and commit tests/speed-baseline.json.`,
          );
      } else {
        changePct = base === 0 ? (value === 0 ? 0 : 100) : ((value - base) / base) * 100;
        if (value > base * (1 + TOLERANCE)) {
          if (reason && value <= reason.count * (1 + TOLERANCE)) status = "reason";
          else {
            status = "FAIL";
            const past = reason ? ` (the reason covers up to ${reason.count})` : "";
            failures.push(
              `${m.label} at the ${view} view: ${base} before, ${value} now (${changePct.toFixed(1)}% over, limit ${TOLERANCE * 100}%)${past}. ` +
                `Make it lighter, or put the new count and one line of reason under "reasons" beside "${view}.${m.key}" in tests/speed-baseline.json, as { "count": <the new count>, "why": "<one line of reason>" }.`,
            );
          }
        } else if (value < base) status = "lighter";
      }
      rows.push({
        view,
        metric: m.key,
        label: m.label,
        now: value,
        baseline: base,
        changePct,
        reason: reason?.why,
        status,
      });
    }
  }
  return { rows, failures };
}

/** A reason with an approved count and a line of why; anything else is no reason. */
function usableReason(b: Baseline, key: string): Reason | undefined {
  const r = b.reasons[key];
  return r && typeof r.count === "number" && typeof r.why === "string" && r.why.trim() ? r : undefined;
}

/**
 * The baseline after a measurement: a count is lowered when it got lighter and seeded when it has none; a count
 * that got heavier is never raised here (it needs a reason). A reason stays only while its count is still over the baseline.
 */
export function updated(now: CountsByView, old: Baseline): Baseline {
  const views: CountsByView = {};
  const reasons: Record<string, Reason> = {};
  for (const [view, counts] of Object.entries(now)) {
    views[view] = { ...counts };
    for (const m of METRICS) {
      const key = `${view}.${m.key}`;
      const was = old.views[view]?.[m.key];
      if (was !== undefined) views[view]![m.key] = Math.min(was, counts[m.key]);
      const reason = usableReason(old, key);
      if (reason && counts[m.key] > views[view]![m.key]) reasons[key] = reason;
    }
  }
  return { town: old.town, views, reasons };
}

export function readBaseline(path = BASELINE_PATH): Baseline {
  const j = JSON.parse(readFileSync(path, "utf8")) as Partial<Baseline>;
  return { town: j.town ?? "", views: j.views ?? {}, reasons: j.reasons ?? {} };
}

export function writeBaseline(b: Baseline, path = BASELINE_PATH): void {
  writeFileSync(path, `${JSON.stringify(b, null, 2)}\n`);
}

const fmt = (n: number) => (Number.isInteger(n) ? n.toLocaleString("en-US") : n.toFixed(3));

/** The whole table as text: every view and count, the baseline, the change and the verdict. */
export function table(rows: readonly Row[]): string {
  const head = ["view", "count", "baseline", "now", "change", "result"];
  const body = rows.map((r) => [
    r.view,
    r.label,
    r.baseline === null ? "-" : fmt(r.baseline),
    fmt(r.now),
    r.changePct === null ? "-" : `${r.changePct >= 0 ? "+" : ""}${r.changePct.toFixed(1)}%`,
    r.reason ? `${r.status}: ${r.reason}` : r.status,
  ]);
  const w = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i]!.length)));
  const line = (cells: string[]) =>
    cells
      .map((c, i) => c.padEnd(w[i]!))
      .join("  ")
      .trimEnd();
  return [line(head), ...body.map(line)].join("\n");
}

/** Times are printed and never fail a check: this machine and GitHub's are too uneven. */
export interface Times {
  firstPictureMs: number;
  /** First picture on a phone on 4G with nothing saved, CPU slowed 4x, the page opened alone. */
  fourGFirstPictureMs: number;
  longestTaskMs: number;
  scriptKb: number;
}

export function timesText(t: Times): string {
  return [
    `first picture, CPU slowed 4x: ${Math.round(t.firstPictureMs)} ms`,
    `first picture, 4G, nothing saved, CPU slowed 4x: ${Math.round(t.fourGFirstPictureMs)} ms`,
    `longest task, CPU slowed 4x: ${Math.round(t.longestTaskMs)} ms`,
    `script size: ${t.scriptKb.toFixed(1)} KB`,
  ].join("\n");
}

/** A phone on 4G (the WebPageTest profile): 9 Mbit/s each way, 170 ms round trip, nothing kept from an earlier visit. */
export const FOUR_G = { latencyMs: 170, bytesPerSecond: (9 * 1024 * 1024) / 8 };

/** Puts a page on 4G with its cache off, and slows its CPU 4x. Call before the page opens. */
export async function onFourG(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: FOUR_G.latencyMs,
    downloadThroughput: FOUR_G.bytesPerSecond,
    uploadThroughput: FOUR_G.bytesPerSecond,
  });
}

/** Three fixed views on the invented town: along its street, back the other way from the far end, and up high looking down. */
export const VIEWS: Record<string, { e: number; u: number; yaw_deg: number; pitch_deg: number }> = {
  street: { e: -150, u: 1.6, yaw_deg: 90, pitch_deg: 2 },
  back: { e: -15, u: 1.6, yaw_deg: 270, pitch_deg: 2 },
  above: { e: -150, u: 30, yaw_deg: 90, pitch_deg: -30 },
};

/**
 * `exact=1` keeps the camera at the height given; without it the walker drops to eye height. `stable` waits for the town past the area, so two counts agree; a timing load leaves it off, as a visitor's page is.
 */
export const urlFor = (town: string, name: string, stable = true) => {
  const v = VIEWS[name]!;
  const camera = {
    position: { e: v.e, n: 0, u: v.u },
    yaw_deg: v.yaw_deg,
    pitch_deg: v.pitch_deg,
    roll_deg: 0,
    vfov_deg: 60,
  };
  return `/${town}?perf=1${stable ? "&perfstable=1" : ""}&exact=1&time=2026-01-15T00:00:00Z&camera=${encodeURIComponent(JSON.stringify(camera))}`;
};

const round3 = (n: number) => Math.round(n * 1000) / 1000;

async function count(page: Page): Promise<Counts> {
  await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
    timeout: 120_000,
  });
  const error = await page.evaluate(
    () => (window as unknown as { __opentown?: { error?: string } }).__opentown?.error,
  );
  if (error) throw new Error(`the town did not open: ${error}`);
  // Draw once more on the opening pose so the counts do not depend on when the first frame landed.
  await page.evaluate(() => (window as unknown as { __opentownSettle?: () => void }).__opentownSettle?.());
  const s = (await page.evaluate(() =>
    JSON.parse(
      JSON.stringify((window as unknown as { __opentown?: { stats?: unknown } }).__opentown?.stats ?? {}),
    ),
  )) as { drawCalls: number; triangles: number; perf?: Record<string, number | null> };
  const p = s.perf;
  const need = { shadowTriangles: p?.shadowTriangles, geometryMb: p?.geometryMb, textureMb: p?.textureMb };
  for (const [k, v] of Object.entries(need))
    if (v === null || v === undefined) throw new Error(`${k} was not measured`);
  return {
    triangles: p?.pictureTriangles ?? s.triangles,
    shadowTriangles: need.shadowTriangles!,
    drawCalls: s.drawCalls,
    shapeMb: round3(need.geometryMb!),
    textureMb: round3(need.textureMb!),
  };
}

function scriptKb(dir: string): number {
  let bytes = 0;
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js")) bytes += statSync(p).size;
    }
  };
  walk(dir);
  return bytes / 1024;
}

export interface Run {
  counts: CountsByView;
  times: Times;
  /** The first view counted a second time on a fresh page, to show a repeat gives the same counts. */
  again: Counts;
}

/** Builds the invented town, opens each fixed view at phone size and counts it; then times one opening with the CPU slowed 4x and one on 4G, each page alone. */
export async function measureTown(town: string, repeat = true): Promise<Run> {
  const db = await freshDatabase("speed");
  const out = mkdtempSync(join(tmpdir(), "opentown-speed-"));
  const server = serve(out, 0);
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    const launched = browser;
    await steadyIds(db.sql);
    process.env.DATABASE_URL = db.url;
    await buildSite({
      out,
      packs: [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")],
    });
    const base = `http://localhost:${server.port}`;
    const fresh = () =>
      launched.newPage({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 1, hasTouch: true });
    const counts: CountsByView = {};
    let again: Counts | undefined;
    for (const name of Object.keys(VIEWS)) {
      const page = await fresh();
      await page.goto(`${base}${urlFor(town, name)}`);
      counts[name] = await count(page);
      await page.close();
      if (repeat && !again) {
        const second = await fresh();
        await second.goto(`${base}${urlFor(town, name)}`);
        again = await count(second);
        await second.close();
      }
    }
    const page = await fresh();
    await page.addInitScript(() => {
      const w = window as unknown as { __longest: number };
      w.__longest = 0;
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) w.__longest = Math.max(w.__longest, e.duration);
      }).observe({ type: "longtask" });
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const t0 = Date.now();
    await page.goto(`${base}${urlFor(town, "street", false)}`);
    await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
      timeout: 120_000,
    });
    // The mark is set when the street's first frame is drawn; ready also waits for the far cells.
    const firstPictureMs =
      (await page.evaluate(() => performance.getEntriesByName("opentown:street-ready")[0]?.startTime)) ??
      Date.now() - t0;
    const failed = await page.evaluate(
      () => (window as unknown as { __opentown?: { error?: string } }).__opentown?.error,
    );
    if (failed) throw new Error(`the town did not open: ${failed}`);
    const longestTaskMs = await page.evaluate(() => (window as unknown as { __longest: number }).__longest);
    await page.close();
    // The 4G row: the page alone, opened after every other page is closed, so nothing else draws or downloads beside it.
    const phone = await fresh();
    await onFourG(phone);
    await phone.goto(`${base}${urlFor(town, "street", false)}`);
    await phone.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
      timeout: 180_000,
    });
    const fourFailed = await phone.evaluate(
      () => (window as unknown as { __opentown?: { error?: string } }).__opentown?.error,
    );
    if (fourFailed) throw new Error(`the town did not open on 4G: ${fourFailed}`);
    const fourGFirstPictureMs = await phone.evaluate(
      () => performance.getEntriesByName("opentown:street-ready")[0]?.startTime ?? -1,
    );
    await phone.close();
    return {
      counts,
      again: again ?? counts[Object.keys(VIEWS)[0]!]!,
      times: { firstPictureMs, fourGFirstPictureMs, longestTaskMs, scriptKb: scriptKb(out) },
    };
  } finally {
    await browser?.close();
    server.stop(true);
    await db.drop();
    rmSync(out, { recursive: true, force: true });
  }
}

/** Writes the table where the pull request's check shows it, besides the log. */
export function printTable(text: string): void {
  console.log(text);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) writeFileSync(summary, `\`\`\`\n${text}\n\`\`\`\n`, { flag: "a" });
}

if (import.meta.main) {
  const old = readBaseline();
  const run = await measureTown(old.town, false);
  if (process.argv.includes("--update")) {
    writeBaseline(updated(run.counts, old));
    printTable(table(compare(run.counts, readBaseline()).rows));
    printTable(timesText(run.times));
  } else {
    const { rows, failures } = compare(run.counts, old);
    printTable(`${table(rows)}\n\n${timesText(run.times)}`);
    if (failures.length) {
      console.error(failures.join("\n"));
      process.exit(1);
    }
  }
}
