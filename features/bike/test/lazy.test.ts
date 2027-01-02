// The bike's code, and Open Cambridge's files it imports, are fetched only when the mode is picked: nothing that
// loads with the page imports them. (The glob that makes every feature a file of its own, and that no other
// feature's folder is imported, is held for every feature in tests/guards/lazy-features.test.ts.)
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../../..");
const THEIRS = /viewer\/(bike|ride-controls)(\.mjs|\.js)?["']/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (["node_modules", "test", "dist", "oc", "pascal"].includes(e.name)) return [];
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|js|mjs|html)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}

test("no code that loads with the page imports their bike or its controls", () => {
  const offenders: string[] = [];
  for (const dir of [
    "contracts",
    "core",
    "engine",
    "site",
    "scripts",
    "features/walk",
    "features/minimap",
    "features/row",
  ]) {
    if (!existsSync(join(ROOT, dir))) continue;
    for (const f of sources(join(ROOT, dir)))
      if (THEIRS.test(readFileSync(f, "utf8").replace(/^\s*\/\/.*$/gm, "")))
        offenders.push(f.slice(ROOT.length + 1));
  }
  expect(offenders).toEqual([]);
});

test("the bike feature is the one that imports them, and its package is no dependency of the page", () => {
  const own = sources(join(ROOT, "features/bike/src"))
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
  expect(own).toMatch(/viewer\/bike\.mjs/);
  expect(own).toMatch(/viewer\/ride-controls\.js/);
  for (const dir of ["contracts", "core", "engine", "site"])
    expect(readFileSync(join(ROOT, dir, "package.json"), "utf8")).not.toContain("@opentown/feature-bike");
});
