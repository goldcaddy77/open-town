// A pack that differs from main's must carry a higher version than main's. Installing stores changed
// content under a number already installed with a content suffix, but two branches that took the same
// number would still make the second one's release name differ from its pack.json. This compares against main as it is when the check runs.
import { spawnSync } from "node:child_process";
import { PackManifest } from "@opentown/contracts";

export interface VersionProblem {
  pack: string;
  mainVersion: string;
  nextVersion: string;
  message: string;
}

const git = (repo: string, args: string[]) => {
  const r = spawnSync("git", args, { cwd: repo, encoding: "utf8", maxBuffer: 1 << 26 });
  return { ok: r.status === 0, out: r.stdout.trim() };
};

const parts = (v: string) => v.split("-")[0]!.split(".").map(Number);

/** Negative when a is lower than b. A release outranks a pre-release of the same numbers. */
export function compareVersions(a: string, b: string): number {
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  const [preA, preB] = [a.includes("-"), b.includes("-")];
  if (preA !== preB) return preA ? -1 : 1;
  if (!preA) return 0;
  // Both pre-releases: dot-separated identifiers, numbers by value, a number below text, a shorter list below a longer.
  const [ia, ib] = [a.slice(a.indexOf("-") + 1).split("."), b.slice(b.indexOf("-") + 1).split(".")];
  for (let i = 0; i < Math.max(ia.length, ib.length); i++) {
    const [x, y] = [ia[i], ib[i]];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const [nx, ny] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (nx && ny) return Number(x) - Number(y);
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** The next free number after main's: its patch number plus one. */
export function nextVersion(v: string): string {
  const [major, minor, patch] = parts(v);
  return `${major}.${minor}.${patch! + 1}`;
}

/**
 * Every pack under `packs/` that this branch changed since it left `mainRef` and whose version is not
 * higher than the one on `mainRef`. A pack this branch did not touch, or a new one, is fine, so a branch
 * stays green when main bumps a pack the branch never edited.
 */
export function packVersionProblems(repo: string, mainRef: string): VersionProblem[] {
  const mainCommit = git(repo, ["rev-parse", "--verify", "-q", `${mainRef}^{commit}`]);
  if (!mainCommit.ok) throw new Error(`cannot compare pack versions: ${mainRef} is not a commit here`);
  const headCommit = git(repo, ["rev-parse", "HEAD"]).out;
  const base = git(repo, ["merge-base", "HEAD", mainCommit.out]);
  // Everything on this branch is already on main: it has nothing to bump.
  if (base.ok && base.out === headCommit) return [];
  const names = git(repo, ["ls-tree", "--name-only", "HEAD", "packs/"]).out.split("\n").filter(Boolean);
  const problems: VersionProblem[] = [];
  for (const dir of names) {
    const mainTree = git(repo, ["rev-parse", "--verify", "-q", `${mainCommit.out}:${dir}`]);
    const headTree = git(repo, ["rev-parse", `HEAD:${dir}`]);
    if (!mainTree.ok || mainTree.out === headTree.out) continue;
    if (base.ok) {
      const baseTree = git(repo, ["rev-parse", "--verify", "-q", `${base.out}:${dir}`]);
      if (baseTree.ok && baseTree.out === headTree.out) continue;
    }
    const f = git(repo, ["show", `HEAD:${dir}/pack.json`]);
    const m = git(repo, ["show", `${mainCommit.out}:${dir}/pack.json`]);
    if (!f.ok || !m.ok) continue;
    const onHead = PackManifest.parse(JSON.parse(f.out));
    // Main's file is read for its version only: a change to the manifest schema must not break the check.
    const mainVersion = String((JSON.parse(m.out) as { version?: unknown }).version);
    if (compareVersions(onHead.version, mainVersion) > 0) continue;
    const next = nextVersion(mainVersion);
    problems.push({
      pack: onHead.name,
      mainVersion,
      nextVersion: next,
      message: `pack ${onHead.name} changed but is still ${onHead.version}; main is at ${mainVersion}, so bump "version" in ${dir}/pack.json to ${next} or higher`,
    });
  }
  return problems;
}
