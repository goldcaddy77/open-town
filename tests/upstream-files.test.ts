// Open Town is a fork: Open Cambridge's movement code sits at its own paths, as they wrote it.
// Every import inside it must end at a file that is there, or at `three`.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const ROOT = join(import.meta.dir, "..");
const ENTRIES = [
  "viewer/bike.mjs",
  "viewer/bike-entry.mjs",
  "viewer/take-wheel.mjs",
  "viewer/plaid.mjs",
  "viewer/circuit-race.mjs",
  "viewer/circuit-course.mjs",
  "viewer/street-physics.mjs",
  "viewer/rail-contact.mjs",
  "viewer/car-contact.mjs",
  "viewer/vehicle-sweep.mjs",
  "viewer/car-entry.mjs",
  "river/sculling.mjs",
  "viewer/rowing-stroke.mjs",
  "viewer/drone.mjs",
  "viewer/drone-impacts.mjs",
  "viewer/drone-landing.mjs",
  "viewer/flight-contact.mjs",
  "viewer/drone-model.mjs",
  "viewer/roam.mjs",
  "viewer/point-index.mjs",
  "viewer/ride-controls.js",
  "viewer/ride-camera.js",
  "viewer/walk-bikes.js",
  "viewer/bikes.js",
  "viewer/rail.js",
];
// A static import or re-export starts its line; a dynamic one is `import("...")`. Words in comments do not count.
const IMPORT =
  /^[ \t]*(?:import|export|\})[^"'\n]*?\bfrom\s*["']([^"']+)["']|^[ \t]*import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']/gm;

test("every import inside Open Cambridge's copied movement code ends at a file that is there, or at three", () => {
  const seen = new Set<string>();
  const stack = [...ENTRIES];
  const broken: string[] = [];
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!existsSync(join(ROOT, file))) {
      broken.push(file);
      continue;
    }
    for (const match of readFileSync(join(ROOT, file), "utf8").matchAll(IMPORT)) {
      const spec = match[1] ?? match[2] ?? match[3]!;
      if (spec.startsWith(".")) stack.push(normalize(join(dirname(file), spec)));
      else if (spec !== "three" && !spec.startsWith("three/")) broken.push(`${file} imports ${spec}`);
    }
  }
  expect(broken).toEqual([]);
  expect(seen.size).toBeGreaterThanOrEqual(ENTRIES.length);
});
