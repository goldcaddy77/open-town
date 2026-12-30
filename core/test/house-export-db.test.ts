// `opentown house export` on the invented town: the file composes to the house the estimate step stored.
// Needs a database (the pull request's check has one).
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { HouseFile } from "@opentown/contracts";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { compose } from "../src/compose/house-cli";
import { exportHouse } from "../src/house-export";
import { resolveTown } from "../src/resolve";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const PACKS = ["packs/core", "packs/street-keys", "packs/house-keys", "tests/fixtures/packs"].map((p) =>
  join(ROOT, p),
);
const HOUSES = join(ROOT, "tests/fixtures/extra-packs/zz-houses");
const TOWN = "zz-qq-testville";
const dbs: TestDb[] = [];
afterEach(async () => {
  while (dbs.length) await dbs.pop()!.drop();
});

test("export then compose gives the house the estimate step stored, for each building of the town", async () => {
  const db = await freshDatabase("house_export");
  dbs.push(db);
  await syncPacks(db.sql, [...PACKS, HOUSES]);
  await resolveTown(db.sql, TOWN);
  const rows = await db.sql<{ stable_key: string; value: { parts: unknown[]; homes: { home: string }[] } }[]>`
    SELECT e.stable_key, r.value FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE r.key = 'house' AND e.town_id = ${TOWN} ORDER BY e.stable_key`;
  expect(rows.length).toBeGreaterThan(4);
  for (const r of rows) {
    const home = r.value.homes[0]!.home;
    const file = HouseFile.parse(
      JSON.parse(JSON.stringify(await exportHouse(db.sql, TOWN, `${r.stable_key}/${home}`))),
    );
    const house = compose(file);
    expect(house.parts).toEqual(r.value.parts as never);
    expect(house.homes).toEqual(r.value.homes as never);
  }
  // A part seen in a photo (no id) with its place in a second, estimated claim (no kind) survives the file.
  const two = rows.find((r) => r.stable_key === "TV-105")!;
  const w2 = (two.value.parts as { home: string; part: { id: string }; p: unknown[] }[]).find(
    (x) => x.home === "11" && x.part.id === "front.w2",
  );
  expect(w2?.p.slice(0, 1)).toEqual(["observed_photo"]);
  expect(w2?.p[4]).toBe("estimated");
  await expect(exportHouse(db.sql, TOWN, "no-such-home")).rejects.toThrow("no home no-such-home");
});
