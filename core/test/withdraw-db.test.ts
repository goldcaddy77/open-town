// Taking data back and holding a load for a look, on Testville: packs written on the fly are synced into one
// database and the rows are read back. Needs a database (OPENTOWN_TEST_DATABASE_URL); the rules that need none
// are in withdraw.test.ts and conflation.test.ts.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CARD, TERMS_URL } from "../../tests/support/card";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { checkPack } from "../src/check-pack";
import { publishTown } from "../src/publish";
import { resolveTown } from "../src/resolve";
import { ruleDiffReport } from "../src/resolve/rule-diff";
import { localStore } from "../src/store";
import { revokePackVersion, syncPacks } from "../src/sync";
import { detachRecord, RemoveRefused, removePack } from "../src/withdraw";

const ROOT = join(import.meta.dir, "../..");
const BASE_PACKS = [
  join(ROOT, "packs/core"),
  join(ROOT, "packs/house-keys"),
  join(ROOT, "tests/fixtures/packs"),
];
const TOWN = "zz-qq-testville";

let db: TestDb;
const made: string[] = [];
beforeAll(async () => {
  db = await freshDatabase("withdraw");
});
afterAll(async () => {
  await db?.drop();
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const LON0 = 174.779;
const LAT0 = -41.291;
const M_LAT = 111_320;
const ll = (x: number, y: number): [number, number] => [
  Math.round((LON0 + x / (M_LAT * Math.cos((LAT0 * Math.PI) / 180))) * 1e8) / 1e8,
  Math.round((LAT0 + y / M_LAT) * 1e8) / 1e8,
];
const point = (x: number, y: number) => ({ type: "Point", coordinates: ll(x, y) });

interface PackDef {
  name: string;
  version?: string;
  precedence?: number;
  source: string;
  entity_kind: string;
  method?: string;
  /** Feature id, place in metres and the value of the pack's one attribute. */
  features: { id: string; x: number; y: number; v: string | number }[];
  conflate?: Record<string, unknown>;
  render?: Record<string, unknown>;
  attribute?: { key: string; type: "number" | "string" };
  /** False when another pack already registers the attribute. */
  registers?: boolean;
  drift_limit?: Record<string, unknown>;
  settings?: Record<string, unknown>;
}

function writePack(root: string, p: PackDef) {
  const dir = join(root, p.name);
  const attribute = p.attribute ?? { key: `${p.source}.note`, type: "string" };
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(
    join(dir, "data", "f.geojson"),
    JSON.stringify({
      type: "FeatureCollection",
      features: p.features.map((f) => ({
        type: "Feature",
        properties: { id: f.id, v: f.v },
        geometry: point(f.x, f.y),
      })),
    }),
  );
  writeFileSync(
    join(dir, "pack.json"),
    JSON.stringify({
      name: p.name,
      version: p.version ?? "1.0.0",
      kind: "layer",
      title: p.name,
      applies_to: { towns: [TOWN] },
      precedence: p.precedence ?? 50,
      settings: p.settings,
      licenses: [
        {
          id: "testville-open",
          name: "Testville Open Data (invented)",
          url: TERMS_URL,
          redistribution: "allowed",
          attribution_required: false,
        },
      ],
      sources: [
        {
          key: p.source,
          connector: "geojson-file",
          path: "data/f.geojson",
          title: "Testville council data (invented)",
          publisher: "Testville Council",
          license: "testville-open",
          attribution: "Testville Council",
          ...CARD,
        },
      ],
      attributes:
        p.registers === false ? [] : [{ key: attribute.key, type: attribute.type, label: attribute.key }],
      layers: [
        {
          key: p.source,
          entity_kind: p.entity_kind,
          geometry: "point",
          from: p.source,
          id: "id",
          fields: { [attribute.key]: { from: "v" } },
          method: p.method ?? "recorded",
          geometry_as_of: "2024-01-01",
          conflate: p.conflate,
          render: p.render,
          drift_limit: p.drift_limit,
        },
      ],
    }),
  );
}

const scratch = (packs: PackDef[]) => {
  const root = mkdtempSync(join(tmpdir(), "opentown-withdraw-"));
  made.push(root);
  for (const p of packs) writePack(root, p);
  return root;
};
const sync = (packs: PackDef[], reviewed: string[] = []) =>
  syncPacks(db.sql, [...BASE_PACKS, scratch(packs)], () => {}, { reviewed });

/** Claims that count now: not closed by a retraction of a version that still stands. */
const standing = (pack: string, version?: string) =>
  db.sql`SELECT c.value #>> '{}' AS v, e.stable_key AS k FROM claims c
    JOIN pack_versions pv ON pv.id = c.pack_version_id AND pv.status <> 'revoked'
    JOIN packs p ON p.id = pv.pack_id AND p.name = ${pack}
    JOIN entities e ON e.id = c.entity_id
    WHERE (${version ?? null}::text IS NULL OR pv.version = ${version ?? null})
      AND NOT EXISTS (SELECT 1 FROM claim_retractions rr LEFT JOIN pack_versions rv ON rv.id = rr.pack_version_id
        WHERE rr.claim_id = c.id AND (rv.id IS NULL OR rv.status <> 'revoked'))
    ORDER BY 2, 1`;
const closedBy = (pack: string, version: string) =>
  db.sql`SELECT r.reason, r.pack_version_id FROM claim_retractions r JOIN claims c ON c.id = r.claim_id
    JOIN pack_versions pv ON pv.id = c.pack_version_id AND pv.version = ${version}
    JOIN packs p ON p.id = pv.pack_id AND p.name = ${pack}`;

test("revoke refuses while a later version has loaded and names it; taking the newest back closes its facts and deletes no home", async () => {
  const pack = (version: string, v: string): PackDef => ({
    name: "zz-rv-census",
    version,
    source: "rvcensus",
    entity_kind: "rv_thing",
    features: [{ id: "R1", x: 0, y: 300, v }],
  });
  await sync([pack("1.0.0", "old")]);
  await sync([pack("1.0.1", "new")]);
  await expect(revokePackVersion(db.sql, "zz-rv-census", "1.0.0", "wrong")).rejects.toThrow(
    "a later version has loaded (zz-rv-census@1.0.1)",
  );
  expect((await standing("zz-rv-census", "1.0.0")).length).toBe(0);
  const [before] = await db.sql`SELECT count(*)::int AS n FROM entities WHERE kind = 'rv_thing'`;

  const r = await revokePackVersion(db.sql, "zz-rv-census", "1.0.1", "wrong");
  expect(r.fellBackTo).toBe("1.0.0");
  expect(r.closed.claims).toBeGreaterThan(0);
  // Its facts are closed with the reason and kept, and the fact it had closed stands again.
  const closed = await closedBy("zz-rv-census", "1.0.1");
  expect(closed.length).toBeGreaterThan(0);
  for (const c of closed) {
    expect(c.reason).toBe("revoked: wrong");
    expect(c.pack_version_id).toBeNull();
  }
  const [after] = await db.sql`SELECT count(*)::int AS n FROM entities WHERE kind = 'rv_thing'`;
  expect(after!.n).toBe(before!.n);
  const [kept] =
    await db.sql`SELECT count(*)::int AS n FROM claims c JOIN pack_versions pv ON pv.id = c.pack_version_id
    WHERE pv.version = '1.0.1' AND pv.pack_id = (SELECT id FROM packs WHERE name = 'zz-rv-census')`;
  expect(kept!.n).toBeGreaterThan(0);
  // Running it again changes nothing.
  const again = await revokePackVersion(db.sql, "zz-rv-census", "1.0.1", "wrong");
  expect(again.closed).toEqual({ claims: 0, outlines: 0, links: 0 });
});

test("remove-pack leaves the town as if the pack never loaded, detaches its ids, and a corrected copy loads again", async () => {
  const trees = (version: string, v: string): PackDef => ({
    name: "zz-rm-trees",
    version,
    source: "rmtrees",
    entity_kind: "rm_tree",
    render: { recipe: "tree" },
    features: [
      { id: "A", x: 0, y: 320, v },
      { id: "B", x: 20, y: 320, v },
    ],
  });
  // What the release says of the town: its manifest without what differs on every run (the release's own id,
  // number and time, and the story that counts releases). Every release writes a new manifest file, so the files
  // themselves are not compared by name.
  const publishHere = async () => {
    await resolveTown(db.sql, TOWN);
    const out = mkdtempSync(join(tmpdir(), "opentown-withdraw-out-"));
    made.push(out);
    await publishTown(db.sql, TOWN, localStore(out));
    const dir = join(out, "data", "blobs");
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".json")) continue;
      const m = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (m?.release && m?.town && m?.attributes) return { ...m, release: undefined, pyramid: undefined };
    }
    throw new Error("no manifest was published");
  };
  const baseline = await publishHere();

  await sync([trees("1.0.0", "x")]);
  const loaded = await publishHere();
  expect(loaded).not.toEqual(baseline);
  expect(loaded.attributes["rmtrees.note"]).toBeDefined();

  const removed = await removePack(db.sql, "zz-rm-trees", "loaded by mistake");
  expect(removed.closed.claims).toBeGreaterThan(0);
  expect(removed.aliasesDetached).toBeGreaterThanOrEqual(0);
  expect((await standing("zz-rm-trees")).length).toBe(0);
  expect(await publishHere()).toEqual(baseline);
  const [live] =
    await db.sql`SELECT count(*)::int AS n FROM entity_aliases a JOIN entities e ON e.id = a.entity_id
    WHERE e.kind = 'rm_tree' AND a.detached_at IS NULL`;
  expect(live!.n).toBe(0);
  // The same folder again is not loaded: the version stays withdrawn.
  await sync([trees("1.0.0", "x")]);
  expect((await standing("zz-rm-trees")).length).toBe(0);
  // A corrected copy loads as new.
  await sync([trees("1.0.1", "y")]);
  expect((await standing("zz-rm-trees")).map((r) => [r.k, r.v])).toEqual([
    ["A", "y"],
    ["B", "y"],
  ]);
});

