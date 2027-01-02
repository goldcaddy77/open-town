// Open Town is a fork: Open Cambridge's movement code sits at its own paths, as they wrote it (an edit inside one is
// marked `OPEN TOWN EDIT`, and NOTICE.md lists it).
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
  "viewer/vehicles.js",
  "viewer/parked-cars.mjs",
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

// The pull request and NOTICE.md name what of theirs is left unused, and why. The list is read here, so a part dropped from it
// (or one added to our use without being struck from it) is seen.
test("NOTICE.md names what is not used of Open Cambridge's parked cars, and why", () => {
  const notice = readFileSync(join(ROOT, "NOTICE.md"), "utf8");
  const start = notice.indexOf("Not used from these, and why:");
  expect(start).toBeGreaterThan(-1);
  const end = notice.indexOf("\n\n", start);
  const list = notice.slice(start, end === -1 ? undefined : end);
  for (const name of [
    "curb-clearance.json",
    "RESIDENTIAL_FILL",
    "OTHER_FILL",
    "reserved",
    "viewer/walk-traffic.js",
    "bodyGeometry",
    "vehicleRandom",
    "PAINT_MARK",
  ])
    expect(list, name).toContain(name);
  // And each edit inside their file is marked where it is made, as many as the notice says.
  const edits =
    readFileSync(join(ROOT, "viewer/parked-cars.mjs"), "utf8").match(/OPEN TOWN EDIT \d of 3/g) ?? [];
  expect(edits).toHaveLength(3);
});
