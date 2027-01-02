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
  // The one eager glob is the switcher's small `mode.ts` files; the feature code itself is never read eagerly.
  expect(main.match(/eager\s*:\s*true/g)?.length).toBe(1);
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

// The base mode loads with the page; every other feature is lazy.
const lazyIds = featureIds.filter((id) => id !== "walk");

test("no package depends on a lazy feature, so it is never pulled into the bundle by an import", () => {
  for (const dir of ["contracts", "core", "engine", "site"]) {
    const pkg = readFileSync(join(ROOT, dir, "package.json"), "utf8");
    for (const id of lazyIds) expect(pkg).not.toContain(`@opentown/feature-${id}`);
  }
});

test("a feature never imports another feature's folder, so a tap fetches only its own code", () => {
  const offenders: string[] = [];
  for (const id of featureIds)
    for (const f of sources(join(ROOT, "features", id))) {
      const text = readFileSync(f, "utf8").replace(/^\s*\/\/.*$/gm, "");
      for (const other of featureIds)
        if (other !== id && new RegExp(`@opentown/feature-${other}\\b|features/${other}/`).test(text))
          offenders.push(`${f.slice(ROOT.length + 1)} names the ${other} feature`);
    }
  expect(offenders).toEqual([]);
});

// The switcher lists a mode without loading its code, from a small file of its own that loads with the page.
test("a mode's switcher file is small and imports nothing of the mode, so the mode's code still waits for a pick", () => {
  const offenders: string[] = [];
  for (const id of featureIds) {
    const file = join(ROOT, "features", id, "src/mode.ts");
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    if (text.length > 2000) offenders.push(`${id}/src/mode.ts is over 2000 characters`);
    const imports = [...text.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    if (imports.some((i) => i !== "@opentown/engine")) offenders.push(`${id}/src/mode.ts imports ${imports}`);
  }
  expect(offenders).toEqual([]);
});

test("the site reads the switcher files with an eager glob and the code with a lazy one", () => {
  const main = readFileSync(join(ROOT, "site/src/main.ts"), "utf8");
  expect(main).toContain('"../../features/*/src/mode.ts", { eager: true }');
  expect(main).not.toMatch(/features\/\*\/src\/feature\.ts",\s*\{\s*eager/);
});

test("every mode feature has its switcher file beside its code, and walking has both", () => {
  const modes = featureIds.filter((id) => {
    const text = readFileSync(join(ROOT, "features", id, "src/feature.ts"), "utf8");
    return /kind:\s*"mode"/.test(text);
  });
  expect(modes).toContain("walk");
  expect(modes).toContain("row");
  expect(modes.filter((id) => !existsSync(join(ROOT, "features", id, "src/mode.ts")))).toEqual([]);
});