test("remove-pack refuses, and lists them, when another pack has facts on things this pack made", async () => {
  const base: PackDef = {
    name: "zz-rf-base",
    source: "rfbase",
    entity_kind: "rf_thing",
    features: [{ id: "P", x: 0, y: 340, v: "a" }],
  };
  const noter: PackDef = {
    name: "zz-rf-noter",
    source: "rfnoter",
    entity_kind: "rf_thing",
    features: [{ id: "P", x: 0, y: 340, v: "b" }],
  };
  await sync([base, noter]);
  const error = await removePack(db.sql, "zz-rf-base", "no").catch((e) => e);
  expect(error).toBeInstanceOf(RemoveRefused);
  expect((error as RemoveRefused).refusals.map((r) => r.why)).toContain("foreign_facts");
  expect((error as RemoveRefused).refusals[0]!.items).toEqual(["rf_thing P"]);
  // Nothing was taken out.
  expect((await standing("zz-rf-base")).length).toBeGreaterThan(0);
});

test("a second source for a kind the town already draws is refused unless the layer says how it matches", async () => {
  const first: PackDef = {
    name: "zz-ss-a",
    source: "ssa",
    entity_kind: "tree",
    features: [{ id: "S1", x: 0, y: -200, v: "a" }],
  };
  const second = (conflate?: Record<string, unknown>): PackDef => ({
    name: "zz-ss-b",
    source: "ssb",
    entity_kind: "tree",
    precedence: 40,
    features: [{ id: "S9", x: 200, y: -200, v: "b" }],
    conflate,
  });
  expect((await sync([first])).held).toEqual([]);
  const refused = await sync([first, second()]);
  expect(refused.held.map((h) => h.pack)).toContain("zz-ss-b");
  expect(refused.held.find((h) => h.pack === "zz-ss-b")!.message).toContain("how its records match");
  expect((await standing("zz-ss-b")).length).toBe(0);
  // A pack new to the town that was refused is off in it, so it cannot shadow or be published.
  const [off] = await db.sql`SELECT tp.enabled, v.status FROM town_packs tp JOIN packs p ON p.id = tp.pack_id
    JOIN pack_versions v ON v.id = tp.active_version_id WHERE p.name = 'zz-ss-b' AND tp.town_id = ${TOWN}`;
  expect(off).toEqual({ enabled: false, status: "installed" });
  const ok = await sync([
    first,
    second({ kind: "tree", id_stability: "stable", accuracy_m: 1, tree_authority: "census" }),
  ]);
  expect(ok.held.map((h) => h.pack)).not.toContain("zz-ss-b");
});

