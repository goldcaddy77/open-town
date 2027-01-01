// The data half of the steel thread on Testville: sync, resolve and publish from an empty database.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ChunkFeature, projector, ReleaseManifest } from "@opentown/contracts";
import { inspectFeature } from "../../engine/src/inspect";
import { CARD, TERMS_URL } from "../../tests/support/card";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { splitNumbers } from "../src/estimators/homes";
import { publishTown } from "../src/publish";
import { flaggedReport } from "../src/report";
import { resolveTown, townReview } from "../src/resolve";
import { localStore } from "../src/store";
import { revokePackVersion, syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const TOWN = "zz-qq-testville";
let db: TestDb;
let out: string;

beforeAll(async () => {
  db = await freshDatabase("pipeline");
  out = mkdtempSync(join(tmpdir(), "opentown-"));
  made.push(out);
});
const made: string[] = [];
afterAll(async () => {
  await db?.drop();
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const read = (p: string) => JSON.parse(readFileSync(join(out, p), "utf8"));

test("sync installs packs, ingests the town clipped to its boundary, and is idempotent", async () => {
  const r = await syncPacks(db.sql, PACKS);
  expect(r.installed).toContain("zz-testville@1.0.0");
  const counts = r.ingested.find((i) => i.pack === "zz-testville")!.counts;
  // 29 structures in the file, one outside the boundary.
  expect(counts.structures).toBe(28);
  const again = await syncPacks(db.sql, PACKS);
  expect(again.installed).toEqual([]);
  expect(again.ingested).toEqual([]);
  // The planner sees fresh rows before linking (a fresh town took minutes without this).
  const [st] = await db.sql`SELECT last_analyze FROM pg_stat_user_tables WHERE relname = 'claims'`;
  expect(st!.last_analyze).not.toBeNull();
  const [src] = await db.sql`SELECT field_allowlist FROM sources WHERE key = 'structures'`;
  expect(src!.field_allowlist).toEqual([
    "addr",
    "built",
    "eaves_m",
    "ground_m",
    "kind",
    "lot",
    "peak_m",
    "ref",
  ]);
});

test("resolve keeps measured heights and adds labelled estimates", async () => {
  const r = await resolveTown(db.sql, TOWN);
  expect(r.entities).toBeGreaterThan(50);
  const rows =
    await db.sql`SELECT r.key, r.method, r.confidence FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE e.stable_key = 'TV-100'`;
  const by = Object.fromEntries(rows.map((x) => [x.key, x]));
  expect(by["height.top_elevation_m"]!.method).toBe("measured");
  expect(by["roof.form"]!.method).toBe("estimated");
  expect(by["roof.form"]!.confidence).toBe("low");
  // Palette picks are recomputed from the stable key, never stored.
  expect(by["wall.material"]).toBeUndefined();
  // A second resolve with nothing changed reuses the same estimates (no new claims).
  const [before] = await db.sql`SELECT count(*)::int AS n FROM claims`;
  await resolveTown(db.sql, TOWN);
  const [after] = await db.sql`SELECT count(*)::int AS n FROM claims`;
  expect(after!.n).toBe(before!.n);
});

test("the currency check flags outlines recorded before the building was built", async () => {
  const flagged =
    await db.sql`SELECT e.stable_key, rg.flags FROM resolved_geometry rg JOIN entities e ON e.id = rg.entity_id
    JOIN resolved r ON r.entity_id = e.id AND r.key = 'built.year'
    WHERE rg.flags->>'currency' = 'possibly_outdated'`;
  const expected = await db.sql`SELECT e.stable_key FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE r.key = 'built.year' AND (r.value #>> '{}')::int >= 2001`;
  expect(flagged.map((f) => f.stable_key).sort()).toEqual(expected.map((x) => x.stable_key).sort());
  expect(expected.length).toBeGreaterThan(0);
});

test("publish writes a valid release of the area only, with provenance on every value", async () => {
  const r = await publishTown(db.sql, TOWN, localStore(out));
  expect(r.seq).toBe(1);
  // The release is its own beat in the town's history.
  const beat = await db.sql`SELECT kind, title FROM world_events WHERE release_id = ${r.releaseId}`;
  expect([...beat]).toEqual([{ kind: "era_upgrade", title: "release 1" }]);
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  expect(m.areas[0]!.slug).toBe("main");
  const keys = m.chunks.flatMap((c) => Object.keys(c.layers));
  expect(new Set(keys)).toEqual(new Set(["structures", "streets"]));
  const features = m.chunks.flatMap((c) =>
    c.layers.structures ? read(`data/${c.layers.structures.url}`).features : [],
  );
  const ids = features.map((f: { properties: Record<string, unknown> }) => f.properties["address.label"]);
  expect(ids).not.toContain("90 KILN ROAD");
  expect(ids).toContain("1 ORCHARD WAY");
  for (const f of features) {
    for (const k of Object.keys(f.properties))
      if (!k.startsWith("_")) expect(f.properties._p[k]).toBeDefined();
    expect(f.properties["parcel.loc_id"]).toBeUndefined();
  }
  const start = m.areas[0]!.start_camera;
  expect(start.position.u).toBeCloseTo(1.6);
});

test("a building shows the full number its address point gives, and knows its homes", async () => {
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  const features = m.chunks.flatMap((c) =>
    c.layers.structures ? read(`data/${c.layers.structures.url}`).features : [],
  ) as { properties: Record<string, unknown> & { _p: Record<string, unknown[]> } }[];
  const byLabel = (l: string) => features.find((f) => f.properties["address.label"] === l)!;
  // The buildings layer says only "11"; the address point inside says "11-13", and it wins by method.
  const pair = byLabel("11-13 ORCHARD WAY");
  expect(pair).toBeDefined();
  expect(pair.properties._p["address.label"]![0]).toBe("recorded");
  const homes = pair.properties.homes as {
    arrangement: string;
    homes: { number: string; storeys: number; span: number[] }[];
  };
  expect(homes.arrangement).toBe("side_by_side");
  expect(homes.homes.map((h) => [h.number, h.storeys])).toEqual([
    ["11", 2],
    ["13", 2],
  ]);
  // Numbers rise eastward along the street, so 11 has the western half.
  expect(pair.properties._p.homes![0]).toBe("estimated");
  const flats = byLabel("8 ORCHARD WAY").properties.homes as { arrangement: string; homes: unknown[] };
  expect(flats.arrangement).toBe("stacked");
  expect(flats.homes.length).toBe(2);
  const one = byLabel("9 ORCHARD WAY").properties.homes as { arrangement: string; homes: unknown[] };
  expect(one.arrangement).toBe("single");
  // A house whose address point is on the street, not inside it, reads exactly as before.
  const plain = byLabel("1 ORCHARD WAY");
  expect(plain.properties.homes).toBeUndefined();
  expect(plain.properties._p["address.label"]![0]).toBe("reported");
  // No published building shows fewer numbers than an address point inside it.
  const inside = await db.sql`
    SELECT r.value #>> '{}' AS building, a.value #>> '{}' AS point
    FROM entity_links l
    JOIN resolved r ON r.entity_id = l.from_entity_id AND r.key = 'address.label'
    JOIN resolved a ON a.entity_id = l.to_entity_id AND a.key = 'address.label'
    WHERE l.rel = 'contains'`;
  expect(inside.length).toBeGreaterThan(2);
  const numbers = (l: string) => splitNumbers(/^(\S+)/.exec(l)?.[1] ?? "").flatMap((x) => x.split(", "));
  for (const row of inside)
    for (const n of numbers(row.point)) expect(numbers(row.building.replace(/, /g, "-"))).toContain(n);
});

test("a detail cap clamps one building to its public-record massing", async () => {
  const [e] = await db.sql`SELECT id FROM entities WHERE stable_key = 'TV-102'`;
  await db.sql`INSERT INTO entity_restrictions (entity_id, kind, source) VALUES (${e!.id}, 'detail_cap', 'test')`;
  await publishTown(db.sql, TOWN, localStore(out));
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  const all = m.chunks.flatMap((c) =>
    c.layers.structures ? read(`data/${c.layers.structures.url}`).features : [],
  );
  const capped = all.find((f: { properties: { _id: string } }) => f.properties._id === e!.id);
  const keys = Object.keys(capped.properties).filter((k) => !k.startsWith("_"));
  expect(keys.length).toBeGreaterThan(0);
  for (const k of keys) expect(k.startsWith("height.")).toBe(true);
  expect(capped.properties._f.detail_cap).toBe(true);
  // an eave without a top never reaches the chunk: the top stands on the eave
  if (capped.properties["height.eave_elevation_m"] !== undefined)
    expect(capped.properties["height.top_elevation_m"]).toBeGreaterThanOrEqual(
      capped.properties["height.eave_elevation_m"],
    );
  await db.sql`UPDATE entity_restrictions SET active = false WHERE entity_id = ${e!.id}`;
});

test("revoking a pack version restores the prior resolved state exactly", async () => {
  const snapshot = async () =>
    (
      await db.sql`SELECT e.stable_key, r.key, r.value FROM resolved r JOIN entities e ON e.id = r.entity_id
        ORDER BY e.stable_key, r.key`
    ).map((x) => `${x.stable_key}|${x.key}|${JSON.stringify(x.value)}`);
  const before = await snapshot();
  // A corrections pack claims an observed roof form for one house.
  const dir = mkdtempSync(join(tmpdir(), "opentown-fix-"));
  made.push(dir);
  await Bun.write(
    join(dir, "fix", "pack.json"),
    JSON.stringify({
      name: "zz-fix",
      version: "1.0.0",
      kind: "corrections",
      title: "A correction",
      applies_to: { towns: [TOWN] },
      precedence: 50,
      claims: [
        {
          entity: { kind: "building", stable_key: "TV-100" },
          key: "roof.form",
          value: "hip",
          method: "observed_photo",
        },
      ],
    }),
  );
  await syncPacks(db.sql, [...PACKS, dir]);
  await resolveTown(db.sql, TOWN);
  const during = await snapshot();
  expect(during).toContain('TV-100|roof.form|"hip"');
  await revokePackVersion(db.sql, "zz-fix", "1.0.0", "test");
  await resolveTown(db.sql, TOWN);
  expect(await snapshot()).toEqual(before);
});

test("a door and a walk from a corrections pack replace the estimates, and the tap panel stops calling them estimated", async () => {
  const P = projector({ lon: 174.7805, lat: -41.2905, h_m: 0 });
  const at = (e: number, n: number) => P.toLonLat(e, n, 0).slice(0, 2) as [number, number];
  const door = [{ home: 0, position: at(-82, -5.6), bearing_deg: 180, steps: 2, rise_m: 0.36 }];
  const walk = [
    {
      home: 0,
      path: [at(-82, -5.6), at(-82, -9), at(-84, -10.4)],
      reaches_sidewalk: true,
      material: "brick",
      color: "#a85a44",
      width_m: 1.2,
    },
  ];
  const dir = mkdtempSync(join(tmpdir(), "opentown-door-"));
  made.push(dir);
  await Bun.write(
    join(dir, "doors", "pack.json"),
    JSON.stringify({
      name: "zz-doors",
      version: "1.0.0",
      kind: "corrections",
      title: "A measured door and walk",
      applies_to: { towns: [TOWN] },
      precedence: 50,
      claims: [
        {
          entity: { kind: "building", stable_key: "TV-100" },
          key: "door.positions",
          value: door,
          method: "measured",
        },
        {
          entity: { kind: "building", stable_key: "TV-100" },
          key: "front_walk.paths",
          value: walk,
          method: "measured",
        },
      ],
    }),
  );
  await syncPacks(db.sql, [...PACKS, dir]);
  await resolveTown(db.sql, TOWN);
  await publishTown(db.sql, TOWN, localStore(out));
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  const layer = m.layers.find((l) => l.key === "structures")!;
  const features = m.chunks.flatMap((c) =>
    c.layers.structures ? read(`data/${c.layers.structures.url}`).features : [],
  ) as ChunkFeature[];
  const byLabel = (l: string) => features.find((f) => f.properties["address.label"] === l)!;
  // The given door and walk are what is published, and no longer estimated.
  const one = byLabel("1 ORCHARD WAY");
  expect(one.properties["door.positions"]).toEqual(door);
  expect(one.properties["front_walk.paths"]).toEqual(walk);
  expect((one.properties._p as Record<string, string[]>)["door.positions"]![0]).toBe("seen");
  expect(inspectFeature(m, layer, one).notes.join(" ")).not.toContain("estimated.");
  // A house nobody corrected still says so.
  const other = byLabel("3 ORCHARD WAY");
  expect(inspectFeature(m, layer, other).notes).toContain("Door and walk are estimated.");
  await revokePackVersion(db.sql, "zz-doors", "1.0.0", "test");
  await resolveTown(db.sql, TOWN);
});

test("what someone has seen beats the town's record until the town catches up", async () => {
  const licenses = [
    {
      id: "testville-open",
      name: "Testville Open Data (invented)",
      url: TERMS_URL,
      redistribution: "allowed",
      attribution_required: false,
    },
  ];
  const label = async (key: string) => {
    const [r] =
      await db.sql`SELECT r.value, r.method, r.source_key FROM resolved r JOIN entities e ON e.id = r.entity_id
      WHERE e.stable_key = ${key} AND r.key = 'address.label'`;
    return r!;
  };
  // Two houses are seen to carry a new number; the town's record still says the old one.
  const visits = mkdtempSync(join(tmpdir(), "opentown-seen-"));
  made.push(visits);
  const seenClaim = (key: string, value: string) => ({
    entity: { kind: "building", stable_key: key },
    key: "address.label",
    value,
    method: "seen",
    confidence: "high",
    as_of: "2026-11-20",
    source: "visit",
    note: "The new number is on the door.",
  });
  await Bun.write(
    join(visits, "seen", "pack.json"),
    JSON.stringify({
      name: "zz-seen",
      version: "1.0.0",
      kind: "corrections",
      title: "Seen on site",
      applies_to: { towns: [TOWN] },
      precedence: 50,
      licenses,
      sources: [
        {
          key: "visit",
          connector: "observation",
          publisher: "Field visit",
          title: "Field visit",
          license: "testville-open",
          attribution: "Seen on site",
          ...CARD,
        },
      ],
      claims: [
        seenClaim("TV-100", "1A ORCHARD WAY"),
        seenClaim("TV-101", "3A ORCHARD WAY"),
        {
          entity: { kind: "building", stable_key: "TV-100" },
          key: "stories",
          value: 3,
          method: "seen",
          as_of: "2026-11-20",
          source: "visit",
          note: "Three floors counted from the street.",
        },
      ],
    }),
  );
  await syncPacks(db.sql, [...PACKS, visits]);
  const before = await resolveTown(db.sql, TOWN);
  expect(before.retired).toBe(0);
  expect(before.conflicts).toBe(0);
  expect(await label("TV-100")).toMatchObject({
    value: "1A ORCHARD WAY",
    method: "seen",
    source_key: "visit",
  });
  await publishTown(db.sql, TOWN, localStore(out));
  const live = read("data/testville/live.json");
  const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
  const layer = m.layers.find((l) => l.key === "structures")!;
  const features = () =>
    m.chunks.flatMap((c) =>
      c.layers.structures ? read(`data/${c.layers.structures.url}`).features : [],
    ) as ChunkFeature[];
  const byLabel = (l: string) => features().find((f) => f.properties["address.label"] === l)!;
  const shown = byLabel("1A ORCHARD WAY");
  expect((shown.properties._p as Record<string, unknown[]>)["address.label"]).toEqual([
    "seen",
    "high",
    "visit",
    "2026-11-20",
  ]);
  expect(inspectFeature(m, layer, shown).title).toBe("1A Orchard Way");
  const stories = inspectFeature(m, layer, shown).rows.find((r) => r.key === "stories")!;
  expect(stories.value).toBe("3");
  expect(stories.provenance).toBe("Seen on site, Field visit, 20 Nov 2026");
  expect(stories.estimated).toBe(false);

  // The town catches up on one house (the same number) and disagrees on the other.
  const town = mkdtempSync(join(tmpdir(), "opentown-update-"));
  made.push(town);
  const outlines = JSON.parse(
    readFileSync(join(ROOT, "tests/fixtures/packs/zz-testville/data/structures.geojson"), "utf8"),
  );
  const newer: Record<string, string> = { "TV-100": "1A ORCHARD WAY", "TV-101": "3B ORCHARD WAY" };
  await Bun.write(
    join(town, "update", "data", "structures.geojson"),
    JSON.stringify({
      type: "FeatureCollection",
      features: outlines.features
        .filter((f: { properties: { ref: string } }) => f.properties.ref in newer)
        .map((f: { properties: { ref: string } }) => ({
          ...f,
          properties: { ...f.properties, addr: newer[f.properties.ref] },
        })),
    }),
  );
  await Bun.write(
    join(town, "update", "pack.json"),
    JSON.stringify({
      name: "zz-town-update",
      version: "1.0.0",
      kind: "layer",
      title: "A newer town record",
      applies_to: { towns: [TOWN] },
      // Above the town's own pack, so the newer record is the one that counts.
      precedence: 110,
      licenses,
      sources: [
        {
          key: "structures",
          connector: "geojson-file",
          path: "data/structures.geojson",
          title: "Testville structures (invented)",
          publisher: "Testville Council",
          license: "testville-open",
          attribution: "Testville Council",
          ...CARD,
        },
      ],
      layers: [
        {
          key: "structures",
          entity_kind: "building",
          geometry: "polygon",
          from: "structures",
          id: "ref",
          fields: { "address.label": { from: "addr" } },
          method: "recorded",
          geometry_as_of: "2026-12-01",
        },
      ],
    }),
  );
  await syncPacks(db.sql, [...PACKS, visits, town]);
  const after = await resolveTown(db.sql, TOWN);
  expect(after.retired).toBe(1);
  expect(after.conflicts).toBe(1);
  // The matching one is retired: the town's own record shows again.
  expect((await label("TV-100")).method).not.toBe("seen");
  expect((await label("TV-100")).value).toBe("1A ORCHARD WAY");
  // The conflicting one stays, and is listed for a person.
  expect(await label("TV-101")).toMatchObject({ value: "3A ORCHARD WAY", method: "seen" });
  // What was seen about storeys has no town record to catch up with.
  const [st] = await db.sql`SELECT r.method FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE e.stable_key = 'TV-100' AND r.key = 'stories'`;
  expect(st!.method).toBe("seen");
  const report = await flaggedReport(db.sql, TOWN);
  expect(report.conflicts).toEqual([
    {
      stable_key: "TV-101",
      key: "address.label",
      seen_value: "3A ORCHARD WAY",
      seen_on: "2026-11-20",
      seen_by: "Field visit",
      why: "The new number is on the door.",
      town_value: "3B ORCHARD WAY",
      town_as_of: "2026-12-01",
    },
  ]);
  expect(report.retired.map((r) => r.stable_key)).toEqual(["TV-100"]);
  expect(report.retired[0]!.note).toContain("now agrees");
  // The town's own claims were never edited: the old number is still on record.
  const [old] = await db.sql`SELECT count(*)::int AS n FROM claims c JOIN entities e ON e.id = c.entity_id
    WHERE e.stable_key = 'TV-100' AND c.key = 'address.label' AND c.value = '"1 ORCHARD WAY"'::jsonb AND c.method <> 'seen'`;
  expect(old!.n).toBe(1);

  // A house rebuilt after its outline was recorded is listed, and published as the possibly old shape.
  expect(report.outlines.map((o) => o.stable_key)).toContain("TV-104");
  await publishTown(db.sql, TOWN, localStore(out));
  const live2 = read("data/testville/live.json");
  const m2 = ReleaseManifest.parse(read(`data/${live2.manifest.url}`));
  const rebuilt = m2.chunks
    .flatMap((c) => (c.layers.structures ? read(`data/${c.layers.structures.url}`).features : []))
    .find((f: ChunkFeature) => f.properties["address.label"] === "9 ORCHARD WAY") as ChunkFeature;
  expect(rebuilt.properties._p._geometry![0]).toBe("estimated");
  const note = inspectFeature(m2, m2.layers.find((l) => l.key === "structures")!, rebuilt).notes;
  expect(note).toContain("The town's outline may show the house that stood here before.");
  expect(note).toContain("Outline: estimated, testville structures (invented).");
});

test("a pinned correction stays when the town catches up, and the review hears about the pin", async () => {
  const [seen] = await db.sql<{ entity_id: string; id: string }[]>`
    SELECT c.entity_id, c.id FROM claims c JOIN entities e ON e.id = c.entity_id
    WHERE e.stable_key = 'TV-100' AND c.key = 'address.label' AND c.method = 'seen'`;
  await db.sql`INSERT INTO resolution_pins (entity_id, key, claim_id, reason)
    VALUES (${seen!.entity_id}, 'address.label', ${seen!.id}, 'a person chose it')`;
  try {
    // Without the pin the town's newer, agreeing record retires this correction (see the test above).
    const review = await townReview(db.sql, TOWN);
    expect(review.retired).toEqual([]);
    expect(review.conflicts.map((c) => c.entity_id)).not.toContain(seen!.entity_id);
    const after = await resolveTown(db.sql, TOWN);
    expect(after.retired).toBe(0);
    const [shown] =
      await db.sql`SELECT r.value, r.method FROM resolved r JOIN entities e ON e.id = r.entity_id
      WHERE e.stable_key = 'TV-100' AND r.key = 'address.label'`;
    expect(shown).toMatchObject({ value: "1A ORCHARD WAY", method: "seen" });
  } finally {
    await db.sql`DELETE FROM resolution_pins WHERE claim_id = ${seen!.id}`;
    await resolveTown(db.sql, TOWN);
  }
});

test("a second sync after a one-house change writes only that house's estimate rows", async () => {
  const estimateRows = async () =>
    db.sql<{ id: string; stable_key: string }[]>`
      SELECT c.id, e.stable_key FROM claims c JOIN entities e ON e.id = c.entity_id
      JOIN pack_versions v ON v.id = c.pack_version_id JOIN packs p ON p.id = v.pack_id
      WHERE p.name = 'core-estimates'`;
  await resolveTown(db.sql, TOWN);
  const before = await estimateRows();
  const known = new Set(before.map((r) => r.id));
  // An unchanged second run writes nothing.
  await resolveTown(db.sql, TOWN);
  expect((await estimateRows()).length).toBe(before.length);
  const dir = mkdtempSync(join(tmpdir(), "opentown-one-"));
  made.push(dir);
  await Bun.write(
    join(dir, "one", "pack.json"),
    JSON.stringify({
      name: "zz-one",
      version: "1.0.0",
      kind: "corrections",
      title: "One house",
      applies_to: { towns: [TOWN] },
      precedence: 50,
      claims: [
        {
          entity: { kind: "building", stable_key: "TV-100" },
          key: "roof.form",
          value: "hip",
          method: "observed_photo",
        },
      ],
    }),
  );
  await syncPacks(db.sql, [...PACKS, dir]);
  await resolveTown(db.sql, TOWN);
  const added = (await estimateRows()).filter((r) => !known.has(r.id));
  expect(added.every((r) => r.stable_key === "TV-100")).toBe(true);
  // The replaced guesses of the one house are gone, not kept as closed history; no estimate row is left closed.
  const closed = await db.sql<{ stable_key: string }[]>`
    SELECT e.stable_key FROM claim_retractions r JOIN claims c ON c.id = r.claim_id
    JOIN entities e ON e.id = c.entity_id JOIN pack_versions v ON v.id = c.pack_version_id
    JOIN packs p ON p.id = v.pack_id WHERE p.name = 'core-estimates'`;
  expect(closed.length).toBe(0);
  const nowIds = new Set((await estimateRows()).map((r) => r.id));
  const replaced = [...known].filter((id) => !nowIds.has(id));
  expect(replaced.length).toBeGreaterThan(0);
  await revokePackVersion(db.sql, "zz-one", "1.0.0", "test");
  await resolveTown(db.sql, TOWN);
});
