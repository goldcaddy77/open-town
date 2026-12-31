// Fails when a pack this branch changed does not carry a version higher than main's:
//   bun core/scripts/check-pack-versions.ts [MAIN_REF]
// With no ref it fetches origin's main with enough history to find where this branch left it, so the
// answer is against main as it is now. Offline and outside CI it falls back to a local main.
import { spawnSync } from "node:child_process";
import { packVersionProblems } from "../src/pack-versions";

const run = (args: string[]) => spawnSync("git", args, { encoding: "utf8" });
let ref = process.argv[2];
if (!ref) {
  const f = run(["fetch", "--quiet", "--depth=1000", "origin", "main"]);
  if (f.status === 0) {
    ref = run(["rev-parse", "FETCH_HEAD"]).stdout.trim();
    // A pull request checkout is one shallow merge commit; deepen it so the merge base can be found.
    if (
      run(["merge-base", "HEAD", ref]).status !== 0 &&
      run(["rev-parse", "--is-shallow-repository"]).stdout.trim() === "true"
    ) {
      const headRef =
        process.env.GITHUB_REF ||
        run(["symbolic-ref", "-q", "HEAD"]).stdout.trim() ||
        run(["rev-parse", "HEAD"]).stdout.trim();
      run(["fetch", "--quiet", "--depth=1000", "origin", headRef]);
    }
  } else if (process.env.CI) throw new Error(`cannot read main to compare pack versions: ${f.stderr.trim()}`);
  else
    ref = ["origin/main", "main"].find(
      (r) => run(["rev-parse", "--verify", "-q", `${r}^{commit}`]).status === 0,
    );
  if (!ref) throw new Error("cannot read main to compare pack versions: no origin/main or main here");
}
const problems = packVersionProblems(process.cwd(), ref);
for (const p of problems) console.error(p.message);
if (problems.length) process.exit(1);
console.log("pack versions are free");
