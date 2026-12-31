// Conflation inside ingest, on Testville: packs written on the fly are synced into one database, and
// the town's entities, claims, aliases and lineage are read back. Needs a database
// (OPENTOWN_TEST_DATABASE_URL); the pure rules are covered in conflation.test.ts.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, ReleaseManifest } from "@opentown/contracts";
import { CARD, TERMS_URL } from "../../tests/support/card";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { publishTown } from "../src/publish";
import { resolveTown } from "../src/resolve";
import { GONE_NOTE } from "../src/resolve/gone";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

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
  db = await freshDatabase("conflation");
});
afterAll(async () => {
  await db?.drop();
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

// ---- packs written on the fly, placed by metres from a point inside the town ----
const LON0 = 174.779;
const LAT0 = -41.291;
const M_LAT = 111_320;
const ll = (x: number, y: number): [number, number] => [
  Math.round((LON0 + x / (M_LAT * Math.cos((LAT0 * Math.PI) / 180))) * 1e8) / 1e8,
  Math.round((LAT0 + y / M_LAT) * 1e8) / 1e8,
];
const point = (x: number, y: number) => ({ type: "Point", coordinates: ll(x, y) });
const box = (x: number, y: number, w: number, h: number) => ({
  type: "Polygon",
  coordinates: [[ll(x, y), ll(x + w, y), ll(x + w, y + h), ll(x, y + h), ll(x, y)]],
});

interface Feature {
  id: string;
  geometry: unknown;
  props?: Record<string, unknown>;
}
interface PackDef {
  name: string;
  version?: string;
  precedence: number;
  /** The source's key, which is also the namespace its claims are credited under. */
  source: string;
  layer: string;
  entity_kind: string;
  geometry: "point" | "polygon";
  method: string;
  attrs: { key: string; from: string; type: "number" | "string" }[];
  /** The attributes this pack registers; a key may be registered by one pack only (default: all it maps). */
  defines?: { key: string; from: string; type: "number" | "string" }[];
  /** Absent: the layer is written as it was before matching existed. */
  conflate?: Record<string, unknown>;
  features: Feature[];
  geometry_as_of?: string;
  render?: Record<string, unknown>;
  /** The layer is the authority on whether its things exist. */
  existence_authority?: true;
}

function writePack(root: string, p: PackDef) {
  const dir = join(root, p.name);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(
    join(dir, "data", "f.geojson"),
    JSON.stringify({
      type: "FeatureCollection",
      features: p.features.map((f) => ({
        type: "Feature",
        properties: { id: f.id, ...f.props },
        geometry: f.geometry,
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
      precedence: p.precedence,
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
      attributes: (p.defines ?? p.attrs).map((a) => ({ key: a.key, type: a.type, label: a.key })),
      layers: [
        {
          key: p.layer,
          entity_kind: p.entity_kind,
          geometry: p.geometry,
          from: p.source,
          id: "id",
          fields: Object.fromEntries(p.attrs.map((a) => [a.key, { from: a.from }])),
          method: p.method,
          geometry_as_of: p.geometry_as_of,
          conflate: p.conflate,
          render: p.render,
          existence_authority: p.existence_authority,
        },
      ],
    }),
  );
}

/** Sync the given packs (each at the version it names) on top of Testville. */
async function syncWith(reviewed: string[], packs: PackDef[]) {
  const root = mkdtempSync(join(tmpdir(), "opentown-conflate-"));
  made.push(root);
  for (const p of packs) writePack(root, p);
  return syncPacks(db.sql, [...BASE_PACKS, root], () => {}, { reviewed });
}
const sync = (...packs: PackDef[]) => syncWith([], packs);
/**
 * A load that closes, replaces or splits a house waits for a look: this reads the list it was held with, as a person
 * would, and loads it by naming the list as reviewed.
 */
async function syncLooked(...packs: PackDef[]) {
  const held = await sync(...packs);
  expect(held.heldForReview.length).toBeGreaterThan(0);
  expect(held.ingested.filter((i) => packs.some((p) => p.name === i.pack))).toEqual([]);
  return syncWith(
    held.heldForReview.map((h) => h.reviewId),
    packs,
  );
}
const countsOf = (r: Awaited<ReturnType<typeof sync>>, pack: string) =>
  r.ingested.find((i) => i.pack === pack)!.counts;

const open = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM claim_retractions r WHERE r.claim_id = ${alias}.id)`;

// ---- trees ----
const treeAttrs = [
  { key: "tree.height_m", from: "h", type: "number" as const },
  { key: "tree.species", from: "sp", type: "string" as const },
];
const census: PackDef = {
  name: "zz-trees-a-census",
  precedence: 80,
  source: "census",
  layer: "census",
  entity_kind: "tree",
  geometry: "point",
  method: "recorded",
  attrs: [{ key: "tree.species", from: "sp", type: "string" }],
  defines: treeAttrs,
  conflate: {
    kind: "tree",
    id_stability: "stable",
    accuracy_m: 1,
    tree_authority: "census",
    fields: { in_row: "row" },
  },
  features: [
    { id: "T1", geometry: point(0, 0), props: { sp: "Acer rubrum", row: true } },
    { id: "T2", geometry: point(10, 0), props: { sp: "Quercus rubra", row: true } },
  ],
};
const lidar: PackDef = {
  name: "zz-trees-b-lidar",
  precedence: 40,
  source: "lidar",
  layer: "lidar",
  entity_kind: "tree",
  geometry: "point",
  method: "measured",
  attrs: treeAttrs,
  defines: [],
  conflate: {
    kind: "tree",
    id_stability: "stable",
    accuracy_m: 0.5,
    tree_authority: "refiner",
    fields: { in_row: "row" },
  },
  features: [
    // Within 1 m of T1 (jittered): the same tree, whatever else disagrees.
    { id: "L1", geometry: point(0.4, 0.3), props: { h: 12.4, sp: "ACER RUBRUM", row: true } },
    // About 2 m from T2, on the same curb: refines it by the 1:1 assignment.
    { id: "L2", geometry: point(12, 0.5), props: { h: 9.1, row: true } },
    // A yard tree outside the right-of-way: a new tree.
    { id: "L3", geometry: point(30, 30), props: { h: 7, sp: "Pinus strobus", row: false } },
    // Inside the right-of-way with no census tree near: the census owns existence, so nothing is minted.
    { id: "L4", geometry: point(50, 0), props: { h: 5, row: true } },
  ],
};
const dump: PackDef = {
  name: "zz-trees-c-dump",
  precedence: 20,
  source: "dump",
  layer: "dump",
  entity_kind: "tree",
  geometry: "point",
  method: "estimated",
  attrs: treeAttrs,
  defines: [],
  conflate: { kind: "tree", id_stability: "none", accuracy_m: 2, fields: { in_row: "row" } },
  features: [
    { id: "D1", geometry: point(0.2, 0), props: { h: 3, sp: "Ulmus", row: true } },
    { id: "D2", geometry: point(10.3, 0.2), props: { h: 4, sp: "Ulmus", row: true } },
  ],
};

test("trees: 1 m exclusion, curb-order refinement, yard trees minted, a trampling pack credited nothing", async () => {
  const r = await sync(census, lidar, dump);
  expect(countsOf(r, "zz-trees-a-census")).toMatchObject({ census: 2, census_net_new: 2 });
  expect(countsOf(r, "zz-trees-b-lidar")).toMatchObject({
    lidar_net_new: 1,
    lidar_refinements: 2,
    lidar_dropped: 1,
    lidar_cannot_link: 0,
  });
  expect(countsOf(r, "zz-trees-c-dump")).toMatchObject({ dump_net_new: 0, dump_trample_attempts: 2 });

  // Two census trees and one yard tree: the jittered and the near records added no stacked tree.
  const trees =
    await db.sql`SELECT stable_key FROM entities WHERE town_id = ${TOWN} AND kind = 'tree' ORDER BY stable_key`;
  expect(trees.map((t) => t.stable_key)).toEqual(["L3", "T1", "T2"]);
  const [stacked] = await db.sql`
    SELECT count(*)::int AS n FROM geometry_claims a JOIN geometry_claims b ON a.entity_id < b.entity_id
    JOIN entities e ON e.id = a.entity_id AND e.kind = 'tree'
    JOIN entities f ON f.id = b.entity_id AND f.kind = 'tree'
    WHERE NOT EXISTS (SELECT 1 FROM geometry_claim_retractions r WHERE r.geometry_claim_id IN (a.id, b.id))
      AND ST_Distance(a.geom::geography, b.geom::geography) <= 1.0`;
  expect(stacked!.n).toBe(0);

  // Credit stays where it began: the census keeps its species, LiDAR adds only heights and the yard tree.
  const credit = await db.sql`
    SELECT c.source_namespace AS ns, e.stable_key AS k, c.key FROM claims c JOIN entities e ON e.id = c.entity_id
    WHERE e.kind = 'tree' AND ${db.sql.unsafe(open("c"))} ORDER BY 1, 2, 3`;
  expect(credit.map((c) => `${c.ns}:${c.k}:${c.key}`)).toEqual([
    "census:T1:tree.species",
    "census:T2:tree.species",
    "lidar:L3:tree.height_m",
    "lidar:L3:tree.species",
    "lidar:T1:tree.height_m",
    "lidar:T2:tree.height_m",
  ]);
  // The trampling pack made nothing current: every row it wrote is kept as a fact that lost, closed with its reason.
  const [current] = await db.sql`SELECT
    (SELECT count(*) FROM claims c WHERE c.source_namespace = 'dump' AND ${db.sql.unsafe(open("c"))})::int
    + (SELECT count(*) FROM geometry_claims g WHERE g.source_namespace = 'dump'
      AND NOT EXISTS (SELECT 1 FROM geometry_claim_retractions r WHERE r.geometry_claim_id = g.id))::int AS n`;
  expect(current!.n).toBe(0);
  const lost = await db.sql`SELECT e.stable_key AS k, c.key, c.as_of::text AS as_of, r.reason
    FROM claims c JOIN claim_retractions r ON r.claim_id = c.id JOIN entities e ON e.id = c.entity_id
    WHERE c.source_namespace = 'dump' ORDER BY 1, 2`;
  expect(lost.length).toBeGreaterThan(0);
  for (const l of lost) expect(l.reason).toStartWith("rejected: ");
  const outlines = await db.sql`SELECT g.external_id FROM geometry_claims g
    JOIN geometry_claim_retractions r ON r.geometry_claim_id = g.id WHERE g.source_namespace = 'dump' ORDER BY 1`;
  expect(outlines.map((o) => o.external_id)).toEqual(["dump/D1", "dump/D2"]);
});

// ---- an id-unstable pack ----
const houses = (version: string, swap: boolean): PackDef => ({
  name: "zz-houses-gis",
  version,
  precedence: 50,
  source: "houses",
  layer: "houses",
  entity_kind: "gis_house",
  geometry: "polygon",
  method: "recorded",
  attrs: [{ key: "house.height_m", from: "h", type: "number" }],
  conflate: { kind: "building", id_stability: "none" },
  geometry_as_of: "2024-01-01",
  features: [
    // The layer is renumbered between versions: the same outlines carry the other row's id.
    { id: swap ? "2" : "1", geometry: box(0, 100, 10, 10), props: { h: 10 } },
    { id: swap ? "1" : "2", geometry: box(20, 100, 10, 10), props: { h: 20 } },
  ],
});

test("an id-unstable pack renumbered between versions does not move values onto the neighbouring house", async () => {
  await sync(houses("1.0.0", false));
  const r = await sync(houses("1.0.1", true));
  expect(r.ingested.find((i) => i.pack === "zz-houses-gis")).toBeDefined();
  const rows = await db.sql`
    SELECT e.stable_key AS k, c.value AS h, round(ST_X(ST_Centroid(g.geom))::numeric, 5)::float AS x
    FROM entities e JOIN claims c ON c.entity_id = e.id AND c.key = 'house.height_m' AND ${db.sql.unsafe(open("c"))}
    JOIN geometry_claims g ON g.entity_id = e.id
    WHERE e.kind = 'gis_house' ORDER BY x`;
  // The west house still says 10 and the east one 20, and the entities are the same two.
  expect(rows.map((x) => [x.k, x.h])).toEqual([
    ["1", 10],
    ["2", 20],
  ]);
  const [cnt] = await db.sql`SELECT count(*)::int AS n FROM entities WHERE kind = 'gis_house'`;
  expect(cnt!.n).toBe(2);
  const aliases =
    await db.sql`SELECT DISTINCT a.id_stability FROM entity_aliases a JOIN entities e ON e.id = a.entity_id WHERE e.kind = 'gis_house'`;
  expect(aliases.map((a) => a.id_stability)).toEqual(["none"]);
});

// ---- demolition and rebuild ----
const home = (version: string, ring: Feature["geometry"], built: number, asOf: string): PackDef => ({
  name: "zz-homes-gis",
  version,
  precedence: 50,
  source: "homes",
  layer: "homes",
  entity_kind: "gis_home",
  geometry: "polygon",
  method: "recorded",
  attrs: [{ key: "home.units", from: "units", type: "number" }],
  conflate: { kind: "building", id_stability: "stable", fields: { built_year: "built" } },
  geometry_as_of: asOf,
  features: [{ id: "H-1", geometry: ring, props: { units: built > 2000 ? 2 : 1, built } }],
});

test("a house replaced by a duplex closes via replaced_by, and a reused old id routes to the duplex", async () => {
  await sync(home("1.0.0", box(0, 200, 12, 10), 1950, "2020-01-01"));
  await syncLooked(home("1.0.1", box(0, 200, 14, 10), 2024, "2024-06-01"));
  const homes =
    await db.sql`SELECT id, stable_key, lower(valid_to_window)::text AS closed, born_seq::int AS born
    FROM entities WHERE kind = 'gis_home' ORDER BY born_seq`;
  expect(homes.length).toBe(2);
  const [old, duplex] = homes as unknown as {
    id: string;
    stable_key: string;
    closed: string | null;
    born: number;
  }[];
  expect(old!.stable_key).toBe("H-1");
  expect(old!.closed).toBe("2024-06-01");
  expect(duplex!.closed).toBeNull();
  expect(duplex!.born).toBeGreaterThan(old!.born);
  const edges = await db.sql`SELECT from_entity_id AS f, to_entity_id AS t, kind FROM entity_lineage`;
  expect(edges.filter((e) => e.f === old!.id)).toEqual([{ f: old!.id, t: duplex!.id, kind: "replaced_by" }]);
  // The old id moved to the new incarnation; the demolished house's alias was detached, not deleted.
  const al = await db.sql`SELECT entity_id, detached_at IS NOT NULL AS gone, detach_reason FROM entity_aliases
    WHERE source_namespace = 'homes' ORDER BY created_at, id`;
  expect(al.map((a) => [a.entity_id, a.gone, a.detach_reason])).toEqual([
    [old!.id, true, "teardown"],
    [duplex!.id, false, null],
  ]);

  // The source still maps the id to the demolished house: the next update fails verification there.
  await db.sql`UPDATE entity_aliases SET entity_id = ${old!.id}::uuid
    WHERE source_namespace = 'homes' AND detached_at IS NULL`;
  await sync(home("1.0.2", box(0, 200, 14.2, 10), 2024, "2025-03-01"));
  const [cnt] = await db.sql`SELECT count(*)::int AS n FROM entities WHERE kind = 'gis_home'`;
  expect(cnt!.n).toBe(2);
  const live = await db.sql`SELECT entity_id, detach_reason FROM entity_aliases
    WHERE source_namespace = 'homes' AND detached_at IS NULL`;
  expect(live.map((a) => a.entity_id)).toEqual([duplex!.id]);
  const gone =
    await db.sql`SELECT detach_reason FROM entity_aliases WHERE entity_id = ${old!.id}::uuid AND detached_at IS NOT NULL`;
  expect(gone.map((a) => a.detach_reason)).toContain("entity_closed");
  // The new outline landed on the duplex, never on the demolished house.
  const [onOld] =
    await db.sql`SELECT count(*)::int AS n FROM geometry_claims WHERE entity_id = ${old!.id}::uuid AND as_of = '2025-03-01'`;
  expect(onOld!.n).toBe(0);
  const [onNew] =
    await db.sql`SELECT count(*)::int AS n FROM geometry_claims WHERE entity_id = ${duplex!.id}::uuid AND as_of = '2025-03-01'`;
  expect(onNew!.n).toBe(1);

  // Replacing kept every older fact as history: the demolished house still holds its claims and outlines.
  const [kept] = await db.sql`SELECT
    (SELECT count(*)::int FROM claims WHERE entity_id = ${old!.id}::uuid) AS claims,
    (SELECT count(*)::int FROM geometry_claims WHERE entity_id = ${old!.id}::uuid) AS outlines`;
  expect(kept!.claims).toBeGreaterThan(0);
  expect(kept!.outlines).toBeGreaterThan(0);
  // Every fact written on the way names its source and says when it arrived, on both incarnations.
  const [bare] = await db.sql`SELECT
    (SELECT count(*)::int FROM claims WHERE source_id IS NULL AND source_namespace IS NULL) AS claims,
    (SELECT count(*)::int FROM geometry_claims WHERE source_id IS NULL AND source_namespace IS NULL) AS outlines`;
  expect(bare).toEqual({ claims: 0, outlines: 0 });
  const [stamped] = await db.sql`SELECT count(*)::int AS n FROM geometry_claims
    WHERE entity_id IN (${old!.id}::uuid, ${duplex!.id}::uuid) AND created_at IS NOT NULL AND source_namespace = 'homes'`;
  expect(stamped!.n).toBeGreaterThan(1);
});

// ---- replacing a home, resolved ----
const dwelling = (version: string, ring: Feature["geometry"], built: number, asOf: string): PackDef => ({
  ...home(version, ring, built, asOf),
  name: "zz-dwell-gis",
  source: "dwell",
  layer: "dwell",
  entity_kind: "gis_dwelling",
  attrs: [{ key: "dwell.units", from: "units", type: "number" }],
});
const notes: PackDef = {
  name: "zz-notes-gis",
  precedence: 30,
  source: "notes",
  layer: "notes",
  entity_kind: "gis_note",
  geometry: "point",
  method: "recorded",
  attrs: [{ key: "note.text", from: "text", type: "string" }],
  features: [{ id: "N-1", geometry: point(100, 100), props: { text: "kept" } }],
};

test("replacing a home through intake, matching and resolving only retires its facts: all stay, none is current", async () => {
  await sync(dwelling("1.0.0", box(0, 250, 12, 10), 1950, "2020-01-01"), notes);
  const [before] = await db.sql`SELECT id FROM entities WHERE kind = 'gis_dwelling'`;
  const oldId = before!.id as string;
  // A second pack's fact and a link, both about the house that is about to be replaced.
  const [nv] =
    await db.sql`SELECT v.id FROM pack_versions v JOIN packs p ON p.id = v.pack_id WHERE p.name = 'zz-notes-gis'`;
  await db.sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence, source_namespace)
    VALUES (${oldId}::uuid, 'note.text', '"seen"', ${nv!.id}::uuid, 'recorded', 'high', 'notes')`;
  // A link from the house, made before it is replaced: replacing must leave it alone.
  const [note] = await db.sql`SELECT id FROM entities WHERE kind = 'gis_note' AND stable_key = 'N-1'`;
  await db.sql`INSERT INTO entity_links (from_entity_id, to_entity_id, rel, pack_version_id, method, confidence)
    VALUES (${oldId}::uuid, ${note!.id}::uuid, 'noted_by', ${nv!.id}::uuid, 'recorded', 'high')`;
  await syncLooked(dwelling("1.0.1", box(0, 250, 14, 10), 2024, "2024-06-01"), notes);
  const [dup] = await db.sql`SELECT id FROM entities WHERE kind = 'gis_dwelling' AND valid_to_window IS NULL`;
  const newId = dup!.id as string;
  expect(newId).not.toBe(oldId);
  await resolveTown(db.sql, TOWN);

  // Nothing was erased: the old house keeps its entity, claims, outlines and link.
  const [kept] = await db.sql`SELECT
    (SELECT count(*)::int FROM entities WHERE id = ${oldId}::uuid) AS entity,
    (SELECT count(*)::int FROM claims WHERE entity_id = ${oldId}::uuid) AS claims,
    (SELECT count(*)::int FROM geometry_claims WHERE entity_id = ${oldId}::uuid) AS outlines,
    (SELECT count(*)::int FROM entity_links WHERE from_entity_id = ${oldId}::uuid) AS links`;
  expect(kept!.entity).toBe(1);
  expect(kept!.claims).toBeGreaterThanOrEqual(2);
  expect(kept!.outlines).toBeGreaterThan(0);
  expect(kept!.links).toBe(1);
  // The replacing pack's older facts about it are retracted, as history.
  const [gone] = await db.sql`SELECT
    (SELECT count(*)::int FROM claims c JOIN claim_retractions r ON r.claim_id = c.id
      WHERE c.entity_id = ${oldId}::uuid AND c.source_namespace = 'dwell') AS claims,
    (SELECT count(*)::int FROM geometry_claims g JOIN geometry_claim_retractions r ON r.geometry_claim_id = g.id
      WHERE g.entity_id = ${oldId}::uuid) AS outlines`;
  expect(gone!.claims).toBeGreaterThan(0);
  expect(gone!.outlines).toBeGreaterThan(0);
  // Only the new incarnation is current.
  const current =
    await db.sql`SELECT DISTINCT entity_id FROM resolved WHERE entity_id IN (${oldId}::uuid, ${newId}::uuid)`;
  expect(current.map((r) => r.entity_id)).toEqual([newId]);
  const shapes =
    await db.sql`SELECT DISTINCT entity_id FROM resolved_geometry WHERE entity_id IN (${oldId}::uuid, ${newId}::uuid)`;
  expect(shapes.map((r) => r.entity_id)).toEqual([newId]);
  // Every fact about either house names its source and when it arrived.
  const [bare] = await db.sql`SELECT
    (SELECT count(*)::int FROM claims WHERE entity_id IN (${oldId}::uuid, ${newId}::uuid)
      AND (created_at IS NULL OR (source_id IS NULL AND source_namespace IS NULL))) AS claims,
    (SELECT count(*)::int FROM geometry_claims WHERE entity_id IN (${oldId}::uuid, ${newId}::uuid)
      AND (created_at IS NULL OR (source_id IS NULL AND source_namespace IS NULL))) AS outlines,
    (SELECT count(*)::int FROM entity_links WHERE created_at IS NULL OR pack_version_id IS NULL) AS links`;
  expect(bare).toEqual({ claims: 0, outlines: 0, links: 0 });
});

// ---- a rowhouse block and its units ----
const rowPack = (
  name: string,
  source: string,
  layer: string,
  precedence: number,
  features: Feature[],
  definesAttr = true,
): PackDef => ({
  name,
  precedence,
  source,
  layer,
  entity_kind: "rowhouse",
  geometry: "polygon",
  method: "recorded",
  attrs: [{ key: "row.label", from: "label", type: "string" }],
  defines: definesAttr ? undefined : [],
  conflate: { kind: "building", id_stability: "stable" },
  geometry_as_of: "2024-01-01",
  features,
});

test("rowhouse units inside a block become part_of edges and one group instead of overlapping shells", async () => {
  const r = await sync(
    rowPack("zz-rows-a-block", "block", "block", 60, [
      { id: "R", geometry: box(0, 300, 40, 10), props: { label: "Block" } },
    ]),
    rowPack(
      "zz-rows-b-units",
      "units",
      "units",
      70,
      [
        { id: "U1", geometry: box(0, 300, 10, 10), props: { label: "Unit 1" } },
        { id: "U2", geometry: box(10, 300, 10, 10), props: { label: "Unit 2" } },
      ],
      false,
    ),
  );
  expect(countsOf(r, "zz-rows-b-units")).toMatchObject({ units_net_new: 2, units_part_groups: 1 });
  const edges = await db.sql`
    SELECT l.kind, f.stable_key AS f, t.stable_key AS t FROM entity_lineage l
    JOIN entities f ON f.id = l.from_entity_id JOIN entities t ON t.id = l.to_entity_id
    WHERE f.kind = 'rowhouse' ORDER BY f.stable_key`;
  expect(edges.map((e) => `${e.f}>${e.t}:${e.kind}`)).toEqual(["U1>R:part_of", "U2>R:part_of"]);
  const [cnt] = await db.sql`SELECT count(*)::int AS n FROM entities WHERE kind = 'rowhouse'`;
  expect(cnt!.n).toBe(3);
});

test("the same packs ingested again in a fresh database give the same lineage and aliases", async () => {
  const again = await freshDatabase("conflation-again");
  try {
    const shape = async (sql: TestDb["sql"]) =>
      (
        await sql`
        SELECT f.stable_key AS f, t.stable_key AS t, l.kind FROM entity_lineage l
        JOIN entities f ON f.id = l.from_entity_id JOIN entities t ON t.id = l.to_entity_id ORDER BY 1, 2, 3`
      ).map((r) => `${r.f}>${r.t}:${r.kind}`);
    const root = mkdtempSync(join(tmpdir(), "opentown-conflate-"));
    made.push(root);
    // The same two row packs, written with their features in the opposite order.
    writePack(
      root,
      rowPack("zz-rows-a-block", "block", "block", 60, [
        { id: "R", geometry: box(0, 300, 40, 10), props: { label: "Block" } },
      ]),
    );
    writePack(
      root,
      rowPack(
        "zz-rows-b-units",
        "units",
        "units",
        70,
        [
          { id: "U2", geometry: box(10, 300, 10, 10), props: { label: "Unit 2" } },
          { id: "U1", geometry: box(0, 300, 10, 10), props: { label: "Unit 1" } },
        ],
        false,
      ),
    );
    await syncPacks(again.sql, [...BASE_PACKS, root]);
    expect(await shape(again.sql)).toEqual(
      await shape(db.sql).then((all) => all.filter((e) => e.includes("U"))),
    );
  } finally {
    await again.drop();
  }
});

// ---- one real tree is one tree, whichever list it comes from ----
const stand = (kind: string, ns: string) => ({
  name: `zz-${kind}-${ns}`,
  precedence: 50,
  source: ns,
  layer: ns,
  entity_kind: kind,
  geometry: "point" as const,
  method: "recorded",
  render: { recipe: "tree" },
  attrs: [
    { key: `${kind}.species`, from: "sp", type: "string" as const },
    { key: `${kind}.height_m`, from: "h", type: "number" as const },
  ],
  conflate: { kind: "tree", id_stability: "stable", accuracy_m: 1, tree_authority: "census" },
});

/** Every row of the kinds' trees as the database holds them, for a before and after comparison. */
async function tableRows(kind: string) {
  const q = (text: string) => db.sql.unsafe(text).then((r) => r.map((x) => x.j));
  const ofKind = `(SELECT id FROM entities WHERE kind = '${kind}')`;
  return {
    entities: await q(`SELECT to_jsonb(x) AS j FROM entities x WHERE kind = '${kind}' ORDER BY id`),
    aliases: await q(
      `SELECT to_jsonb(x) AS j FROM entity_aliases x WHERE entity_id IN ${ofKind} ORDER BY id`,
    ),
    lineage: await q(
      `SELECT to_jsonb(x) AS j FROM entity_lineage x WHERE from_entity_id IN ${ofKind} ORDER BY from_entity_id, to_entity_id, kind`,
    ),
    outlines: await q(
      `SELECT to_jsonb(x) - 'geom' AS j FROM geometry_claims x WHERE entity_id IN ${ofKind} ORDER BY id`,
    ),
    outline_retractions: await q(
      `SELECT to_jsonb(x) AS j FROM geometry_claim_retractions x WHERE geometry_claim_id IN
        (SELECT id FROM geometry_claims WHERE entity_id IN ${ofKind}) ORDER BY geometry_claim_id`,
    ),
    claims: await q(`SELECT to_jsonb(x) AS j FROM claims x WHERE entity_id IN ${ofKind} ORDER BY id`),
    claim_retractions: await q(
      `SELECT to_jsonb(x) AS j FROM claim_retractions x WHERE claim_id IN
        (SELECT id FROM claims WHERE entity_id IN ${ofKind}) ORDER BY claim_id`,
    ),
  };
}

test("trees written before intervals are matched, not written again, when the pack turns matching on", async () => {
  const feats: Feature[] = [
    { id: "L1", geometry: point(0, -100), props: { sp: "Acer", h: 9 } },
    { id: "L2", geometry: point(10, -100), props: { sp: "Quercus", h: 12 } },
    { id: "L3", geometry: point(20, -100), props: { sp: "Ulmus", h: 15 } },
  ];
  const pack = (version: string, conflate?: Record<string, unknown>): PackDef => ({
    ...stand("ltree", "ltrees"),
    version,
    conflate,
    features: feats,
  });
  await sync(pack("1.0.0"));
  // The town as it stood before intervals: no row says when it was asserted.
  // The rows then carry no interval, no source namespace, no record id and no hashes: only the source
  // and layer rows say where they came from. The tables refuse updates, so the guards step aside in one transaction.
  await db.sql.begin(async (tx) => {
    for (const t of ["claims", "geometry_claims"])
      await tx.unsafe(`ALTER TABLE ${t} DISABLE TRIGGER ${t}_append_only`);
    await tx`UPDATE geometry_claims SET asserted_seq = NULL, source_namespace = NULL, external_id = NULL,
      canonical_geom_hash = NULL WHERE entity_id IN (SELECT id FROM entities WHERE kind = 'ltree')`;
    await tx`UPDATE claims SET asserted_seq = NULL, source_namespace = NULL, external_id = NULL,
      value_hash = NULL WHERE entity_id IN (SELECT id FROM entities WHERE kind = 'ltree')`;
    for (const t of ["claims", "geometry_claims"])
      await tx.unsafe(`ALTER TABLE ${t} ENABLE TRIGGER ${t}_append_only`);
  });
  const before = await db.sql`SELECT id FROM entities WHERE kind = 'ltree' ORDER BY id`;
  expect(before.length).toBe(3);

  const r = await sync(pack("1.0.1", stand("ltree", "ltrees").conflate));
  const counts = countsOf(r, "zz-ltree-ltrees");
  expect(counts.ltrees_net_new).toBe(0);
  const after = await db.sql`SELECT id FROM entities WHERE kind = 'ltree' ORDER BY id`;
  expect(after.map((e) => e.id)).toEqual(before.map((e) => e.id));
  const aliases = await db.sql`SELECT entity_id FROM entity_aliases WHERE detached_at IS NULL
    AND entity_id IN (SELECT id FROM entities WHERE kind = 'ltree') ORDER BY entity_id`;
  expect(aliases.map((a) => a.entity_id)).toEqual(before.map((e) => e.id));
  // Each matched tree wrote its outline again under the new version, so it still stands once that one is active.
  const [written] = await db.sql`SELECT count(DISTINCT g.entity_id)::int AS n FROM geometry_claims g
    JOIN entities e ON e.id = g.entity_id AND e.kind = 'ltree' WHERE g.asserted_seq IS NOT NULL`;
  expect(written!.n).toBe(3);
  await resolveTown(db.sql, TOWN);
  const [drawn] = await db.sql`SELECT count(*)::int AS n FROM resolved_geometry rg
    JOIN entities e ON e.id = rg.entity_id AND e.kind = 'ltree'`;
  expect(drawn!.n).toBe(3);
});

test("two sources and two records of one source on one spot publish no two trees within 1 m, and a new version changes no row", async () => {
  const a = (version: string): PackDef => ({
    ...stand("dtree", "dsrc"),
    name: "zz-dtree-a-src",
    version,
    precedence: 80,
    features: [
      { id: "A1", geometry: point(0, 70), props: { sp: "Acer", h: 9 } },
      // The same spot, from the same list, with nothing known about it.
      { id: "A2", geometry: point(0, 70) },
      { id: "A3", geometry: point(20, 70), props: { sp: "Ulmus", h: 15 } },
    ],
  });
  const b = (version: string): PackDef => ({
    ...stand("dtree", "dscan"),
    name: "zz-dtree-b-scan",
    version,
    precedence: 40,
    defines: [],
    attrs: [],
    features: [
      // Within 1 m of the spot above: the same tree, found by a second list.
      { id: "B1", geometry: point(0.3, 70.2) },
      { id: "B2", geometry: point(40, 70) },
    ],
  });
  const r = await sync(a("1.0.0"), b("1.0.0"));
  const trees = await db.sql`SELECT stable_key AS k, suppressed_by IS NOT NULL AS hidden FROM entities
    WHERE kind = 'dtree' ORDER BY stable_key`;
  // One entity per record of the town's own list, one for the second list's far tree; its near one is the same tree.
  expect(trees.map((t) => [t.k, t.hidden])).toEqual([
    ["A1", false],
    ["A2", true],
    ["A3", false],
    ["B2", false],
  ]);
  expect(countsOf(r, "zz-dtree-b-scan").dscan_suppressed_overlap).toBe(1);
  const pairs = (where: string) =>
    db.sql
      .unsafe(
        `SELECT count(*)::int AS n FROM entities a JOIN entities b ON a.id < b.id AND b.kind = 'dtree'
        JOIN geometry_claims ga ON ga.entity_id = a.id JOIN geometry_claims gb ON gb.entity_id = b.id
        WHERE a.kind = 'dtree' AND ST_DWithin(ga.geom::geography, gb.geom::geography, 1)
        AND NOT EXISTS (SELECT 1 FROM geometry_claim_retractions r WHERE r.geometry_claim_id IN (ga.id, gb.id)) ${where}`,
      )
      .then((x) => x[0]!.n as number);
  expect(await pairs("")).toBe(1);
  expect(await pairs("AND a.suppressed_by IS NULL AND b.suppressed_by IS NULL")).toBe(0);

  // What the town publishes: the hidden record is left out, and no two drawn trees stand within 1 m.
  await resolveTown(db.sql, TOWN);
  const out = mkdtempSync(join(tmpdir(), "opentown-conflate-out-"));
  made.push(out);
  await publishTown(db.sql, TOWN, localStore(out));
  const read = (f: string) => JSON.parse(readFileSync(join(out, f), "utf8"));
  const manifest = ReleaseManifest.parse(read(`data/${read("data/testville/live.json").manifest.url}`));
  const drawn = manifest.chunks.flatMap((c) =>
    ["dsrc", "dscan"].flatMap((key) =>
      c.layers[key] ? (read(`data/${c.layers[key].url}`) as Chunk).features : [],
    ),
  );
  const ids = new Map(
    (await db.sql`SELECT id::text AS id, stable_key AS k FROM entities WHERE kind = 'dtree'`).map((e) => [
      e.id,
      e.k,
    ]),
  );
  expect(drawn.map((f) => ids.get(f.properties._id as string)).sort()).toEqual(["A1", "A3", "B2"]);
  const ll2m = (c: number[]) => [
    (c[0]! - LON0) * M_LAT * Math.cos((LAT0 * Math.PI) / 180),
    (c[1]! - LAT0) * M_LAT,
  ];
  const at = drawn.map((f) => ll2m((f.geometry as { coordinates: number[] }).coordinates));
  for (let i = 0; i < at.length; i++)
    for (let j = i + 1; j < at.length; j++)
      expect(Math.hypot(at[i]![0]! - at[j]![0]!, at[i]![1]! - at[j]![1]!)).toBeGreaterThan(1);

  const rows = await tableRows("dtree");
  const again = await sync(a("1.0.1"), b("1.0.1"));
  expect(again.held).toEqual([]);
  expect(await tableRows("dtree")).toEqual(rows);
});

test("a pack that would double the trees the town has from its source writes nothing and is named", async () => {
  const pack = (version: string, n: number): PackDef => ({
    ...stand("htree", "htrees"),
    version,
    features: Array.from({ length: n }, (_, i) => ({
      id: `H${i + 1}`,
      geometry: point(10 * i, -150),
      props: { sp: "Acer", h: 9 },
    })),
  });
  await sync(pack("1.0.0", 3));
  const rows = await tableRows("htree");
  expect(rows.entities.length).toBe(3);
  // The next version keeps the three and adds four the town does not have.
  const r = await sync(pack("1.0.1", 7));
  expect(r.ingested.find((i) => i.pack === "zz-htree-htrees")).toBeUndefined();
  expect(r.held.map((h) => [h.pack, h.layer, h.minted, h.matched])).toEqual([
    ["zz-htree-htrees", "htrees", 4, 3],
  ]);
  expect(await tableRows("htree")).toEqual(rows);
  // The town stays on the version it had: the held one is not the pack's active version.
  const [on] = await db.sql`SELECT v.version, v.status FROM town_packs tp JOIN packs p ON p.id = tp.pack_id
    JOIN pack_versions v ON v.id = tp.active_version_id WHERE p.name = 'zz-htree-htrees'`;
  expect(on).toMatchObject({ version: "1.0.0", status: "active" });
});

// ---- a list that says what exists ----
const register = (version: string, ids: string[], asOf: string | undefined): PackDef => ({
  name: "zz-register-gis",
  version,
  precedence: 10,
  source: "register",
  layer: "register",
  entity_kind: "gis_plot",
  geometry: "point",
  method: "recorded",
  attrs: [{ key: "plot.label", from: "label", type: "string" }],
  geometry_as_of: asOf,
  existence_authority: true,
  features: ids.map((id, i) => ({ id, geometry: point(20 * i, -200), props: { label: `plot ${id}` } })),
});
// Another source of the same plots, stronger, listing them by the same ids on its own day.
const visits = (version: string, ids: string[], asOf: string, label = "walked"): PackDef => ({
  name: "zz-visits-gis",
  version,
  precedence: 90,
  source: "visits",
  layer: "visits",
  entity_kind: "gis_plot",
  geometry: "point",
  method: "measured",
  attrs: [{ key: "plot.note", from: "label", type: "string" }],
  geometry_as_of: asOf,
  features: ids.map((id, i) => ({ id, geometry: point(20 * i, -200), props: { label } })),
});
const PLOTS = Array.from({ length: 8 }, (_, i) => `P-${i + 1}`);
const presentOf = async (key: string) => {
  const rows = await db.sql`SELECT r.value FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE e.kind = 'gis_plot' AND e.stable_key = ${key} AND r.key = 'thing.present'`;
  return rows.map((r) => r.value);
};

test("a record that leaves a layer that says what exists is stored gone: an older source cannot bring it back, a newer one does", async () => {
  await sync(register("1.0.0", PLOTS, "2024-01-01"), visits("1.0.0", PLOTS, "2023-06-01"));
  await resolveTown(db.sql, TOWN);
  expect(await presentOf("P-8")).toEqual([]);
  // The register drops P-8 on a later day.
  const r = await sync(register("1.0.1", PLOTS.slice(0, 7), "2025-01-01"));
  expect(countsOf(r, "zz-register-gis")).toMatchObject({ register_gone: 1 });
  const [fact] =
    await db.sql`SELECT c.value, c.as_of::text AS as_of, c.source_namespace AS ns, c.external_id, c.note
    FROM claims c JOIN entities e ON e.id = c.entity_id
    WHERE e.kind = 'gis_plot' AND e.stable_key = 'P-8' AND c.key = 'thing.present' AND ${db.sql.unsafe(open("c"))}`;
  expect(fact).toMatchObject({
    value: false,
    as_of: "2025-01-01",
    ns: "register",
    external_id: "register/P-8",
    note: "gone: left the list of its source",
  });
  await resolveTown(db.sql, TOWN);
  expect(await presentOf("P-8")).toEqual([false]);
  expect(await presentOf("P-7")).toEqual([]);
  // Nothing about it was deleted: the entity and its older outline and facts are all still stored.
  const [kept] = await db.sql`SELECT
    (SELECT count(*)::int FROM entities WHERE kind = 'gis_plot' AND stable_key = 'P-8') AS entity,
    (SELECT count(*)::int FROM geometry_claims g JOIN entities e ON e.id = g.entity_id
      WHERE e.stable_key = 'P-8' AND e.kind = 'gis_plot') AS outlines`;
  expect(kept).toEqual({ entity: 1, outlines: 2 });

  // An older source (June 2023, stronger than the register) still lists it with a changed word: it stays gone.
  await sync(visits("1.0.1", PLOTS, "2023-06-01", "walked again"));
  await resolveTown(db.sql, TOWN);
  expect(await presentOf("P-8")).toEqual([false]);

  // The same load again changes nothing, and writes no second gone fact.
  const [before] =
    await db.sql`SELECT count(*)::int AS n FROM claims WHERE note = 'gone: left the list of its source'`;
  await sync(register("1.0.1", PLOTS.slice(0, 7), "2025-01-01"));
  const [after] =
    await db.sql`SELECT count(*)::int AS n FROM claims WHERE note = 'gone: left the list of its source'`;
  expect(after!.n).toBe(before!.n);

  // A source newer than the gone fact lists it again: it is back.
  await sync(visits("1.0.2", PLOTS, "2025-06-01", "walked in June"));
  await resolveTown(db.sql, TOWN);
  expect(await presentOf("P-8")).toEqual([]);

  // The register lists it again, then drops it again on a later day: the first gone fact is closed, the second opens.
  await sync(register("1.0.2", PLOTS, "2025-07-01"));
  await sync(register("1.0.3", PLOTS.slice(0, 7), "2026-01-01"));
  await resolveTown(db.sql, TOWN);
  expect(await presentOf("P-8")).toEqual([false]);
  const dates =
    await db.sql`SELECT c.as_of::text AS as_of, EXISTS (SELECT 1 FROM claim_retractions r WHERE r.claim_id = c.id) AS closed
    FROM claims c JOIN entities e ON e.id = c.entity_id
    WHERE e.kind = 'gis_plot' AND e.stable_key = 'P-8' AND c.key = 'thing.present' AND c.note = 'gone: left the list of its source'
    ORDER BY 1`;
  expect(dates.map((d) => [d.as_of, d.closed])).toEqual([
    ["2025-01-01", true],
    ["2026-01-01", false],
  ]);
});

test("a layer with no true date flags what it dropped and writes no gone fact", async () => {
  const undated = (version: string, ids: string[]): PackDef => ({
    ...register(version, ids, undefined),
    name: "zz-undated-gis",
    source: "undated",
    layer: "undated",
    entity_kind: "gis_lot",
    attrs: [{ key: "lot.label", from: "label", type: "string" }],
  });
  await sync(undated("1.0.0", PLOTS));
  const r = await sync(undated("1.0.1", PLOTS.slice(0, 7)));
  expect(countsOf(r, "zz-undated-gis")).toMatchObject({ undated_dropped_undated: 1 });
  const [gone] = await db.sql`SELECT count(*)::int AS n FROM claims c JOIN entities e ON e.id = c.entity_id
    WHERE e.kind = 'gis_lot' AND c.note = 'gone: left the list of its source'`;
  expect(gone!.n).toBe(0);
});

test("a load refused as short writes no gone fact", async () => {
  const many = Array.from({ length: 20 }, (_, i) => `R-${i + 1}`);
  const short = (version: string, ids: string[]): PackDef => ({
    ...register(version, ids, version === "1.0.0" ? "2024-01-01" : "2025-01-01"),
    name: "zz-short-gis",
    source: "shortreg",
    layer: "shortreg",
    entity_kind: "gis_parcel",
    attrs: [{ key: "parcel.label", from: "label", type: "string" }],
  });
  await sync(short("1.0.0", many));
  const r = await sync(short("1.0.1", many.slice(0, 12)));
  expect(r.ingested.find((i) => i.pack === "zz-short-gis")).toBeUndefined();
  expect(r.held.map((h) => [h.pack, h.layer])).toContainEqual(["zz-short-gis", "shortreg"]);
  const [gone] = await db.sql`SELECT count(*)::int AS n FROM claims c JOIN entities e ON e.id = c.entity_id
    WHERE e.kind = 'gis_parcel' AND c.note = 'gone: left the list of its source'`;
  expect(gone!.n).toBe(0);
});

test("two outlines of one building: the weaker is stored as suppressed by the one drawn", async () => {
  const lot = (name: string, source: string, precedence: number, x: number): PackDef => ({
    name,
    precedence,
    source,
    layer: source,
    entity_kind: "gis_overlap",
    geometry: "polygon",
    method: "recorded",
    attrs: [{ key: `${source}.units`, from: "units", type: "number" }],
    conflate: { kind: "building", id_stability: "stable" },
    geometry_as_of: "2024-01-01",
    features: [{ id: `${source}-1`, geometry: box(x, -180, 10, 10), props: { units: 1 } }],
  });
  await sync(lot("zz-ovl-a-gis", "ovla", 60, 0));
  await sync(lot("zz-ovl-a-gis", "ovla", 60, 0), lot("zz-ovl-b-gis", "ovlb", 20, 5));
  const rows = await db.sql`SELECT e.stable_key AS k, s.stable_key AS by FROM entities e
    LEFT JOIN entities s ON s.id = e.suppressed_by WHERE e.kind = 'gis_overlap' ORDER BY 1`;
  expect(rows.map((r) => [r.k, r.by])).toEqual([
    ["ovla-1", null],
    ["ovlb-1", "ovla-1"],
  ]);
});

test("a building hidden by another is shown again once the one that hid it is dropped from its authority list", async () => {
  const lot = (
    version: string,
    name: string,
    source: string,
    precedence: number,
    x: number,
    asOf: string,
    ids: string[],
  ): PackDef => ({
    name,
    version,
    precedence,
    source,
    layer: source,
    entity_kind: "gis_drop",
    geometry: "polygon",
    method: "recorded",
    attrs: [{ key: `${source}.units`, from: "units", type: "number" }],
    conflate: { kind: "building", id_stability: "stable" },
    existence_authority: precedence > 50 ? true : undefined,
    geometry_as_of: asOf,
    features: ids.map((id) => ({
      id,
      geometry: box(x + 40 * (Number(id.split("-")[1]) - 1), -160, 10, 10),
      props: { units: 1 },
    })),
  });
  const ids = ["a-1", "a-2", "a-3", "a-4", "a-5", "a-6", "a-7", "a-8"];
  await sync(
    lot("1.0.0", "zz-drop-a-gis", "dropa", 60, 0, "2024-01-01", ids),
    lot("1.0.0", "zz-drop-b-gis", "dropb", 20, 5, "2024-01-01", ["b-1"]),
  );
  const by = () =>
    db.sql`SELECT s.stable_key AS by FROM entities e LEFT JOIN entities s ON s.id = e.suppressed_by
      WHERE e.kind = 'gis_drop' AND e.stable_key = 'b-1'`.then((r) => r[0]?.by ?? null);
  expect(await by()).toBe("a-1");
  await sync(lot("1.0.1", "zz-drop-a-gis", "dropa", 60, 0, "2025-01-01", ids.slice(1)));
  expect(await by()).toBeNull();
});

test("a dropped thing brought back by a newer source stays drawn on that source's next load, and a later dated load of the authority writes no new gone fact", async () => {
  const lot = (
    version: string,
    name: string,
    source: string,
    precedence: number,
    asOf: string,
    ids: string[],
    authority: boolean,
  ): PackDef => ({
    name,
    version,
    precedence,
    source,
    layer: source,
    entity_kind: "gis_back",
    geometry: "polygon",
    method: "recorded",
    attrs: [{ key: `${source}.units`, from: "units", type: "number" }],
    conflate: { kind: "building", id_stability: "stable" },
    existence_authority: authority ? true : undefined,
    geometry_as_of: asOf,
    features: ids.map((id) => ({
      id,
      geometry: box(40 * (Number(id.split("-")[1]) - 1), -140, 10, 10),
      props: { units: 1 },
    })),
  });
  const all = ["c-1", "c-2", "c-3", "c-4", "c-5", "c-6", "c-7", "c-8"];
  const rest = all.slice(0, 7);
  const census = (v: string, d: string, ids: string[]) => lot(v, "zz-back-a-gis", "backa", 60, d, ids, true);
  const later = (v: string) => lot(v, "zz-back-b-gis", "backb", 20, "2025-06-01", ["c-8"], false);
  const open = async (table: "claims" | "geometry_claims", rt: string, fk: string) => {
    const [r] = await db.sql`SELECT count(*)::int AS n FROM ${db.sql(table)} x
      JOIN entities e ON e.id = x.entity_id
      WHERE e.kind = 'gis_back' AND e.stable_key = 'c-8' AND x.source_namespace LIKE '%backb%'
        AND NOT EXISTS (SELECT 1 FROM ${db.sql(rt)} r WHERE r.${db.sql(fk)} = x.id)`;
    return r!.n as number;
  };
  await sync(census("1.0.0", "2024-01-01", all));
  await sync(census("1.0.1", "2025-01-01", rest));
  await sync(census("1.0.1", "2025-01-01", rest), later("1.0.0"));
  expect(await open("geometry_claims", "geometry_claim_retractions", "geometry_claim_id")).toBe(1);
  await sync(census("1.0.1", "2025-01-01", rest), later("1.0.1"));
  expect(await open("geometry_claims", "geometry_claim_retractions", "geometry_claim_id")).toBe(1);
  const gone = () =>
    db.sql`SELECT count(*)::int AS n FROM claims x JOIN entities e ON e.id = x.entity_id
      WHERE e.kind = 'gis_back' AND x.note = ${GONE_NOTE}`.then((r) => r[0]!.n as number);
  const before = await gone();
  const again = await sync(census("1.0.2", "2025-09-01", rest), later("1.0.1"));
  expect(await gone()).toBe(before);
  expect(countsOf(again, "zz-back-a-gis")["backa_gone"] ?? 0).toBe(0);
});
