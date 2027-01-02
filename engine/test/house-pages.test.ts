import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BUILDERS } from "../src/house/parts";

const root = resolve(import.meta.dir, "../..");

test("every part kind with a builder has its page under docs/house", () => {
  const missing = Object.keys(BUILDERS).filter((kind) => !existsSync(join(root, "docs/house", `${kind}.md`)));
  expect(missing.map((kind) => `docs/house/${kind}.md`)).toEqual([]);
});

test("two branches from one commit, each adding a part kind and its page, merge with no conflict", () => {
  const dir = mkdtempSync(join(tmpdir(), "house-merge-"));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
      {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  try {
    git("init", "-q", "-b", "base");
    mkdirSync(join(dir, "engine/src/house/parts"), { recursive: true });
    mkdirSync(join(dir, "docs/house"), { recursive: true });
    cpSync(join(root, ".gitattributes"), join(dir, ".gitattributes"));
    cpSync(join(root, "engine/src/house/parts/index.ts"), join(dir, "engine/src/house/parts/index.ts"));
    cpSync(join(root, "docs/house.md"), join(dir, "docs/house.md"));
    git("add", ".gitattributes", "engine", "docs");
    git("commit", "-q", "-m", "base");
    const add = (kind: string) => {
      git("checkout", "-q", "-b", kind, "base");
      const file = join(dir, "engine/src/house/parts/index.ts");
      const src = readFileSync(file, "utf8")
        .replace(
          'import type { Builder } from "./types";',
          `import { ${kind} } from "./${kind}";\nimport type { Builder } from "./types";`,
        )
        .replace(/\n\};\s*$/, `\n  ${kind},\n};\n`);
      expect(src).toContain(`  ${kind},\n};`);
      expect(src).toContain(`import { ${kind} } from`);
      writeFileSync(file, src);
      mkdirSync(join(dir, "docs/house"), { recursive: true });
      writeFileSync(join(dir, "docs/house", `${kind}.md`), `# ${kind}\n`);
      git("add", "engine", "docs");
      git("commit", "-q", "-m", kind);
    };
    add("alpha");
    add("beta");
    git("checkout", "-q", "alpha");
    git("merge", "--no-edit", "beta");
    const merged = readFileSync(join(dir, "engine/src/house/parts/index.ts"), "utf8");
    for (const kind of ["alpha", "beta"]) {
      expect(merged).toContain(`import { ${kind} } from "./${kind}";`);
      expect(merged).toContain(`  ${kind},\n`);
      expect(existsSync(join(dir, "docs/house", `${kind}.md`))).toBe(true);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
