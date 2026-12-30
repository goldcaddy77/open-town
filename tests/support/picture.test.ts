// The picture check and the command that makes pictures, without a browser or a database.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { refreshPictures } from "../../scripts/pictures";
import { blockDiff, comparePicture, making, meanDiff } from "./picture";

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "opentown-picture-test-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function flat(value: number): PNG {
  const png = new PNG({ width: 4, height: 4 });
  png.data.fill(value);
  return png;
}

test("a missing picture fails and is not written", () => {
  const path = join(tmp, "a.png");
  expect(() => comparePicture(path, flat(100), false)).toThrow("No committed picture");
  expect(existsSync(path)).toBe(false);
});

test("a made picture passes, and one that looks different fails", () => {
  const path = join(tmp, "a.png");
  comparePicture(path, flat(100), true);
  comparePicture(path, flat(100), false);
  expect(() => comparePicture(path, flat(101), false)).toThrow("differs from the render by 1.00");
});

test("a check on GitHub refuses to make pictures", () => {
  expect(making({})).toBe(false);
  expect(making({ OPENTOWN_UPDATE_GOLDEN: "1" })).toBe(true);
  expect(() => making({ OPENTOWN_UPDATE_GOLDEN: "1", CI: "true" })).toThrow("never write its own pictures");
});

function git(cwd: string, ...args: string[]): string {
  const id = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  const r = Bun.spawnSync(["git", ...id, ...args], { cwd });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.toString().trim();
}

/** A bare origin with main and a branch `look`, and a clone of it. */
function repo() {
  const origin = join(tmp, "origin.git");
  const clone = join(tmp, "clone");
  git(tmp, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(tmp, "clone", "--quiet", origin, clone);
  git(clone, "config", "user.name", "t");
  git(clone, "config", "user.email", "t@example.com");
  git(clone, "checkout", "--quiet", "-B", "main");
  git(clone, "commit", "--quiet", "--allow-empty", "-m", "start");
  const commit = (branch: string, files: Record<string, string>) => {
    git(clone, "checkout", "--quiet", branch);
    mkdirSync(join(clone, "tests/golden"), { recursive: true });
    for (const [f, text] of Object.entries(files)) writeFileSync(join(clone, f), text);
    git(clone, "add", "--all");
    git(clone, "commit", "--quiet", "-m", "x");
    git(clone, "push", "--quiet", "origin", branch);
  };
  commit("main", { "code.txt": "1", "tests/golden/a.png": "old" });
  git(clone, "branch", "look");
  git(clone, "push", "--quiet", "origin", "look");
  const refresh = (render: (dir: string) => void) =>
    refreshPictures({ clone, branch: "look", base: "main", render: async (d) => render(d) });
  const pushed = (path: string) => git(origin, "show", `look:${path}`);
  return { origin, clone, commit, refresh, pushed };
}

test("the command pushes only pictures, and pushes nothing when none changed", async () => {
  const r = repo();
  const before = git(r.origin, "rev-parse", "look");
  expect(await r.refresh((d) => writeFileSync(join(d, "tests/golden/a.png"), "old"))).toEqual([]);
  expect(git(r.origin, "rev-parse", "look")).toBe(before);
  const changed = await r.refresh((d) => {
    writeFileSync(join(d, "tests/golden/b.png"), "new");
    writeFileSync(join(d, "code.txt"), "stray");
  });
  expect(changed).toEqual(["tests/golden/b.png"]);
  expect(r.pushed("tests/golden/b.png")).toBe("new");
  expect(r.pushed("code.txt")).toBe("1");
  // Its temporary checkout is gone.
  expect(git(r.clone, "worktree", "list").split("\n")).toHaveLength(1);
});

test("a picture changed on both main and the branch is rendered again, not left in conflict", async () => {
  const r = repo();
  r.commit("look", { "tests/golden/a.png": "mine" });
  r.commit("main", { "tests/golden/a.png": "theirs", "code.txt": "2" });
  const changed = await r.refresh((d) => {
    expect(readFileSync(join(d, "code.txt"), "utf8")).toBe("2");
    writeFileSync(join(d, "tests/golden/a.png"), "both");
  });
  expect(changed).toEqual(["tests/golden/a.png"]);
  expect(r.pushed("tests/golden/a.png")).toBe("both");
});

test("a conflict in code stops the command, and a failed render pushes nothing", async () => {
  const r = repo();
  r.commit("look", { "code.txt": "mine" });
  const before = git(r.origin, "rev-parse", "look");
  const fail = () => {
    throw new Error("no render");
  };
  await expect(r.refresh(fail)).rejects.toThrow("no render");
  r.commit("main", { "code.txt": "theirs" });
  await expect(r.refresh(() => {})).rejects.toThrow("does not merge with main");
  expect(git(r.origin, "rev-parse", "look")).toBe(before);
});

/** A 64 x 64 grey picture with `paint` applied to each pixel's value. */
function grey(paint: (x: number, y: number) => number): PNG {
  const png = new PNG({ width: 64, height: 64 });
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 64; x++) {
      const i = (y * 64 + x) * 4;
      png.data[i] = png.data[i + 1] = png.data[i + 2] = paint(x, y);
      png.data[i + 3] = 255;
    }
  return png;
}

test("grain that averages out within a block passes", () => {
  const base = grey(() => 100);
  const grainy = grey((x, y) => 100 + ((x + y) % 2 === 0 ? 3 : -3));
  expect(meanDiff(base, grainy)).toBe(3);
  expect(blockDiff(base, grainy)).toBeLessThan(0.1);
  const path = join(tmp, "g.png");
  writeFileSync(path, PNG.sync.write(base));
  comparePicture(path, grainy, false);
});

test("a door-size patch keeps its score, and a tree-size patch fails", () => {
  const base = grey(() => 100);
  const patch = (w: number, h: number, v: number) => grey((x, y) => (x < w && y < h ? v : 100));
  const door = patch(8, 16, 140);
  expect(blockDiff(base, door)).toBeGreaterThan(meanDiff(base, door) * 0.9);
  expect(blockDiff(base, door)).toBeLessThan(meanDiff(base, door) * 1.1);
  const tree = patch(24, 32, 140);
  expect(blockDiff(base, tree)).toBeGreaterThan(0.1);
  const path = join(tmp, "t.png");
  writeFileSync(path, PNG.sync.write(base));
  expect(() => comparePicture(path, tree, false)).toThrow("differs from the render");
});

test("blocks at the right and bottom edge average what they have", () => {
  const a = new PNG({ width: 10, height: 10 });
  const b = new PNG({ width: 10, height: 10 });
  b.data.fill(10);
  expect(blockDiff(a, b)).toBe(10);
});
