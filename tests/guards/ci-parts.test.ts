// The check on GitHub is split into jobs. Every test must still run, once, and `check` must be red unless
// every job passed.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BROWSER_PARTS, e2eFile, jobArgs, PICTURE_PARTS, quickFiles, testFiles } from "../ci-parts";

const ROOT = join(import.meta.dir, "../..");

interface Job {
  needs?: string | string[];
  if?: string;
  strategy?: { matrix: { part: number[] } };
  steps: { run?: string; env?: Record<string, string> }[];
}
const workflow = Bun.YAML.parse(readFileSync(join(ROOT, ".github/workflows/check.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const { jobs } = workflow;
const needs = (id: string) => [jobs[id]!.needs ?? []].flat();

const e2e = () => testFiles().filter((f) => f.startsWith("tests/e2e/"));

for (const [name, parts] of [
  ["browser", BROWSER_PARTS],
  ["picture", PICTURE_PARTS],
] as const)
  test(`every tests/e2e file is in exactly one ${name} part`, () => {
    expect(parts.flat().map(e2eFile).sort()).toEqual(e2e());
  });

test("the smoke, quick and browser test files are all the test files, none twice", () => {
  const all = testFiles();
  const smoke = all.filter((f) => f.startsWith("tests/smoke/"));
  expect(smoke.length).toBeGreaterThan(0);
  expect([...smoke, ...quickFiles(), ...e2e()].sort()).toEqual(all);
});

test("a browser part and a picture part split a file's tests by name, none in both", () => {
  const filter = (job: string) => new RegExp(jobArgs(job, 1).at(-1)!);
  for (const name of ["picture: a.png", "a group picture: a.png", "a tap opens the house"])
    expect([filter("browser"), filter("pictures")].filter((f) => f.test(name))).toHaveLength(1);
});

test("GitHub runs every part", () => {
  const numbers = (parts: string[][]) => parts.map((_, i) => i + 1);
  expect(jobs.browser!.strategy!.matrix.part).toEqual(numbers(BROWSER_PARTS));
  expect(jobs["picture-parts"]!.strategy!.matrix.part).toEqual(numbers(PICTURE_PARTS));
  const part = ["$", "{{ matrix.part }}"].join("");
  const runs = Object.values(jobs).flatMap((j) => j.steps.map((s) => s.run ?? ""));
  for (const command of [
    "bun run smoke",
    "bun scripts/ci-tests.ts quick",
    `bun scripts/ci-tests.ts browser ${part}`,
    `bun scripts/ci-tests.ts pictures ${part}`,
  ])
    expect(runs).toContain(command);
});

test("check needs every job, and runs even when one of them failed", () => {
  expect(needs("check").sort()).toEqual(["browser", "pictures", "quick", "smoke"]);
  expect(needs("pictures")).toEqual(["picture-parts"]);
  for (const id of ["check", "pictures"]) expect(jobs[id]!.if).toBe("always()");
});

for (const id of ["check", "pictures"])
  test(`${id} is red unless each job it needs succeeded`, async () => {
    const step = jobs[id]!.steps.find((s) => s.env)!;
    const names = Object.keys(step.env!);
    expect(Object.values(step.env!)).toEqual(needs(id).map((n) => `\${{ needs.${n}.result }}`));
    const exit = (results: string[]) =>
      Bun.spawn(["bash", "-e", "-c", step.run!], {
        env: Object.fromEntries(names.map((n, i) => [n, results[i]!])),
        stdout: "ignore",
        stderr: "ignore",
      }).exited;
    const passed = names.map(() => "success");
    expect(await exit(passed)).toBe(0);
    for (const bad of ["failure", "cancelled", "skipped", ""])
      for (let i = 0; i < names.length; i++)
        expect(await exit(passed.map((r, j) => (j === i ? bad : r)))).not.toBe(0);
  });
