// The test cost budget (tests/support/test-cost.ts): a test that starts too many subprocesses or waits too long on the
// real clock fails in the run that adds it, and the list of old offenders only shrinks. Three things are held here:
// the rule (`decide`), every way a cost can arrive (one probe run), and the list.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUDGET, decide, isStale } from "../support/test-cost-rules";

const ROOT = join(import.meta.dir, "../..");
const PRELOAD = join(ROOT, "tests/support/test-cost.ts");
const listed = (
  JSON.parse(readFileSync(join(ROOT, "tests/test-cost-offenders.json"), "utf8")) as {
    files: Record<string, { subprocesses: number; waitMs: number }>;
  }
).files;

/** The most files the list may hold. Lower it when a file leaves; raising it is a change a reviewer must see. */
const MOST_LISTED_FILES = 9;

test("a test within the budget passes, one past either limit fails, and an unlisted file gets no more", () => {
  const { subprocesses, waitMs } = BUDGET;
  expect(decide({ subprocesses: 0, waitMs: 0 }, undefined)).toBe("");
  expect(decide({ subprocesses, waitMs }, undefined)).toBe("");
  expect(decide({ subprocesses: subprocesses + 1, waitMs: 0 }, undefined)).toContain("subprocesses");
  expect(decide({ subprocesses: 0, waitMs: waitMs + 1 }, undefined)).toContain("waiting");
});

test("a listed file may cost up to its line and no more, and a line the file no longer needs is stale", () => {
  const line = { subprocesses: 7, waitMs: 2000 };
  expect(decide({ subprocesses: 7, waitMs: 2000 }, line)).toBe("");
  expect(decide({ subprocesses: 8, waitMs: 0 }, line)).toContain("the list never grows");
  expect(decide({ subprocesses: 0, waitMs: 2001 }, line)).toContain("the list never grows");
  expect(isStale({ subprocesses: BUDGET.subprocesses, waitMs: BUDGET.waitMs })).toBe(true);
  expect(isStale({ subprocesses: BUDGET.subprocesses + 1, waitMs: 0 })).toBe(false);
  expect(isStale({ subprocesses: 0, waitMs: BUDGET.waitMs + 1 })).toBe(false);
});

test("every way a test can start a process or wait on the real clock is counted, and a quiet test is not failed", async () => {
  const over = BUDGET.subprocesses + 1;
  const wait = BUDGET.waitMs + 1;
  const spawns = (call: string) => `for (let i = 0; i < ${over}; i++) ${call};`;
  const probes: Record<string, string> = {
    "quiet: in budget": `Bun.spawnSync(["true"]); await Bun.sleep(1);`,
    "quiet: a library's own timer": `await (await import("slow-lib")).waits(${wait});`,
    "over: Bun.spawnSync": spawns(`Bun.spawnSync(["true"])`),
    "over: Bun.spawn": `for (let i = 0; i < ${over}; i++) await Bun.spawn(["true"]).exited;`,
    "over: child_process named import": spawns(`spawnSync("true")`),
    "over: child_process execFileSync": spawns(`execFileSync("true")`),
    "over: setTimeout": `await new Promise((r) => setTimeout(r, ${wait}));`,
    "over: Bun.sleep": `await Bun.sleep(${wait});`,
    "over: Bun.sleepSync": `Bun.sleepSync(${wait});`,
    "over: timeouts that add up": `for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, ${Math.ceil(wait / 2)}));`,
  };
  const dir = mkdtempSync(join(tmpdir(), "test-cost-"));
  try {
    const body = Object.entries(probes)
      .map(([name, code]) => `test(${JSON.stringify(name)}, async () => { ${code} });`)
      .join("\n");
    // A library in node_modules sets its own timers (Playwright does inside waitForTimeout); those are not counted twice.
    mkdirSync(join(dir, "node_modules/slow-lib"), { recursive: true });
    writeFileSync(
      join(dir, "node_modules/slow-lib/index.js"),
      "export const waits = (ms) => new Promise((r) => setTimeout(r, ms));\n",
    );
    writeFileSync(
      join(dir, "node_modules/slow-lib/package.json"),
      '{"name":"slow-lib","main":"index.js","type":"module"}',
    );
    const file = join(dir, "probe.test.ts");
    writeFileSync(
      file,
      `import { test } from "bun:test";\nimport { execFileSync, spawnSync } from "node:child_process";\n${body}\n`,
    );
    // The probe sits outside the repository, so no list line applies to it.
    const p = Bun.spawn([process.execPath, "test", "--preload", PRELOAD, file], {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    const said = out + err;
    // Bun prints a line for each failure only, so the quiet test is shown by the count of passes.
    for (const name of Object.keys(probes).filter((n) => !n.startsWith("quiet"))) {
      expect(said, name).toContain(`(fail) ${name}`);
    }
    expect(said).not.toContain("(fail) quiet");
    expect(said).toMatch(/\b2 pass\b/);
    expect(said).toMatch(new RegExp(`\\b${Object.keys(probes).length - 2} fail\\b`));
    expect(said).toContain("test cost budget");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the list of old offenders only shrinks, and holds only files that exist and still need a line", () => {
  const files = Object.keys(listed);
  expect(files.length).toBeLessThanOrEqual(MOST_LISTED_FILES);
  for (const file of files) {
    expect(existsSync(join(ROOT, file)), `${file} is listed but gone: remove its line`).toBe(true);
    expect(isStale(listed[file]!), `${file} is within the budget: remove its line`).toBe(false);
  }
});
