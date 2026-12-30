// Packs the invented houses in tests/fixtures/houses into dist/showcase: for each house its four tier files
// and a manifest, plus index.json listing the names. The site draws them on the invented town at `?showcase=1`.
//   bun scripts/make-showcase.ts [outDir]
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { packHouse } from "../engine/src/compiler/pack";

const HOUSES = join(import.meta.dir, "../tests/fixtures/houses");

/** Houses seen as a finished model on the invented town (tests/e2e/made-house.test.ts), not packed here. */
const AS_MODEL = ["duplex"];

export function houseNames(): string[] {
  return readdirSync(HOUSES)
    .filter((f) => f.startsWith("plan-") && f.endsWith(".json"))
    .map((f) => f.slice(5, -5))
    .filter((n) => !AS_MODEL.includes(n))
    .sort();
}

export function makeShowcase(out: string): string[] {
  const names = houseNames();
  mkdirSync(out, { recursive: true });
  for (const name of names) {
    const read = (f: string) => JSON.parse(readFileSync(join(HOUSES, f), "utf8"));
    const packed = packHouse(read(`plan-${name}.json`), read(`desc-${name}.json`), name);
    for (const f of packed.files) writeFileSync(join(out, f.name), f.bytes);
    writeFileSync(join(out, `${name}.manifest.json`), `${packed.manifest}\n`);
  }
  writeFileSync(join(out, "index.json"), `${JSON.stringify({ houses: names })}\n`);
  return names;
}

if (import.meta.main) {
  const out = process.argv[2] ?? join(import.meta.dir, "../dist/showcase");
  console.log(`${makeShowcase(out).length} houses written to ${out}`);
}
