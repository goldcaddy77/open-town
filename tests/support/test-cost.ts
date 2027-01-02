// The test cost budget, loaded before every test file by bunfig.toml. Testing rules 3 and 8: a test that starts
// many subprocesses or waits on the real clock costs CI money, so the run fails the test that does, in the run
// that adds it. The counts are what the test asked for (a process started, a delay in milliseconds that ran out),
// never how long the machine took, so a busy machine gives the same numbers.
//
// What is counted, between one test's start and its end (a `beforeAll` is the file's one-time setup and is free):
//  - subprocesses: every `Bun.spawn`, `Bun.spawnSync` and `node:child_process` start;
//  - waiting: every delay of `setTimeout`, `Bun.sleep` and `Bun.sleepSync` that ran out inside the test.
// Old offenders sit in tests/test-cost-offenders.json, one line a file, holding the most one of its tests may cost.
// tests/guards/test-cost.test.ts holds the list to shrink only.
import { afterAll, afterEach, beforeEach } from "bun:test";
import childProcess from "node:child_process";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { type Cost, decide, isStale, type Offenders } from "./test-cost-rules";

const ROOT = new URL("../..", import.meta.url).pathname;
const offenders = JSON.parse(readFileSync(new URL("../test-cost-offenders.json", import.meta.url), "utf8"))
  .files as Offenders;

let cost: Cost = { subprocesses: 0, waitMs: 0 };
let running = false;
/** Counts one test at a time: a timer set in an earlier test is never charged to the next. */
let testNumber = 0;
/** The worst test of the file so far, for the list check when the file ends. */
let worst: Cost = { subprocesses: 0, waitMs: 0 };
// A run of chosen tests (-t) sees only part of a file, so it cannot say a listed file is now clean.
const partialRun = process.argv.some((a) => a === "-t" || a.startsWith("--test-name-pattern"));

const count = () => {
  if (running) cost.subprocesses += 1;
};

for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"] as const) {
  const original = childProcess[name] as (...args: unknown[]) => unknown;
  // biome-ignore lint/suspicious/noExplicitAny: the module's own functions are patched, whatever their arguments
  (childProcess as any)[name] = function (this: unknown, ...args: unknown[]) {
    count();
    return original.apply(this, args);
  };
}
for (const name of ["spawn", "spawnSync"] as const) {
  const original = Bun[name] as (...args: unknown[]) => unknown;
  // biome-ignore lint/suspicious/noExplicitAny: same
  (Bun as any)[name] = function (this: unknown, ...args: unknown[]) {
    count();
    return original.apply(this, args);
  };
}

/** Whether the code that asked for a timer is a library's: Playwright sets its own timers inside `waitForTimeout`, and that wait is counted once, by the patch on it. */
const askedByLibrary = () => {
  const caller = (new Error().stack ?? "")
    .split("\n")
    .slice(1)
    .find((line) => !line.includes("test-cost.ts") && !line.includes("native:"));
  return caller?.includes("node_modules") ?? false;
};

const realSetTimeout = globalThis.setTimeout;
const patchedSetTimeout = ((handler: (...a: unknown[]) => void, delayMs?: number, ...args: unknown[]) => {
  if (!running || typeof handler !== "function" || askedByLibrary())
    return realSetTimeout(handler, delayMs, ...args);
  const mine = testNumber;
  const ms = Math.round(Number(delayMs) || 0);
  return realSetTimeout(
    (...a: unknown[]) => {
      if (running && mine === testNumber) cost.waitMs += ms;
      return handler(...a);
    },
    delayMs,
    ...args,
  );
}) as unknown as typeof setTimeout;
Object.assign(patchedSetTimeout, realSetTimeout);
globalThis.setTimeout = patchedSetTimeout;

const realSleep = Bun.sleep;
Bun.sleep = ((ms: number | Date) => {
  const wait = ms instanceof Date ? ms.getTime() - Date.now() : Number(ms) || 0;
  return realSleep(ms).then(() => {
    if (running) cost.waitMs += Math.max(0, wait);
  });
}) as typeof Bun.sleep;
const realSleepSync = Bun.sleepSync;
Bun.sleepSync = ((ms: number) => {
  if (running) cost.waitMs += Math.max(0, Number(ms) || 0);
  return realSleepSync(ms);
}) as typeof Bun.sleepSync;

/** `page.waitForTimeout` is the browser tests' fixed sleep. Playwright hides its classes, so each is patched the first time one is seen. */
const patched = new WeakSet<object>();
type Waiter = {
  waitForTimeout?: (ms: number) => Promise<void>;
  newPage?: (...a: unknown[]) => Promise<object>;
  newContext?: (...a: unknown[]) => Promise<object>;
};
function patchPlaywrightObject(
  instance: object,
  methods: Record<string, (proto: Waiter, original: (...a: unknown[]) => Promise<object>) => void>,
) {
  const proto = Object.getPrototypeOf(instance) as Waiter;
  if (patched.has(proto)) return;
  patched.add(proto);
  for (const [name, wrap] of Object.entries(methods)) {
    const original = (proto as Record<string, unknown>)[name] as (...a: unknown[]) => Promise<object>;
    if (typeof original === "function") wrap(proto, original);
  }
}
function patchPage(page: object) {
  patchPlaywrightObject(page, {
    waitForTimeout: (proto, original) => {
      proto.waitForTimeout = function (this: unknown, ms: number) {
        return original.call(this, ms).then((done) => {
          if (running) cost.waitMs += Math.max(0, Number(ms) || 0);
          return done;
        });
      } as never;
    },
  });
}
function patchContext(context: object) {
  patchPlaywrightObject(context, {
    newPage: (proto, original) => {
      proto.newPage = async function (this: unknown, ...a: unknown[]) {
        const page = await original.apply(this, a);
        patchPage(page);
        return page;
      };
    },
  });
}
try {
  const { chromium } = await import("playwright-core");
  const launch = chromium.launch.bind(chromium);
  chromium.launch = (async (...a: Parameters<typeof launch>) => {
    const browser = await launch(...a);
    patchPlaywrightObject(browser, {
      newPage: (proto, original) => {
        proto.newPage = async function (this: unknown, ...b: unknown[]) {
          const page = await original.apply(this, b);
          patchPage(page);
          return page;
        };
      },
      newContext: (proto, original) => {
        proto.newContext = async function (this: unknown, ...b: unknown[]) {
          const context = await original.apply(this, b);
          patchContext(context);
          return context;
        };
      },
    });
    return browser;
  }) as typeof chromium.launch;
} catch {
  // A checkout without the browser library has no browser tests to count.
}

beforeEach(() => {
  cost = { subprocesses: 0, waitMs: 0 };
  testNumber += 1;
  running = true;
});

afterEach(() => {
  running = false;
  worst = {
    subprocesses: Math.max(worst.subprocesses, cost.subprocesses),
    waitMs: Math.max(worst.waitMs, cost.waitMs),
  };
  const file = relative(ROOT, Bun.main);
  const problem = decide(cost, offenders[file]);
  if (problem) throw new Error(`test cost budget, ${file}: ${problem}`);
});

afterAll(() => {
  const file = relative(ROOT, Bun.main);
  const listed = offenders[file];
  const seen = worst;
  worst = { subprocesses: 0, waitMs: 0 };
  if (listed && !partialRun && isStale(seen)) {
    throw new Error(
      `test cost budget, ${file}: no test is over the budget now, so remove its line from tests/test-cost-offenders.json`,
    );
  }
});