test("a load that would move an id between trees waits for a look; naming its list loads it, and a changed list is held again", async () => {
  const census = (x: number): PackDef => ({
    name: "zz-hold-census",
    version: x === 0 ? "1.0.0" : "1.0.1",
    source: "holdc",
    entity_kind: "hold_tree",
    precedence: 80,
    conflate: { kind: "tree", id_stability: "stable", accuracy_m: 1, tree_authority: "census" },
    features: [
      { id: "H1", x: 0, y: -160, v: "a" },
      { id: "H2", x: 6 + x, y: -160, v: "b" },
    ],
  });
  await sync([census(0)]);
  // H2 is now where H1 stood and H1 moved away: ids swap places.
  const swapped: PackDef = {
    ...census(1),
    features: [
      { id: "H1", x: 6, y: -160, v: "a" },
      { id: "H2", x: 0, y: -160, v: "b" },
    ],
  };
  const held = await sync([swapped]);
  expect(held.heldForReview.length).toBe(1);
  expect(held.heldForReview[0]!.items.map((i) => i.action)).toContain("move");
  expect(held.ingested.find((i) => i.pack === "zz-hold-census")).toBeUndefined();
  const open = await standing("zz-hold-census", "1.0.1");
  expect(open.length).toBe(0);
  // A wrong name loads nothing; the right one loads it.
  const wrong = await sync([swapped], ["000000000000"]);
  expect(wrong.heldForReview.length).toBe(1);
  const through = await sync([swapped], [held.heldForReview[0]!.reviewId]);
  expect(through.heldForReview).toEqual([]);
  expect(through.ingested.find((i) => i.pack === "zz-hold-census")).toBeDefined();
});

