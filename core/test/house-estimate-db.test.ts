// A release carries each building's composed house: the plan's copies and the two-family's halves, resolved
// in a database, and a second resolve that writes nothing. Needs a database (the pull request's check has one).
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { resolveTown } from "../src/resolve";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const PACKS = ["packs/core", "packs/street-keys", "packs/house-keys", "tests/fixtures/packs"].map((p) =>
  join(ROOT, p),
);
const HOUSES = join(ROOT, "tests/fixtures/extra-packs/zz-houses");
const dbs: TestDb[] = [];
afterEach(async () => {
  while (dbs.length) await dbs.pop()!.drop();
});

type Placed = { home?: string; part: { kind: string; id: string; type?: string }; p: string[] };
interface HouseValue {
  homes: { home: string; plan: string | null; mirror: boolean }[];
  parts: Placed[];
}

test("the copies of a plan and the halves of a two-family each carry a house, and a second resolve writes nothing", async () => {
  const db = await freshDatabase("house_estimate");
  dbs.push(db);
  await syncPacks(db.sql, [...PACKS, HOUSES]);
  await resolveTown(db.sql, "zz-qq-testville");
  const rows = await db.sql<{ stable_key: string; value: HouseValue; method: string }[]>`
    SELECT e.stable_key, r.value, r.method FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE r.key = 'house' ORDER BY e.stable_key`;
  // Colours today's keys give fill in as finish parts; the parts someone wrote are the rest.
  // The palette's colours reach the houses as finish parts.
  for (const r of rows) expect(r.value.parts.some((p) => p.part.kind === "finish")).toBe(true);
  // Every house also carries the estimator's own windows and doors; what is checked below is the rest.
  const guessedHere = (p: Placed) => /^[a-z0-9-]+\.(front|right|back|left)\./.test(p.part.id);
  for (const r of rows) expect(r.value.parts.some(guessedHere)).toBe(true);
  const by = Object.fromEntries(
    rows.map((r) => [
      r.stable_key,
      {
        ...r,
        value: {
          ...r.value,
          parts: r.value.parts.filter((p) => p.part.kind !== "finish" && !guessedHere(p)),
        },
      },
    ]),
  );
  // Every building the town publishes with a front has a house, however little anyone has described.
  const fronted = await db.sql<{ stable_key: string }[]>`
    SELECT e.stable_key FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE r.key = 'frame.front_bearing_deg' ORDER BY e.stable_key`;
  // (Outbuildings and buildings outside the published area have a front bearing but no house.)
  const frontedKeys = new Set(fronted.map((r) => r.stable_key));
  expect(rows.length).toBeGreaterThan(4);
  for (const r of rows) expect(frontedKeys.has(r.stable_key)).toBe(true);
  expect(rows.map((r) => r.stable_key)).toContain("TV-115");
  // The houses nobody described carry nothing but estimated windows and doors, each saying so.
  for (const r of rows) {
    if (["TV-100", "TV-101", "TV-102", "TV-105"].includes(r.stable_key)) continue;
    const real = r.value.parts.filter((p) => p.part.kind !== "finish");
    expect(real.length).toBeGreaterThan(0);
    for (const p of real) expect(p.p[0]).toBe("estimated");
  }
  for (const k of ["TV-100", "TV-101", "TV-102", "TV-105"]) expect(by[k]).toBeDefined();

  // Each copy points at the plan and inherits its parts as the plan's own, as weak as the mirror assumed.
  for (const k of ["TV-100", "TV-101", "TV-102"]) {
    const h = by[k]!.value;
    expect(h.homes).toMatchObject([{ home: "main", plan: "plan-a" }]);
    expect(h.parts.map((p) => p.part.id)).toEqual(["front.d1", "front.w1"]);
    // No mirror claim and no address point to say which side: every inherited part is a guess.
    for (const p of h.parts) {
      expect(p.p[3]).toBe("plan");
      expect(p.p[0]).toBe("estimated");
    }
    expect(by[k]!.method).toBe("estimated");
  }

  // The halves differ and nothing is copied from one onto the other.
  const pair = by["TV-105"]!.value;
  const half = (id: string) => pair.parts.filter((p) => p.home === id);
  expect(half("11").map((p) => p.part.type)).toEqual(["panel", "double_hung"]);
  expect(half("13").map((p) => p.part.type)).toEqual(["slab", "double_hung"]);
  expect(pair.homes.every((h) => h.plan === null)).toBe(true);
  // What someone recorded for the halves is not a guess.
  expect(by["TV-105"]!.method).toBe("derived");

  // The doors of the composed houses feed the walk estimate.
  const [door] = await db.sql`SELECT r.value FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE e.stable_key = 'TV-100' AND r.key = 'door.positions'`;
  expect(door!.value).toHaveLength(1);

  const count = async () => {
    const [c] = await db.sql`SELECT (SELECT count(*) FROM claims)::int AS claims,
      (SELECT count(*) FROM pack_versions)::int AS versions`;
    return c;
  };
  const before = await count();
  await resolveTown(db.sql, "zz-qq-testville");
  expect(await count()).toEqual(before);
});
