// A mode other than the base one (rowing) loads only when someone taps its button, so the first picture is no
// slower and the opening download no bigger. The static half of that: the site finds features by a lazy glob
// and nothing outside a feature's own folder imports it, so the bundler splits every feature into its own file
// that the page fetches on a tap.
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const featureIds = readdirSync(join(ROOT, "features"), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(ROOT, "features", d.name, "src/feature.ts")))
  .map((d) => d.name);

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "test", "dist", "oc", "pascal"].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.(ts|js|html)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}

test("the row feature is one of the features the glob finds", () => {
  expect(featureIds).toContain("row");
});

test("the site finds features with a lazy glob, never an eager one", () => {
  const main = readFileSync(join(ROOT, "site/src/main.ts"), "utf8");
  expect(main).toContain(
    'import.meta.glob<{ default: FeatureDefinition }>("../../features/*/src/feature.ts")',
  );
  expect(main).not.toMatch(/eager\s*:\s*true/);
});

test("no code outside a feature's own folder imports it, so none is in the opening download", () => {
  const offenders: string[] = [];
  for (const dir of ["contracts", "core", "engine", "site", "scripts"]) {
    if (!existsSync(join(ROOT, dir))) continue;
    for (const f of sources(join(ROOT, dir))) {
      const text = readFileSync(f, "utf8");
      for (const id of featureIds)
        if (new RegExp(`@opentown/feature-${id}\\b|features/${id}/`).test(text.replace(/^\s*\/\/.*$/gm, "")))
          offenders.push(`${f.slice(ROOT.length + 1)} names the ${id} feature`);
    }
  }
  // The site's glob names the folder pattern, not a feature.
  expect(offenders).toEqual([]);
});

test("no package depends on the row feature, so it is never pulled into the bundle by an import", () => {
  for (const dir of ["contracts", "core", "engine", "site"]) {
    const pkg = readFileSync(join(ROOT, dir, "package.json"), "utf8");
    expect(pkg).not.toContain("@opentown/feature-row");
  }
});
