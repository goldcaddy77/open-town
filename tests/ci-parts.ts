// Which test files each GitHub job runs (.github/workflows/check.yml). tests/guards/ci-parts.test.ts holds that
// every test runs in exactly one job. `bun run check` does not use this: it runs everything.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");

// Every file of tests/e2e is in one of these parts and in one of PICTURE_PARTS: put a new one in the
// shortest of each. They are balanced by the time each file took on GitHub.
export const BROWSER_PARTS: string[][] = [
  ["testville", "first-frame", "hill", "year-filter"],
  ["uneven-block", "speed", "paint", "view-report", "yard-house"],
  [
    "links",
    "streamed-slope",
    "backdrop",
    "made-house",
    "things-pick",
    "houses",
    "wires",
    "trees",
    "house-blocks",
  ],
];

export const PICTURE_PARTS: string[][] = [
  ["uneven-block", "testville", "wires", "first-frame", "links", "speed"],
  [
    "house-blocks",
    "backdrop",
    "made-house",
    "streamed-slope",
    "hill",
    "paint",
    "houses",
    "yard-house",
    "trees",
    "things-pick",
    "view-report",
    "year-filter",
  ],
];

export const e2eFile = (name: string) => `tests/e2e/${name}.test.ts`;

/** Every file `bun run test` runs: the test files under the folders its script names. */
export function testFiles(): string[] {
  const script: string = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts.test;
  const roots = script.split(" ").filter((a) => a.startsWith("./"));
  const glob = new Bun.Glob("**/*{.test,_test,.spec,_spec}.{ts,tsx,js,jsx,mjs,cjs,mts,cts}");
  return roots
    .flatMap((root) =>
      [...glob.scanSync({ cwd: join(ROOT, root) })].map((f) => relative(ROOT, join(ROOT, root, f))),
    )
    .filter((f) => !f.split("/").includes("node_modules"))
    .sort();
}

/** The tests that need no browser: all but the smoke test and the browser tests. */
export const quickFiles = () =>
  testFiles().filter((f) => !f.startsWith("tests/e2e/") && !f.startsWith("tests/smoke/"));

/** What `bun test` is given for one job. A picture test is one whose name holds "picture: ". */
export function jobArgs(job: string, part?: number): string[] {
  const paths = (files: string[]) => files.map((f) => `./${f}`);
  if (job === "quick") return paths(quickFiles());
  const parts = job === "browser" ? BROWSER_PARTS : job === "pictures" ? PICTURE_PARTS : undefined;
  const names = parts?.[(part ?? 0) - 1];
  if (!names) throw new Error(`no tests for job "${job}" part ${part}`);
  const filter = job === "pictures" ? "picture: " : "^(?!.*picture: )";
  return [...paths(names.map(e2eFile)), "-t", filter];
}
