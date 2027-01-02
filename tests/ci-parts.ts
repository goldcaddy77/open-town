// Which test files each GitHub job runs (.github/workflows/check.yml). tests/guards/ci-parts.test.ts holds that
// every test runs in exactly one job. `bun run check` does not use this: it runs everything.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");

// The parts are balanced by the time each file of tests/e2e took on GitHub. A new file needs no line here: its
// name puts it in a part. List it in the shortest part when the parts drift apart.
export const BROWSER_PARTS: string[][] = [
  ["testville", "first-frame", "hill", "year-filter", "bike", "mode-switcher"],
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
  ["uneven-block", "testville", "wires", "first-frame", "links", "speed", "mode-switcher"],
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

const e2eNames = () =>
  testFiles()
    .filter((f) => f.startsWith("tests/e2e/"))
    .map((f) => f.slice("tests/e2e/".length, -".test.ts".length));

/** The parts with every file of tests/e2e in exactly one: where it is listed, else where its name falls. */
export function fillParts(listed: string[][], names = e2eNames()): string[][] {
  const parts = listed.map((part) => part.filter((n) => names.includes(n)));
  const known = new Set(listed.flat());
  for (const n of names) if (!known.has(n)) parts[Bun.hash.crc32(n) % parts.length]!.push(n);
  return parts;
}

/** What `bun test` is given for one job. A picture test is one whose name holds "picture: ". */
export function jobArgs(job: string, part?: number): string[] {
  const paths = (files: string[]) => files.map((f) => `./${f}`);
  if (job === "quick") return paths(quickFiles());
  const parts = job === "browser" ? BROWSER_PARTS : job === "pictures" ? PICTURE_PARTS : undefined;
  const names = parts && fillParts(parts)[(part ?? 0) - 1];
  // `bun test` with no file would run them all.
  if (!names?.length) throw new Error(`no tests for job "${job}" part ${part}`);
  const filter = job === "pictures" ? "picture: " : "^(?!.*picture: )";
  return [...paths(names.map(e2eFile)), "-t", filter];
}
