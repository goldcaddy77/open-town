// The mode switcher lists a mode from its own small file, `features/<id>/src/mode.ts`. This checks the files the
// bike, car, drone and canoe bring, and that every mode feature has one (walk and row wait for the switcher's branch).
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
type Mode = { id: string; name: string; icon: string[]; usable: (here: { startPoint: unknown }) => boolean };
const load = async (id: string): Promise<Mode> =>
  (await import(join(ROOT, "features", id, "src/mode.ts"))).default;

/** True when every command letter is followed by the right count of numbers, and nothing else is in the string. */
function pathParses(d: string): boolean {
  const args: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
  const num = "-?(?:\\d+\\.?\\d*|\\.\\d+)";
  const segment = new RegExp(`^([MLHVCSQTAZmlhvcsqtaz])((?:\\s*,?\\s*${num})*)\\s*`);
  let rest = d.trim();
  if (!/^[Mm]/.test(rest)) return false;
  while (rest.length > 0) {
    const m = segment.exec(rest);
    if (!m) return false;
    const n = args[m[1]!.toUpperCase()]!;
    const count = (m[2]!.match(new RegExp(num, "g")) ?? []).length;
    if (n === 0 ? count !== 0 : count === 0 || count % n !== 0) return false;
    rest = rest.slice(m[0].length);
  }
  return true;
}

const cases: [string, string, string, boolean][] = [
  ["bike", "Bike", "start point given", false],
  ["car", "Car", "start point given", false],
  ["drone", "Drone", "start point given", false],
  ["paddle", "Canoe", "start point given", true],
];

for (const [id, name, , needsStart] of cases) {
  test(`${id}: mode.ts has its id, name, drawable icon and the right usable`, async () => {
    const mode = await load(id);
    expect(mode.id).toBe(id);
    expect(mode.name).toBe(name);
    expect(mode.icon.length).toBeGreaterThan(0);
    for (const d of mode.icon) expect(pathParses(d)).toBe(true);
    expect(mode.usable({ startPoint: { x: 0, y: 0 } })).toBe(true);
    expect(mode.usable({ startPoint: null })).toBe(!needsStart);
    expect(readFileSync(join(ROOT, "features", id, "src/mode.ts"), "utf8").length).toBeLessThan(2000);
    expect(readFileSync(join(ROOT, "features", id, "src/mode.ts"), "utf8")).not.toMatch(/^\s*import\s/m);
  });
}

test("the path check refuses a broken path", () => {
  expect(pathParses("M3 14h18l-2.5 5z")).toBe(true);
  expect(pathParses("M3 14h")).toBe(false);
  expect(pathParses("M3 14x5")).toBe(false);
  expect(pathParses("L3 14")).toBe(false);
});

test("every mode feature with a feature.ts has a mode.ts beside it (walk and row wait for the switcher)", () => {
  const waiting = new Set(["walk", "row"]);
  const missing: string[] = [];
  for (const d of readdirSync(join(ROOT, "features"))) {
    const dir = join(ROOT, "features", d);
    if (!statSync(dir).isDirectory() || waiting.has(d)) continue;
    const feature = join(dir, "src/feature.ts");
    if (!existsSync(feature) || !/\bkind:\s*"mode"/.test(readFileSync(feature, "utf8"))) continue;
    if (!existsSync(join(dir, "src/mode.ts"))) missing.push(d);
  }
  expect(missing).toEqual([]);
});
