// The check on GitHub is split into jobs. Every test must still run, once, and `check` must be red unless
// every job passed.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BROWSER_PARTS,
  e2eFile,
  fillParts,
  jobArgs,
  PICTURE_PARTS,
  quickFiles,
  testFiles,
} from "../ci-parts";

const ROOT = join(import.meta.dir, "../..");

interface Job {
  needs?: string | string[];
  if?: string;
  "continue-on-error"?: unknown;
  strategy?: { matrix: { part: number[] } };
  steps: { if?: string; run?: string; env?: Record<string, string>; "continue-on-error"?: unknown }[];
}
const workflow = Bun.YAML.parse(readFileSync(join(ROOT, ".github/workflows/check.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const { jobs } = workflow;
const needs = (id: string) => [jobs[id]!.needs ?? []].flat();

/** The commands of a step, one a line; one that runs beside the next ends in `&` and a note of its process. */
const commands = (run = "") => run.split("\n").map((l) => l.replace(/ & \w+=\$!$/, "").trim());

const e2e = () => testFiles().filter((f) => f.startsWith("tests/e2e/"));

for (const [name, parts] of [
  ["browser", BROWSER_PARTS],
  ["picture", PICTURE_PARTS],
] as const)
  test(`every tests/e2e file is in exactly one ${name} part`, () => {
    expect(fillParts(parts).flat().map(e2eFile).sort()).toEqual(e2e());
  });

test("a new browser test file gets a part by itself, and a removed one leaves its part", () => {
  const listed = [["a", "gone"], ["b"]];
  const parts = fillParts(listed, ["a", "b", "new-one", "another"]);
  expect(parts.flat().sort()).toEqual(["a", "another", "b", "new-one"]);
  expect(parts[0]).toContain("a");
  expect(parts[1]).toContain("b");
  expect(fillParts(listed, ["a", "b", "new-one", "another"])).toEqual(parts);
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
  const runs = Object.values(jobs).flatMap((j) => j.steps.flatMap((s) => commands(s.run)));
  for (const command of [
    "bun run smoke",
    "bun scripts/ci-tests.ts quick",
    `bun scripts/ci-tests.ts browser ${part}`,
    `bun scripts/ci-tests.ts pictures ${part}`,
  ])
    expect(runs).toContain(command);
});

test("quick runs everything `bun run check` does besides the tests", () => {
  const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;
  const rest = (scripts.check as string).split(" && ").filter((c) => c !== "bun run test");
  expect(rest.length).toBeGreaterThan(0);
  const quick = jobs.quick!.steps.flatMap((s) => commands(s.run));
  for (const command of rest) expect(quick).toContain(command);
});

test("check waits for every job, runs even when one of them failed, and no failure is let pass", () => {
  const waited = new Set<string>();
  const follow = (id: string): void => {
    for (const n of needs(id)) {
      waited.add(n);
      follow(n);
    }
  };
  follow("check");
  expect([...waited, "check"].sort()).toEqual(Object.keys(jobs).sort());
  for (const [id, job] of Object.entries(jobs)) {
    if (job.needs) expect(job.if, id).toBe("always()");
    for (const part of [job, ...job.steps]) expect(part["continue-on-error"], id).toBeUndefined();
    // Only the repository guard, always the first step, may be skipped.
    for (const step of job.steps.slice(1)) expect(step.if, id).toBeUndefined();
  }
});

test("quick is red when the tests fail and when the pack check beside them fails", async () => {
  const step = jobs.quick!.steps.find((s) => s.run?.includes("packs:versions"))!;
  const bin = mkdtempSync(join(tmpdir(), "opentown-quick-"));
  try {
    const stub = '#!/bin/sh\ncase "$*" in *packs:versions*) exit $PACKS;; *) exit $TESTS;; esac\n';
    writeFileSync(join(bin, "bun"), stub, { mode: 0o755 });
    const red = async (PACKS: string, TESTS: string) => {
      const env = { PATH: `${bin}:${process.env.PATH}`, PACKS, TESTS };
      return (await Bun.spawn(["bash", "-e", "-c", step.run!], { env }).exited) !== 0;
    };
    expect(await red("0", "0")).toBe(false);
    expect(await red("3", "0")).toBe(true);
    expect(await red("0", "4")).toBe(true);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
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
