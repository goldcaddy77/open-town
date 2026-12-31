// By-entry keys keep every pack's entries through resolve; a claim naming nothing fails the sync.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CARD, TERMS_URL } from "../../tests/support/card";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { resolveTown } from "../src/resolve";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const CORE = join(ROOT, "packs/core");
const KEYS = join(ROOT, "packs/street-keys");
const HOUSE = join(ROOT, "packs/house-keys");
const TV = join(ROOT, "tests/fixtures/packs");
const TOWN = "zz-qq-testville";
const dbs: TestDb[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (dbs.length) await dbs.pop()!.drop();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function pack(root: string, name: string, extra: object): string {
  mkdirSync(join(root, name));
  writeFileSync(
    join(root, name, "pack.json"),
    JSON.stringify({
      name,
      version: "1.0.0",
      kind: "core",
      title: name,
      applies_to: { towns: [TOWN] },
      ...extra,
    }),
  );
  return join(root, name);
}
const claim = (stable_key: string, value: object, method: string) => ({
  entity: { kind: "building", stable_key },
  key: "form.parts",
  value,
  method,
  confidence: "medium",
});

test("two packs' entries under one key both survive resolve", async () => {
  const db = await freshDatabase("entries");
  dbs.push(db);
  const root = mkdtempSync(join(tmpdir(), "opentown-entries-"));
  dirs.push(root);
  const a = pack(root, "zz-parts-a", {
    claims: [claim("TV-100", { "*/front.w1": { kind: "window" } }, "recorded")],
  });
  const b = pack(root, "zz-parts-b", {
    licenses: [{ id: "CC0-1.0", name: "CC0 1.0", url: TERMS_URL, redistribution: "allowed" }],
    sources: [
      {
        key: "zz-observation",
        connector: "observation",
        title: "Test observations",
        publisher: "Test",
        license: "CC0-1.0",
        attribution: "Test",
        ...CARD,
      },
    ],
    claims: [
      {
        ...claim("TV-100", { "*/front.d1": { kind: "door" } }, "seen"),
        source: "zz-observation",
        as_of: "2026-01-01",
        note: "looked at it",
      },
    ],
  });
  await syncPacks(db.sql, [CORE, KEYS, HOUSE, TV, a, b]);
  await resolveTown(db.sql, TOWN);
  const [r] = await db.sql`SELECT r.value, r.entries FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE e.stable_key = 'TV-100' AND r.key = 'form.parts'`;
  expect(Object.keys(r!.value).sort()).toEqual(["*/front.d1", "*/front.w1"]);
  expect(r!.entries["*/front.w1"].method).toBe("recorded");
  expect(r!.entries["*/front.d1"].method).toBe("seen");
});

test("a declared entity takes a claim, and a claim naming nothing fails the sync with its name", async () => {
  const db = await freshDatabase("entries_unmatched");
  dbs.push(db);
  const root = mkdtempSync(join(tmpdir(), "opentown-entries-"));
  dirs.push(root);
  const ok = pack(root, "zz-plans", {
    entities: [{ kind: "house_plan", stable_key: "plan-a", title: "Plan A" }],
    claims: [
      {
        ...claim("plan-a", { "front.w1": { kind: "window" } }, "recorded"),
        entity: { kind: "house_plan", stable_key: "plan-a" },
      },
    ],
  });
  await syncPacks(db.sql, [CORE, KEYS, HOUSE, TV, ok]);
  const [e] =
    await db.sql`SELECT count(*)::int AS n FROM entities WHERE kind = 'house_plan' AND stable_key = 'plan-a'`;
  expect(e!.n).toBe(1);
  const bad = pack(root, "zz-bad", {
    claims: [claim("NO-SUCH-HOME", { x: { kind: "window" } }, "recorded")],
  });
  await expect(syncPacks(db.sql, [CORE, KEYS, HOUSE, TV, ok, bad])).rejects.toThrow(/NO-SUCH-HOME/);
});