test("detach takes one record off the thing it was wrongly matched to, with its facts, and the next load puts it elsewhere", async () => {
  const pack = (version: string): PackDef => ({
    name: "zz-dt-trees",
    version,
    source: "dttrees",
    entity_kind: "dt_tree",
    conflate: { kind: "tree", id_stability: "stable", accuracy_m: 1, tree_authority: "census" },
    features: [{ id: "D1", x: 0, y: -120, v: "one" }],
  });
  await sync([pack("1.0.0")]);
  const [alias] =
    await db.sql`SELECT a.entity_id, a.external_id FROM entity_aliases a JOIN entities e ON e.id = a.entity_id
    WHERE e.kind = 'dt_tree' AND a.detached_at IS NULL`;
  const r = await detachRecord(db.sql, {
    townId: TOWN,
    source: "dttrees",
    record: alias!.external_id,
    reason: "a different tree",
  });
  expect(r.entityId).toBe(alias!.entity_id);
  expect(r.closed.claims + r.closed.outlines).toBeGreaterThan(0);
  const [gone] =
    await db.sql`SELECT detach_reason FROM entity_aliases WHERE entity_id = ${r.entityId}::uuid AND detached_at IS NOT NULL`;
  expect(gone!.detach_reason).toBe("by hand: a different tree");
  await sync([pack("1.0.0")]);
  // It was matched again, and not to the thing it was taken off.
  const [live] =
    await db.sql`SELECT entity_id FROM entity_aliases WHERE source_namespace = 'dttrees' AND detached_at IS NULL`;
  expect(live!.entity_id).not.toBe(r.entityId);
});

