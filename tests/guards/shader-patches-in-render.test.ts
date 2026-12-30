// Shader patching lives in engine/src/render/ only, so a port to another renderer touches one folder.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SRC = join(import.meta.dir, "../../engine/src");
const RENDER = join(SRC, "render") + sep;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|js|mjs)$/.test(e.name) ? [p] : [];
  });
}

test("onBeforeCompile and ShaderMaterial appear in engine/src only inside engine/src/render/", () => {
  const files = sources(SRC);
  expect(files.length).toBeGreaterThan(10);
  const offenders = files
    .filter((f) => !f.startsWith(RENDER))
    .filter((f) => /onBeforeCompile|ShaderMaterial/.test(readFileSync(f, "utf8")))
    .map((f) => relative(SRC, f));
  expect(offenders).toEqual([]);
  // The folder itself does patch shaders, so the search is not blind.
  expect(files.some((f) => f.startsWith(RENDER) && readFileSync(f, "utf8").includes("onBeforeCompile"))).toBe(
    true,
  );
});
