import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareVersions, nextVersion, packVersionProblems } from "../src/pack-versions";

const repo = mkdtempSync(join(tmpdir(), "pack-versions-"));
const git = (...a: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, encoding: "utf8" });
const writePack = (name: string, version: string, note: string) => {
  mkdirSync(join(repo, "packs", name), { recursive: true });
  writeFileSync(
    join(repo, "packs", name, "pack.json"),
    JSON.stringify({ name, version, kind: "layer", title: "t" }),
  );
  writeFileSync(join(repo, "packs", name, "data.txt"), note);
};
const commit = (msg: string) => {
  git("add", "-A");
  git("commit", "-q", "-m", msg);
};

beforeAll(() => {
  git("init", "-q", "-b", "main");
  writePack("core", "1.0.11", "a");
  writePack("quiet", "2.0.0", "q");
  commit("start");
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

test("two branches that take the same version: the second is refused once the first has landed", () => {
  git("checkout", "-q", "-b", "first");
  writePack("core", "1.0.12", "first");
  commit("first");
  git("checkout", "-q", "main");
  git("checkout", "-q", "-b", "second");
  writePack("core", "1.0.12", "second");
  commit("second");
  // Before the first lands, the second is fine against main.
  expect(packVersionProblems(repo, "main")).toEqual([]);
  git("checkout", "-q", "main");
  git("merge", "-q", "--ff-only", "first");
  git("checkout", "-q", "second");
  const problems = packVersionProblems(repo, "main");
  expect(problems).toHaveLength(1);
  expect(problems[0]).toMatchObject({ pack: "core", mainVersion: "1.0.12", nextVersion: "1.0.13" });
  expect(problems[0]!.message).toContain("core");
  expect(problems[0]!.message).toContain("1.0.12");
  expect(problems[0]!.message).toContain("1.0.13");
  // With the next free number it passes.
  writePack("core", "1.0.13", "second");
  commit("bump");
  expect(packVersionProblems(repo, "main")).toEqual([]);
});

test("a pack that did not change needs no bump, and a new pack needs none", () => {
  git("checkout", "-q", "main");
  git("checkout", "-q", "-b", "other");
  writePack("fresh", "0.1.0", "n");
  commit("new pack only");
  expect(packVersionProblems(repo, "main")).toEqual([]);
});

test("version order: numbers, not text; a release outranks its pre-release", () => {
  expect(compareVersions("1.0.10", "1.0.9")).toBeGreaterThan(0);
  expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBeLessThan(0);
  expect(nextVersion("1.0.12")).toBe("1.0.13");
});

test("a branch that never touched a pack stays green after main bumps it", () => {
  git("checkout", "-q", "main");
  git("checkout", "-q", "-b", "docs");
  writeFileSync(join(repo, "README.md"), "docs");
  commit("docs only");
  git("checkout", "-q", "main");
  writePack("quiet", "2.0.1", "bumped on main");
  commit("main bumps quiet");
  git("checkout", "-q", "docs");
  expect(packVersionProblems(repo, "main")).toEqual([]);
});

test("a changed file other than pack.json needs a bump, and a lower version is refused", () => {
  git("checkout", "-q", "main");
  git("checkout", "-q", "-b", "datafile");
  writeFileSync(join(repo, "packs", "quiet", "data.txt"), "edited");
  commit("data only");
  expect(packVersionProblems(repo, "main")).toMatchObject([
    { pack: "quiet", mainVersion: "2.0.1", nextVersion: "2.0.2" },
  ]);
  writePack("quiet", "2.0.0", "edited");
  commit("lower");
  expect(packVersionProblems(repo, "main")).toHaveLength(1);
});

test("a ref that is not a commit is an error, not a pass", () => {
  expect(() => packVersionProblems(repo, "no-such-ref")).toThrow("no-such-ref");
});

test("pre-releases of one number compare by their identifiers", () => {
  expect(compareVersions("1.0.0-rc.2", "1.0.0-rc.1")).toBeGreaterThan(0);
  expect(compareVersions("1.0.0-rc.2", "1.0.0-rc.10")).toBeLessThan(0);
  expect(compareVersions("1.0.0-rc.1", "1.0.0-rc.1")).toBe(0);
});