test("check-pack shows the middle difference and keeps nothing; a source past the limit it declares is held by sync", async () => {
  const attribute = { key: "dr.height_m", type: "number" as const };
  const pack = (name: string, source: string, v: number, extra: Partial<PackDef> = {}): PackDef => ({
    name,
    source,
    entity_kind: "dr_thing",
    attribute,
    registers: false,
    features: [
      { id: "1", x: 0, y: -80, v },
      { id: "2", x: 30, y: -80, v },
    ],
    ...extra,
  });
  // The standing facts: 10 on both things, from a pack that outranks the ones set beside it.
  await sync([pack("zz-dr-a", "dra", 10, { precedence: 80, registers: true })]);
  const dir = scratch([pack("zz-dr-c", "drc", 15, { precedence: 40 })]);
  const shown = await checkPack(db.sql, join(dir, "zz-dr-c"), TOWN);
  expect(shown.held).toEqual([]);
  expect(shown.layers).toEqual([
    {
      layer: "drc",
      drift: [{ key: "dr.height_m", compared: 2, medianDiff: 5, wordShare: null }],
      breaches: [],
    },
  ]);
  const [kept] = await db.sql`SELECT count(*)::int AS n FROM packs WHERE name = 'zz-dr-c'`;
  expect(kept!.n).toBe(0);

  const limited = (most: number) =>
    pack("zz-dr-d", "drd", 15, { precedence: 40, drift_limit: { numbers: { "dr.height_m": most } } });
  const over = await sync([limited(4)]);
  expect(over.held.find((h) => h.pack === "zz-dr-d")!.message).toContain("middle difference");
  expect((await standing("zz-dr-d")).length).toBe(0);
  const inside = await sync([limited(5)]);
  expect(inside.held.map((h) => h.pack)).not.toContain("zz-dr-d");
});

test("remove-pack is not stopped by the facts the resolver wrote on the things the pack made", async () => {
  const poles: PackDef = {
    name: "zz-rs-poles",
    source: "rspoles",
    entity_kind: "pole",
    render: { recipe: "pole" },
    features: [{ id: "L1", x: 0, y: 45, v: "a" }],
  };
  await sync([poles]);
  await resolveTown(db.sql, TOWN);
  // The resolver really wrote a fact on the pole, or the test would prove nothing.
  const [est] = await db.sql`SELECT count(*)::int AS n FROM claims c
    JOIN pack_versions v ON v.id = c.pack_version_id JOIN packs p ON p.id = v.pack_id
    JOIN entities e ON e.id = c.entity_id
    WHERE p.name = 'core-estimates' AND e.stable_key LIKE '%L1' AND c.key = 'pole.heading_deg'`;
  expect(est!.n).toBeGreaterThan(0);
  const removed = await removePack(db.sql, "zz-rs-poles", "loaded by mistake");
  expect(removed.closed.claims).toBeGreaterThan(0);
});

test("sync refuses the first release under the new order until a flag, a pack on disk or a stored pack names the list", async () => {
  // A photo reading from a low-ranked pack and a sighting from a high-ranked one: the new order switches them.
  const attribute = { key: "rr.height_m", type: "number" as const };
  const pair = (more: PackDef[] = []): PackDef[] => [
    {
      name: "zz-rr-photo",
      source: "rrphoto",
      entity_kind: "rr_thing",
      attribute,
      method: "observed_photo",
      precedence: 10,
      features: [{ id: "1", x: 0, y: -120, v: 10 }],
    },
    {
      name: "zz-rr-seen",
      source: "rrseen",
      entity_kind: "rr_thing",
      attribute,
      registers: false,
      method: "seen",
      precedence: 90,
      features: [{ id: "1", x: 0, y: -120, v: 15 }],
    },
    ...more,
  ];
  await sync(pair());
  await resolveTown(db.sql, TOWN);
  expect((await ruleDiffReport(db.sql, TOWN)).length).toBeGreaterThan(0);
  // Refused, and the message says the flag covers one run while the pack setting lasts.
  await expect(sync(pair())).rejects.toThrow(
    /standing facts would change.*covers this one run.*lasting one/s,
  );
  // A flag for this run.
  await sync(pair(), ["rule-diff:evidence-order"]);
  // Still refused without it.
  await expect(sync(pair())).rejects.toThrow(/standing facts would change/);
  // A pack on disk that names it (and is attached to the town) is enough.
  const named: PackDef = {
    name: "zz-rr-named",
    source: "rrnamed",
    entity_kind: "rr_other",
    attribute: { key: "rr.note", type: "string" },
    precedence: 5,
    settings: { "rule_diff.reviewed": ["rule-diff:evidence-order"] },
    features: [{ id: "9", x: 40, y: -120, v: "x" }],
  };
  await sync(pair([named]));
  // Once stored, the pack's setting lasts without it on disk.
  await sync(pair());
});
