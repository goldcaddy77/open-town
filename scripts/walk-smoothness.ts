// A timed walk of a running town, for the machine that watches the live site: it holds the walk key for a fixed
// time, reads the longest frame and what ran in it from the speed page, saves the result, and fails when the longest
// frame is worse than the saved baseline.
//   bun scripts/walk-smoothness.ts <town url> [--seconds 12] [--history walk-history.jsonl]
//   bun scripts/walk-smoothness.ts <town url> --set-baseline     save this run as the baseline to hold later runs to
// The town url is the route: its camera says where the walk starts and which way it faces, so a link with an exact
// camera is the same route every time. The history file holds one JSON line a run; keep it between runs.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";

/** What one walk measured. */
export interface WalkResult {
  at: string;
  url: string;
  seconds: number;
  longestFrameMs: number;
  /** What ran in the longest frame, biggest first, as the speed page says it. */
  longestFrameParts: string;
  fpsSlow: number | null;
  fpsMiddle: number | null;
  /** Set on the run later runs are held to. */
  baseline?: true;
}

/** The longest frame may sit this far over the baseline before it fails: 25% (a walk's worst frame is a noisy number). */
export const WALK_TOLERANCE = 0.25;
/** And it must be this many milliseconds over, so a 40 ms frame turning 52 ms is not a failure. */
export const WALK_NOISE_MS = 30;

/** Says whether `now` is worse than the baseline, and why; `previous` only adds a line of change over time. */
export function judgeWalk(
  now: WalkResult,
  baseline: WalkResult | undefined,
  previous?: WalkResult,
): { ok: boolean; lines: string[] } {
  const lines = [
    `longest frame while walking: ${Math.round(now.longestFrameMs)} ms (${now.longestFrameParts || "no parts timed"})`,
  ];
  if (previous)
    lines.push(
      `last run: ${Math.round(previous.longestFrameMs)} ms, now ${Math.round(now.longestFrameMs)} ms`,
    );
  if (!baseline) {
    lines.push("no baseline saved yet: run again with --set-baseline to hold later runs to this one");
    return { ok: true, lines };
  }
  const limit = Math.max(
    baseline.longestFrameMs * (1 + WALK_TOLERANCE),
    baseline.longestFrameMs + WALK_NOISE_MS,
  );
  if (now.longestFrameMs <= limit) {
    lines.push(
      `within the baseline: ${Math.round(baseline.longestFrameMs)} ms, limit ${Math.round(limit)} ms`,
    );
    return { ok: true, lines };
  }
  lines.push(
    `FAIL: the longest frame is ${Math.round(now.longestFrameMs)} ms, the baseline is ${Math.round(baseline.longestFrameMs)} ms (limit ${Math.round(limit)} ms). It ran: ${now.longestFrameParts || "no parts timed"}.`,
  );
  return { ok: false, lines };
}

/** The saved runs, oldest first; a line that is not a run is skipped. */
export function readHistory(path: string): WalkResult[] {
  if (!existsSync(path)) return [];
  const runs: WalkResult[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    try {
      const r = JSON.parse(line) as WalkResult;
      if (typeof r.longestFrameMs === "number") runs.push(r);
    } catch {}
  }
  return runs;
}

/** What the speed page says about the walk so far. */
type Perf = Record<string, number | string | null>;

/**
 * Walks `url` for `seconds` and reads the speed page's numbers. The url gets `perf=1` so the page measures. The page
 * keeps only the last ten seconds of frames and publishes about once a second, so the numbers are read every half
 * second and the worst kept, and one more publish is waited for after the key is let go. `stallMs` holds the page
 * busy for that long twice, once frames are being timed: the proof that a freeze comes out as a number.
 */
export async function walk(
  url: string,
  seconds: number,
  options: { stallMs?: number } = {},
): Promise<WalkResult> {
  const address = new URL(url);
  address.searchParams.set("perf", "1");
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true });
    await page.goto(address.toString());
    await page.waitForFunction(() => window.__opentown?.ready || window.__opentown?.error, null, {
      timeout: 120_000,
    });
    const error = await page.evaluate(() => window.__opentown?.error);
    if (error) throw new Error(`the town did not open: ${error}`);
    const readPerf = () =>
      page.evaluate(() => (window.__opentown?.stats as { perf?: Perf } | undefined)?.perf ?? null);
    let worst: Perf | null = null;
    const keepWorst = async () => {
      const perf = await readPerf();
      const ms = perf?.longestFrameMs;
      if (typeof ms === "number" && ms > Number(worst?.longestFrameMs ?? -1)) worst = perf;
      return perf;
    };
    await page.keyboard.down("w");
    const end = Date.now() + seconds * 1000;
    // The stall waits until the speed page has timed walking frames, so it cannot land before the walk has begun,
    // and it is held twice: a gap is only a frame time when the walk is moving on both sides of it.
    let stalls = options.stallMs === undefined ? 0 : 2;
    let nextStallAt = 0;
    while (Date.now() < end) {
      await page.waitForTimeout(500);
      const perf = await keepWorst();
      if (stalls > 0 && perf?.fpsMiddle != null && Date.now() >= nextStallAt && end - Date.now() > 1000) {
        stalls--;
        nextStallAt = Date.now() + 1000;
        await page.evaluate((ms: number) => {
          const from = performance.now();
          while (performance.now() - from < ms);
        }, options.stallMs ?? 0);
      }
    }
    await page.keyboard.up("w");
    // The last frames of the walk are published within about a second of the key going up.
    await page.waitForTimeout(1500);
    await keepWorst();
    const perf = worst as Perf | null;
    if (!perf) throw new Error("the speed page measured no frame while walking");
    return {
      at: new Date().toISOString(),
      url: address.toString(),
      seconds,
      longestFrameMs: Number(perf.longestFrameMs),
      longestFrameParts: String(perf.longestFrameParts ?? ""),
      fpsSlow: (perf.fpsSlow as number | null) ?? null,
      fpsMiddle: (perf.fpsMiddle as number | null) ?? null,
    };
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const option = (name: string, fallback: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? (args[i + 1] ?? fallback) : fallback;
  };
  const url = args.find((a) => a.startsWith("http"));
  if (!url) {
    console.error(
      "Usage: bun scripts/walk-smoothness.ts <town url> [--seconds 12] [--history file] [--set-baseline]",
    );
    process.exit(2);
  }
  const historyPath = option("--history", "walk-history.jsonl");
  const history = readHistory(historyPath);
  const result = await walk(url, Number(option("--seconds", "12")));
  const baseline = history.filter((r) => r.baseline && r.url === result.url).at(-1);
  const verdict = judgeWalk(result, baseline, history.filter((r) => r.url === result.url).at(-1));
  const setBaseline = args.includes("--set-baseline");
  if (setBaseline) result.baseline = true;
  appendFileSync(historyPath, `${JSON.stringify(result)}\n`);
  if (setBaseline) {
    console.log(
      `baseline saved: ${Math.round(result.longestFrameMs)} ms (${result.longestFrameParts || "no parts timed"})`,
    );
    process.exit(0);
  }
  console.log(verdict.lines.join("\n"));
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, `\`\`\`\n${verdict.lines.join("\n")}\n\`\`\`\n`);
  if (!verdict.ok) process.exit(1);
}
