// The car's code (the adapter and Open Cambridge's driving files it imports) is fetched only when someone picks the
// car. The site finds a feature by a lazy glob, so what only a feature imports is split into its own file; this holds
// that nothing loaded with the page imports the driving files, so none of them is in the opening download.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../../..");
const DRIVING = [
  "take-wheel",
  "ride-camera",
  "circuit-race",
  "car-contact",
  "street-physics",
  "rail-contact",
  "plaid",
];

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "test", "dist", "oc", "pascal"].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.(ts|js|mjs|html)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}

test("nothing loaded with the page imports the driving files", () => {
  const hits: string[] = [];
  for (const dir of [
    "contracts",
    "core",
    "engine/src",
    "site",
    "scripts",
    "features/walk",
    "features/minimap",
    "features/row",
  ])
    for (const f of sources(join(ROOT, dir))) {
      const text = readFileSync(f, "utf8").replace(/^\s*\/\/.*$/gm, "");
      for (const name of DRIVING)
        if (
          new RegExp(`from\\s*["'][^"']*viewer/${name}\\.m?js["']|import\\(["'][^"']*viewer/${name}`).test(
            text,
          )
        )
          hits.push(`${f.slice(ROOT.length + 1)} imports ${name}`);
    }
  expect(hits).toEqual([]);
});

test("the car imports the driving files from their own paths, and the site picks the car up by the glob alone", () => {
  const drive = readFileSync(join(ROOT, "features/car/src/drive.ts"), "utf8");
  const chase = readFileSync(join(ROOT, "features/car/src/chase.ts"), "utf8");
  expect(drive).toContain('from "../../../viewer/take-wheel.mjs"');
  expect(chase).toContain('from "../../../viewer/ride-camera.js"');
  expect(readFileSync(join(ROOT, "site/src/main.ts"), "utf8")).toContain(
    '("../../features/*/src/feature.ts")',
  );
});
