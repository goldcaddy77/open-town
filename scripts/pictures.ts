// Renders a pull request's committed pictures (tests/golden) and pushes them to its branch.
//   bun scripts/pictures.ts PULL_REQUEST_NUMBER
// A pull request built by the Factory gets its pictures from the Factory; this command is only for pull
// requests a person made. Run it on the Mini, where the pictures are made. It works in its own temporary checkout, on the
// branch with main merged in, because that is what the pull request's check renders.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = "goldcaddy77/open-town";
const PICTURES = "tests/golden";

async function run(cwd: string, cmd: string[]): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  return { code, out: out.trim(), err: err.trim() };
}

async function must(cwd: string, ...cmd: string[]): Promise<string> {
  const r = await run(cwd, cmd);
  if (r.code !== 0) throw new Error(`${cmd.join(" ")} failed:\n${r.err || r.out}`);
  return r.out;
}

export interface Refresh {
  /** Any clone of the repository; its own files and branch are left alone. */
  clone: string;
  branch: string;
  base: string;
  /** Renders the pictures of the checkout at `dir` into its tests/golden. Throws when it cannot. */
  render: (dir: string) => Promise<void>;
}

/** Renders the branch's pictures and pushes those that changed. Returns their paths, [] when none did. */
export async function refreshPictures({ clone, branch, base, render }: Refresh): Promise<string[]> {
  const dir = join(mkdtempSync(join(tmpdir(), "opentown-pictures-")), "checkout");
  try {
    await must(clone, "git", "fetch", "--quiet", "origin", branch, base);
    const [head, main] = await Promise.all(
      [branch, base].map(
        async (b) => (await must(clone, "git", "ls-remote", "origin", `refs/heads/${b}`)).split("\t")[0]!,
      ),
    );
    await must(clone, "git", "worktree", "add", "--quiet", "--detach", dir, head!);
    const merge = await run(dir, ["git", "merge", "--quiet", "--no-edit", main!]);
    if (merge.code !== 0) {
      const lines = (out: string) => out.split("\n").filter(Boolean);
      const stuck = lines(await must(dir, "git", "diff", "--name-only", "--diff-filter=U"));
      // Two branches that both changed a picture always conflict, and the render settles it.
      if (!stuck.length || stuck.some((f) => !f.startsWith(`${PICTURES}/`) || !f.endsWith(".png")))
        throw new Error(
          `${branch} does not merge with ${base}; fix that first:\n${stuck.join("\n") || merge.err}`,
        );
      await must(dir, "git", "rm", "--quiet", "--force", "--", ...stuck);
      await must(dir, "git", "commit", "--quiet", "--no-edit");
      // A picture whose test is gone is not rendered again, and stays removed.
    }
    const merged = await must(dir, "git", "rev-parse", "HEAD");
    // Removing the last picture takes its folder along.
    mkdirSync(join(dir, PICTURES), { recursive: true });
    await render(dir);
    await must(dir, "git", "add", "--all", "--", PICTURES);
    const staged = await must(dir, "git", "diff", "--cached", "--name-only");
    const changed = staged.split("\n").filter(Boolean);
    if (changed.length) await must(dir, "git", "commit", "--quiet", "-m", "Render the pictures");
    else if (merge.code === 0) return [];
    // Never forced: if the branch moved while this ran, the push is refused and the command runs again.
    await must(dir, "git", "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
    return changed.length ? changed : [`(conflict settled at ${merged.slice(0, 8)})`];
  } finally {
    await run(clone, ["git", "worktree", "remove", "--force", dir]);
    rmSync(join(dir, ".."), { recursive: true, force: true });
  }
}

/** Runs only the picture tests of a checkout, in the mode that writes what they render. */
async function renderCheckout(dir: string): Promise<void> {
  await must(dir, "bun", "install", "--frozen-lockfile");
  await must(join(dir, "site"), "bunx", "playwright-core", "install", "chromium-headless-shell");
  const env: Record<string, string | undefined> = {
    ...process.env,
    OPENTOWN_UPDATE_GOLDEN: "1",
    // Only the server is used: each run makes its own database and drops it.
    OPENTOWN_TEST_DATABASE_URL:
      process.env.OPENTOWN_TEST_DATABASE_URL ?? "postgres://localhost:5432/opentown_pictures_test",
  };
  // Pictures show the invented town and nothing else.
  delete env.OPENTOWN_PACK_DIRS;
  delete env.CI;
  const p = Bun.spawn(["bun", "test", "./tests/e2e", "-t", "picture: "], {
    cwd: dir,
    env,
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await p.exited) !== 0) throw new Error("the picture tests failed, so nothing was pushed");
}

if (import.meta.main) {
  const pr = process.argv[2];
  if (!pr || !/^\d+$/.test(pr)) throw new Error("usage: bun scripts/pictures.ts PULL_REQUEST_NUMBER");
  const clone = join(import.meta.dir, "..");
  const origin = await must(clone, "git", "remote", "get-url", "origin");
  if (!origin.replace(/\.git$/, "").endsWith(REPO)) throw new Error(`origin is ${origin}, not ${REPO}`);
  const fields = "state,isCrossRepository,headRefName,baseRefName";
  const info = JSON.parse(await must(clone, "gh", "pr", "view", pr, "--repo", REPO, "--json", fields));
  if (info.state !== "OPEN") throw new Error(`pull request ${pr} is ${info.state.toLowerCase()}`);
  // Rendering runs the branch's code on this machine, so a stranger's fork is never rendered here.
  if (info.isCrossRepository)
    throw new Error(`pull request ${pr} comes from a fork; not running its code here`);
  const changed = await refreshPictures({
    clone,
    branch: info.headRefName,
    base: info.baseRefName,
    render: renderCheckout,
  });
  console.log(
    changed.length ? `Pushed to ${info.headRefName}:\n${changed.join("\n")}` : "Every picture is up to date.",
  );
}
