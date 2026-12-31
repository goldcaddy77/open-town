// What a pack says about single things, through resolve and publish in the invented town: gone, moved, turned,
// resized, put in, and the town back as it was when a newer version of the pack leaves the claim out or says the
// opposite. Also the list of things and the ids it prints. Needs a database (the pull request's check has one).

import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, type ChunkFeature, projector, ReleaseManifest } from "@opentown/contracts";
import { CARD, TERMS_URL } from "../../tests/support/card";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { publishTown } from "../src/publish";
import { backdropInput } from "../src/publish/backdrop";
import { listThings, thingRowsQuery } from "../src/publish/corrections";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const BASE_PACKS = ["packs/core", "packs/street-keys", "packs/house-keys", "tests/fixtures/packs"].map((p) =>
  join(ROOT, p),
);
const TOWN = "zz-qq-testville";
const ROAD_LAT = -41.2905;
const M_LAT = 111060;
const M_LON = 83763;
const LON0 = 174.779;
const lat = (northM: number) => ROAD_LAT + northM / M_LAT;
const lon = (eastM: number) => LON0 + eastM / M_LON;
const collection = (features: object[]) => JSON.stringify({ type: "FeatureCollection", features });
const feature = (properties: object, geometry: object) => ({ type: "Feature", properties, geometry });
const point = (eastM: number, northM: number) => ({ type: "Point", coordinates: [lon(eastM), lat(northM)] });

let db: TestDb;
let dir: string;
let voice: string;
let version = 0;

const source = (key: string) => ({
  key,
  connector: "geojson-file",
  path: `data/${key}.geojson`,
  title: key,
  publisher: "Testville Parks",
  license: "testville-open",
  attribution: "Testville Parks",
  ...CARD,
});
const layer = (key: string, kind: string, geometry: string, render: object) => ({
  key,
  title: key,
  entity_kind: kind,
  geometry,
  from: key,
  id: "id",
  fields: {},
  method: "recorded",
  render,
  inspect: { title: key, rows: [] },
});

/** The layers of trees, poles and fences, standing clear of the road except the tree the pavement would move. */
function writeThings(root: string): string {
  const pack = join(root, "zz-things");
  cpSync(join(ROOT, "tests/fixtures/extra-packs/zz-benches"), pack, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(pack, "pack.json"), "utf8"));
  // Three poles 15 m apart, well inside the wire reach of each other, and a fourth beyond the published area,
  // which the wire from the third one ends at.
  writeFileSync(
    join(pack, "data/poles.geojson"),
    collection([
      ...["P1", "P2", "P3"].map((id, i) => feature({ id }, point(i * 15, 14))),
      // Beyond the published area, within wire reach of the third pole, and nearer to it than to any building.
      feature({ id: "P4" }, point(32, 58)),
    ]),
  );
  writeFileSync(
    join(pack, "data/trees.geojson"),
    collection([
      feature({ id: "T1" }, point(0, -14)),
      feature({ id: "T2" }, point(10, -14)),
      feature({ id: "T3" }, point(20, -14)),
      // On the sidewalk: with no word from a pack the pavement would move it off, to the lawn beside it.
      feature({ id: "T4" }, point(30, 5)),
    ]),
  );
  writeFileSync(
    join(pack, "data/fences.geojson"),
    collection([
      // The ends differ by 0.05 m north to south on purpose: GEOS 3.9.0 (the check's image) cuts an exactly
      // level line to nothing, where newer versions return it whole.
      feature(
        { id: "F1" },
        { type: "LineString", coordinates: [point(0, 18.05).coordinates, point(12, 18).coordinates] },
      ),
    ]),
  );
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      ...manifest,
      name: "zz-things",
      title: "Trees, poles and a fence (invented)",
      sources: [source("trees"), source("poles"), source("fences")],
      attributes: [],
      layers: [
        layer("trees", "tree", "point", { recipe: "tree" }),
        layer("poles", "pole", "point", { recipe: "pole", model: "kit:pole", default_height_m: 9 }),
        layer("fences", "fence", "line", { recipe: "barrier", default_kind: "picket" }),
      ],
    }),
  );
  return pack;
}

/** A pack whose licence forbids redistribution, and the words it says about two poles. */
function writeClosed(root: string): string {
  const pack = join(root, "zz-closed");
  mkdirSync(pack, { recursive: true });
  writeFileSync(
    join(pack, "pack.json"),
    JSON.stringify({
      name: "zz-closed",
      version: "1.0.0",
      kind: "core",
      title: "A source that may not be redistributed (invented)",
      applies_to: { towns: [TOWN] },
      licenses: [
        { id: "zz-closed-licence", name: "Closed (invented)", url: TERMS_URL, redistribution: "forbidden" },
      ],
      sources: [
        {
          key: "zz-closed-src",
          connector: "observation",
          title: "A closed source (invented)",
          publisher: "Testville Parks",
          license: "zz-closed-licence",
          attribution: "Testville Parks",
          ...CARD,
        },
      ],
      claims: [
        { entity: { kind: "pole", stable_key: "P2" }, key: "thing.offset_m", value: [10, 0] },
        { entity: { kind: "pole", stable_key: "P3" }, key: "thing.present", value: false },
        { entity: { kind: "tree", stable_key: "T3" }, key: "thing.offset_m", value: [3, 0] },
      ].map((c) => ({ ...c, method: "recorded", confidence: "high", source: "zz-closed-src" })),
    }),
  );
  return pack;
}

type Claim = { on: [string, string]; key: string; value: unknown };

/** The pack that speaks, at its next version: only the claims given, so an older word is left out. */
function speak(claims: Claim[], entities: string[] = []): string {
  version++;
  writeFileSync(
    join(voice, "pack.json"),
    JSON.stringify({
      name: "zz-voice",
      version: `1.0.${version}`,
      kind: "core",
      title: "What is said about single things (invented)",
      applies_to: { towns: [TOWN] },
      entities: entities.map((k) => ({ kind: "thing", stable_key: k, title: k })),
      claims: claims.map((c) => ({
        entity: { kind: c.on[0], stable_key: c.on[1] },
        key: c.key,
        value: c.value,
        method: "recorded",
        confidence: "high",
      })),
    }),
  );
  return voice;
}

async function publish(tag: string) {
  await resolveTown(db.sql, TOWN);
  const out = join(dir, `out-${tag}`);
  const logs: string[] = [];
  const { manifestUrl } = await publishTown(db.sql, TOWN, localStore(out), (m) => logs.push(m));
  const read = (url: string) => JSON.parse(readFileSync(join(out, "data", url), "utf8"));
  const manifest = ReleaseManifest.parse(read(manifestUrl));
  const all = (key: string): ChunkFeature[] =>
    manifest.chunks.flatMap((c) => (c.layers[key] ? (read(c.layers[key]!.url) as Chunk).features : []));
  /** Every chunk and layer that holds the id. */
  const holding = (id: string) =>
    manifest.chunks.flatMap((c) =>
      Object.entries(c.layers)
        .filter(([, ref]) => (read(ref.url) as Chunk).features.some((f) => f.properties._id === id))
        .map(([key]) => `${c.id}/${key}`),
    );
  return { manifest, all, files: JSON.stringify(manifest.chunks), logs, holding };
}
type Released = Awaited<ReturnType<typeof publish>>;

/**
 * The feature of the layer with the id, or a failure that says why it is not there: what the release said about each
 * area, the thing's row as the release reads it, its layer, and every chunk and layer that holds its id.
 */
async function drawnIn(shown: Released, layerKey: string, id: string, what: string): Promise<ChunkFeature> {
  const found = shown.all(layerKey).find((f) => f.properties._id === id);
  if (found) return found;
  const rows = await db.sql`
    SELECT e.stable_key, e.kind, GeometryType(rg.geom) AS geometry_type, rg.flags, rg.source_key,
      e.suppressed_by::text AS suppressed_by, ca.slug AS area, ST_Intersects(rg.geom, ca.area) AS inside
    FROM entities e JOIN resolved_geometry rg ON rg.entity_id = e.id
    CROSS JOIN coverage_areas ca WHERE e.id = ${id} AND ca.town_id = ${TOWN} AND ca.published`;
  const layers = await db.sql`SELECT key, geometry_type, render FROM layers WHERE key = ${layerKey}`;
  throw new Error(
    [
      `${what}: ${id} is not drawn in ${layerKey}`,
      `release said: ${shown.logs.filter((l) => l.startsWith("area ")).join(" | ")}`,
      `its row: ${JSON.stringify(rows)}`,
      `layer rows: ${JSON.stringify(layers)}`,
      `held by: ${JSON.stringify(shown.holding(id))}`,
      `${layerKey} in the release: ${shown
        .all(layerKey)
        .map((f) => f.properties._id)
        .join(", ")}`,
    ].join("\n"),
  );
}

/** What the far background of the first published area is made from. */
async function background() {
  const [town] = await db.sql<{ lon: number; lat: number }[]>`
    SELECT origin_lon AS lon, origin_lat AS lat FROM towns WHERE id = ${TOWN}`;
  const [area] = await db.sql<{ id: string }[]>`
    SELECT id::text AS id FROM coverage_areas WHERE town_id = ${TOWN} AND published ORDER BY is_default DESC, slug LIMIT 1`;
  const layers = await db.sql<{ key: string; entity_kind: string; render: { recipe?: string } | null }[]>`
    SELECT key, entity_kind, render FROM layers
    WHERE pack_version_id IN (SELECT active_version_id FROM town_packs WHERE town_id = ${TOWN} AND enabled)`;
  const forbidden = new Set(
    (
      await db.sql<{ key: string }[]>`
        SELECT s.key FROM sources s JOIN licenses l ON l.id = s.license_id WHERE l.redistribution = 'forbidden'`
    ).map((r) => r.key),
  );
  return backdropInput(
    db.sql,
    TOWN,
    area!.id,
    projector({ lon: town!.lon, lat: town!.lat, h_m: 0 }),
    layers,
    forbidden,
    new Set(),
  );
}

const idOf = async (kind: string, key: string) =>
  (
    await db.sql<
      { id: string }[]
    >`SELECT id::text FROM entities WHERE town_id = ${TOWN} AND kind = ${kind} AND stable_key = ${key}`
  )[0]!.id;
const spot = (f: ChunkFeature) => (f.geometry as { coordinates: number[] }).coordinates;
const metres = (a: number[], b: number[]) => Math.hypot((a[0]! - b[0]!) * M_LON, (a[1]! - b[1]!) * M_LAT);
const spansOf = (fs: ChunkFeature[]) =>
  fs.flatMap((f) => Object.keys((f.properties["wire.spans"] as object | undefined) ?? {}));

const results: Record<string, Awaited<ReturnType<typeof publish>>> = {};
/** The ids the list says are not there before anyone speaks: a thing the pavement left out is one of them. */
let plainGone: string[] = [];
/** The list before anyone speaks. */
let plainList: Awaited<ReturnType<typeof listThings>> = [];

beforeAll(async () => {
  db = await freshDatabase("things");
  dir = mkdtempSync(join(tmpdir(), "opentown-things-"));
  voice = join(dir, "zz-voice");
  cpSync(join(ROOT, "tests/fixtures/extra-packs/zz-houses"), voice, { recursive: true });
  await syncPacks(db.sql, [...BASE_PACKS, writeThings(dir)]);
  results.plain = await publish("plain");
  plainList = await listThings(db.sql, TOWN);
  plainGone = plainList.filter((r) => !r.present).map((r) => r.id);
}, 180_000);
afterAll(async () => {
  await db?.drop();
  if (dir) rmSync(dir, { recursive: true, force: true });
}, 60_000);

test("a town with no such claims publishes the same files as before, with or without the pack that speaks", async () => {
  await syncPacks(db.sql, [...BASE_PACKS, join(dir, "zz-things"), speak([])]);
  const empty = await publish("empty");
  expect(empty.files).toBe(results.plain!.files);
  expect(empty.manifest.quality?.things).toBeUndefined();
  // Without the pack, every layer holds what it held: the poles carry wires to each other.
  expect(spansOf(results.plain!.all("poles")).some((k) => k.startsWith("pole:"))).toBe(true);
}, 180_000);

test("a pack can take a thing out, move it, turn it, resize it and put things in, and says what it could not draw", async () => {
  const [t1, t2, t3, t4, p1, p2, f1] = await Promise.all([
    idOf("tree", "T1"),
    idOf("tree", "T2"),
    idOf("tree", "T3"),
    idOf("tree", "T4"),
    idOf("pole", "P1"),
    idOf("pole", "P2"),
    idOf("fence", "F1"),
  ]);
  const p2Key = (await db.sql<{ stable_key: string }[]>`SELECT stable_key FROM entities WHERE id = ${p2}`)[0]!
    .stable_key;
  // Before: a wire ends at the middle pole, and the recorded fence is drawn, whatever any pack says.
  expect(spansOf(results.plain!.all("poles")).some((k) => k.startsWith(`pole:${p2Key}:`))).toBe(true);
  await drawnIn(results.plain!, "fences", f1, "plain release");

  const added = (key: string, value: unknown): Claim => ({ on: ["thing", key], key: "thing.added", value });
  const claims: Claim[] = [
    { on: ["tree", "T1"], key: "thing.present", value: false },
    { on: ["tree", "T2"], key: "thing.offset_m", value: [4, 0] },
    { on: ["tree", "T2"], key: "thing.height_m", value: 12 },
    { on: ["tree", "T2"], key: "thing.species", value: "elm" },
    { on: ["tree", "T2"], key: "thing.width_m", value: 6 },
    // Said twice by one pack: the last word wins, never a tie.
    { on: ["tree", "T3"], key: "thing.height_m", value: 5 },
    { on: ["tree", "T3"], key: "thing.height_m", value: 9 },
    { on: ["tree", "T3"], key: "thing.color", value: "red" },
    // Put 1 m north of the road's middle (recorded 5 m north, on the sidewalk), where the pavement would move it off.
    { on: ["tree", "T4"], key: "thing.offset_m", value: [0, -4] },
    { on: ["pole", "P2"], key: "thing.present", value: false },
    { on: ["pole", "P1"], key: "thing.bearing_deg", value: 90 },
    { on: ["pole", "P1"], key: "thing.material", value: "steel" },
    { on: ["fence", "F1"], key: "thing.kind", value: "stone_wall" },
    { on: ["fence", "F1"], key: "thing.color", value: "#112233" },
    added("new-tree", { kind: "tree", at: [lon(5), lat(-20)] }),
    added("new-bush", { kind: "bush", at: [lon(6), lat(-20)] }),
    added("new-hydrant", { kind: "hydrant", at: [lon(7), lat(-20)] }),
    added("new-mailbox", { kind: "mailbox", at: [lon(8), lat(-20)] }),
    added("new-sign", { kind: "sign", at: [lon(9), lat(-20)] }),
    added("new-fence", {
      kind: "fence",
      line: [
        [lon(0), lat(22)],
        [lon(8), lat(22)],
      ],
    }),
  ];
  await syncPacks(db.sql, [
    ...BASE_PACKS,
    join(dir, "zz-things"),
    speak(claims, ["new-tree", "new-bush", "new-hydrant", "new-mailbox", "new-sign", "new-fence"]),
  ]);
  const shown = (results.spoken = await publish("spoken"));
  const trees = shown.all("trees");
  const byId = (fs: ChunkFeature[], id: string) => fs.find((f) => f.properties._id === id);

  // Gone: not drawn, and nothing hangs from the pole.
  expect(byId(trees, t1)).toBeUndefined();
  const poles = shown.all("poles");
  expect(byId(poles, p2)).toBeUndefined();
  expect(byId(poles, p1)).toBeDefined();
  expect(spansOf(poles).some((k) => k.includes(`:${p2Key}:`))).toBe(false);
  // Moved by metres east and north, and sized.
  const moved = byId(trees, t2)!;
  const recorded = byId(results.plain!.all("trees"), t2)!;
  expect(metres(spot(moved), spot(recorded))).toBeCloseTo(4, 1);
  expect(spot(moved)[1]).toBeCloseTo(spot(recorded)[1]!, 6);
  expect(moved.properties["tree.height_m"]).toBe(12);
  expect(moved.properties["tree.species"]).toBe("elm");
  expect(moved.properties["tree.crown_spread_m"]).toBe(6);
  // Two claims of one pack on one key: the last wins, and nothing is in dispute.
  expect(byId(trees, t3)!.properties["tree.height_m"]).toBe(9);
  expect(byId(poles, p1)!.properties["pole.material"]).toBe("steel");
  expect(byId(poles, p1)!.properties["pole.heading_deg"]).toBe(90);
  const fence = await drawnIn(shown, "fences", f1, "release with claims");
  expect(fence.properties).toMatchObject({ "barrier.kind": "stone_wall", "barrier.finish": "#112233" });
  // A tree moved to 1 m from the road stays where it was put: not moved off the pavement, not left out.
  const near = byId(trees, t4)!;
  expect(near.properties._f?.moved_from).toBeUndefined();
  expect(Math.abs((spot(near)[1]! - ROAD_LAT) * M_LAT)).toBeCloseTo(1, 1);
  expect(shown.manifest.quality?.street?.left_out_keys ?? []).toEqual([]);
  // Put in: where the claim says, with the id of the entity that holds the claim.
  const newTree = byId(trees, await idOf("thing", "new-tree"))!;
  expect(metres(spot(newTree), [lon(5), lat(-20)])).toBeLessThan(0.05);
  const bush = byId(trees, await idOf("thing", "new-bush"))!;
  expect(bush.properties["tree.height_m"]).toBe(1.2);
  expect(byId(shown.all("fences"), await idOf("thing", "new-fence"))).toBeDefined();
  // A kind the town's packs have no layer for is drawn with the engine's own kit, in a layer made for it.
  for (const [key, layerKey, model] of [
    ["new-hydrant", "added-hydrant", "kit:hydrant"],
    ["new-mailbox", "added-mailbox", "kit:mailbox"],
    ["new-sign", "added-sign", "kit:street-sign"],
  ] as const) {
    const found = byId(shown.all(layerKey), await idOf("thing", key))!;
    expect(found).toBeDefined();
    expect(
      metres(spot(found), [lon(7 + ["new-hydrant", "new-mailbox", "new-sign"].indexOf(key)), lat(-20)]),
    ).toBeLessThan(0.05);
    expect(shown.manifest.layers.find((l) => l.key === layerKey)?.render).toMatchObject({ model });
  }
  // What a tree cannot draw is named, never dropped quietly.
  const problems = shown.manifest.quality?.things?.problems ?? [];
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain("thing.color");
  expect(byId(trees, t3)!.properties["tree.color"]).toBeUndefined();
}, 180_000);

test("the list prints the id a pick gives for a tree, a pole and a fence, and says what is gone", async () => {
  const listed = await listThings(db.sql, TOWN);
  const shown = results.spoken!;
  for (const [layerKey, kinds] of [
    ["trees", ["tree", "bush"]],
    ["poles", ["pole"]],
    ["fences", ["fence"]],
    ["added-hydrant", ["hydrant"]],
    ["added-mailbox", ["mailbox"]],
    ["added-sign", ["sign"]],
  ] as const) {
    // A pick names the feature by its `_id` (engine/src/view-report.ts), so the published ids are what a pick gives.
    const published = shown.all(layerKey).map((f) => String(f.properties._id));
    const rows = listed.filter((r) => r.present && kinds.includes(r.kind as never));
    expect(published.length).toBeGreaterThan(0);
    // The same set, not only a subset: the list holds nothing that is not drawn and leaves nothing out. Named by
    // layer and key, so a difference says which thing it is.
    const named = (ids: string[]) =>
      ids.map((id) => `${layerKey} ${listed.find((r) => r.id === id)?.stable_key ?? id}`).sort();
    expect(named(rows.map((r) => r.id))).toEqual(named(published));
  }
  const gone = listed.filter((r) => !r.present).map((r) => r.id);
  expect(gone).toContain(await idOf("tree", "T1"));
  expect(gone).toContain(await idOf("pole", "P2"));
  const t2 = listed.find(
    (r) =>
      r.id === results.spoken!.all("trees").find((f) => f.properties["tree.height_m"] === 12)!.properties._id,
  )!;
  expect(t2).toMatchObject({ kind: "tree", height_m: 12, spread_m: 6, species: "elm", present: true });
  const p1Row = listed.find(
    (r) => r.id === shown.all("poles").find((f) => f.properties["pole.material"] === "steel")!.properties._id,
  )!;
  expect(p1Row).toMatchObject({ kind: "pole", material: "steel", bearing_deg: 90 });
  // Only reads: the list twice is the same list.
  expect(await listThings(db.sql, TOWN)).toEqual(listed);
}, 180_000);

test("a newer version that leaves the claims out puts the town back, and one that says the opposite does too", async () => {
  // Newer version: only the opposite of one word; every other claim, and everything put in, is left out.
  await syncPacks(db.sql, [
    ...BASE_PACKS,
    join(dir, "zz-things"),
    speak([{ on: ["tree", "T1"], key: "thing.present", value: true }]),
  ]);
  const back = await publish("back");
  // The same files as before anyone spoke.
  expect(back.files).toBe(results.plain!.files);
  expect(back.manifest.quality?.things).toBeUndefined();
  // The layers made for the kinds put in go with them.
  expect(back.manifest.layers.map((l) => l.key)).toEqual(results.plain!.manifest.layers.map((l) => l.key));
  // The thing put in is gone: its claim is no longer said.
  const putIn = await idOf("thing", "new-tree");
  expect(back.all("trees").some((f) => f.properties._id === putIn)).toBe(false);
  expect(spansOf(back.all("poles")).some((k) => k.startsWith("pole:"))).toBe(true);
  const listed = await listThings(db.sql, TOWN);
  expect(listed.some((r) => r.id === putIn)).toBe(false);
  expect(listed.filter((r) => !r.present).map((r) => r.id)).toEqual(plainGone);
}, 180_000);

test("a word from a source that may not be redistributed moves no pole, takes none out and leaks no offset", async () => {
  await syncPacks(db.sql, [...BASE_PACKS, join(dir, "zz-things"), speak([]), writeClosed(dir)]);
  const shut = await publish("closed");
  const idsOfPoles: Record<string, string> = { P2: await idOf("pole", "P2"), P3: await idOf("pole", "P3") };
  // The claims are in the database and win their keys, so the release must ignore them itself.
  const said = await db.sql<{ key: string }[]>`
    SELECT r.key FROM resolved r JOIN entities e ON e.id = r.entity_id
    WHERE e.town_id = ${TOWN} AND r.source_key = 'zz-closed-src' ORDER BY e.stable_key, r.key`;
  expect(said.map((r) => r.key)).toEqual(["thing.offset_m", "thing.present", "thing.offset_m"]);
  // Both poles stay where they were, and the wire ends at each of them where it ended: no file differs from the plain release.
  expect(shut.files).toBe(results.plain!.files);
  const poles = shut.all("poles");
  for (const key of ["P2", "P3"]) expect(poles.some((f) => f.properties._id === idsOfPoles[key])).toBe(true);
  // The list says the same: the poles stand where they did, and nothing is gone.
  const listed = await listThings(db.sql, TOWN);
  expect(listed).toEqual(plainList);
  // The tree it moved is not moved in the far background either: a joined record is left out, hand-placed or not.
  const t3 = await idOf("tree", "T3");
  const t2 = await idOf("tree", "T2");
  await db.sql`UPDATE entities SET suppressed_by = ${t2} WHERE id = ${t3}`;
  try {
    expect((await background()).trees.map((t) => t.id)).not.toContain(t3);
  } finally {
    await db.sql`UPDATE entities SET suppressed_by = NULL WHERE id = ${t3}`;
  }
}, 180_000);

test("the far background leaves out a tree joined to another, unless a pack placed it by hand", async () => {
  const t2 = await idOf("tree", "T2");
  const t3 = await idOf("tree", "T3");
  await db.sql`UPDATE entities SET suppressed_by = ${t2} WHERE id = ${t3}`;
  try {
    // A record joined to a surviving one is not drawn there either, and a survivor taken out takes the record with it.
    await syncPacks(db.sql, [...BASE_PACKS, join(dir, "zz-things"), speak([])]);
    await resolveTown(db.sql, TOWN);
    const joined = await background();
    expect(joined.trees.map((t) => t.id)).toContain(t2);
    expect(joined.trees.map((t) => t.id)).not.toContain(t3);
    // Placed by hand, it is drawn where it was put.
    await syncPacks(db.sql, [
      ...BASE_PACKS,
      join(dir, "zz-things"),
      speak([{ on: ["tree", "T3"], key: "thing.offset_m", value: [1, 0] }]),
    ]);
    await resolveTown(db.sql, TOWN);
    expect((await background()).trees.map((t) => t.id)).toContain(t3);
  } finally {
    await db.sql`UPDATE entities SET suppressed_by = NULL WHERE id = ${t3}`;
    await syncPacks(db.sql, [...BASE_PACKS, join(dir, "zz-things"), speak([])]);
  }
}, 180_000);

test("a wire follows a pole a pack moved when the pole stands outside the published area", async () => {
  const p3 = await idOf("pole", "P3");
  const outside = await idOf("pole", "P4");
  // The fourth pole is not published, but the third one's wire ends at it.
  expect(results.plain!.all("poles").some((f) => f.properties._id === outside)).toBe(false);
  const endOf = (shown: Released) => {
    const spans = (shown.all("poles").find((f) => f.properties._id === p3)?.properties["wire.spans"] ??
      {}) as Record<string, { to: number[]; sag_m: number }>;
    const key = Object.keys(spans).find((k) => k.startsWith("pole:P4:"));
    return key ? spans[key]! : undefined;
  };
  const before = endOf(results.plain!);
  expect(before).toBeDefined();
  await syncPacks(db.sql, [
    ...BASE_PACKS,
    join(dir, "zz-things"),
    speak([{ on: ["pole", "P4"], key: "thing.offset_m", value: [0, 8] }]),
  ]);
  const moved = endOf(await publish("outside"));
  // The wire ends 8 m north of where it did, and its sag grows with its length.
  expect(metres(moved!.to, before!.to)).toBeCloseTo(8, 1);
  expect(moved!.to[1]!).toBeGreaterThan(before!.to[1]!);
  expect(moved!.sag_m).not.toBe(before!.sag_m);
  await syncPacks(db.sql, [...BASE_PACKS, join(dir, "zz-things"), speak([])]);
}, 180_000);

test("the list reads the geometry index when the published area is a small part of the town", async () => {
  // 40,000 trees far from every published area, as a whole town holds.
  await db.sql`
    INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id)
    SELECT ${TOWN}, 'tree', 'far-' || g, (SELECT created_by_pack_version_id FROM entities WHERE town_id = ${TOWN} AND kind = 'tree' LIMIT 1)
    FROM generate_series(1, 40000) g`;
  await db.sql`
    INSERT INTO resolved_geometry (entity_id, role, geometry_claim_id, geom, method, confidence, resolve_run_id)
    SELECT e.id, 'point', (SELECT geometry_claim_id FROM resolved_geometry LIMIT 1),
      ST_SetSRID(ST_MakePoint(${lon(0)} + 0.5 + random(), ${lat(0)} + 0.5 + random()), 4326),
      'recorded', 'high', (SELECT id FROM resolve_runs ORDER BY finished_at DESC LIMIT 1)
    FROM entities e WHERE e.town_id = ${TOWN} AND e.stable_key LIKE 'far-%'`;
  await db.sql`ANALYZE resolved_geometry`;
  await db.sql`ANALYZE entities`;
  await db.sql`ANALYZE coverage_areas`;
  const versions = await db.sql<
    { id: string }[]
  >`SELECT active_version_id::text AS id FROM town_packs WHERE town_id = ${TOWN}`;
  const plan = await db.sql<{ "QUERY PLAN": string }[]>`
    EXPLAIN ${thingRowsQuery(
      db.sql,
      TOWN,
      { entity_kind: "tree", geometry_type: "point" },
      versions.map((v) => v.id),
    )}`;
  const text = plan.map((r) => r["QUERY PLAN"]).join("\n");
  expect(text).toContain("resolved_geometry_geom");
}, 180_000);

test("the list of 40,000 things comes in under 5 seconds", async () => {
  await db.sql`
    INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id)
    SELECT ${TOWN}, 'tree', 'bulk-' || g, (SELECT created_by_pack_version_id FROM entities WHERE town_id = ${TOWN} AND kind = 'tree' LIMIT 1)
    FROM generate_series(1, 40000) g`;
  await db.sql`
    INSERT INTO resolved_geometry (entity_id, role, geometry_claim_id, geom, method, confidence, resolve_run_id)
    SELECT e.id, 'point', (SELECT geometry_claim_id FROM resolved_geometry LIMIT 1),
      ST_SetSRID(ST_MakePoint(${lon(0)} + (random() - 0.5) * 0.0002, ${lat(-14)} + (random() - 0.5) * 0.0002), 4326),
      'recorded', 'high', (SELECT id FROM resolve_runs ORDER BY finished_at DESC LIMIT 1)
    FROM entities e WHERE e.town_id = ${TOWN} AND e.stable_key LIKE 'bulk-%'`;
  const started = performance.now();
  const listed = await listThings(db.sql, TOWN);
  expect(performance.now() - started).toBeLessThan(5000);
  expect(listed.length).toBeGreaterThanOrEqual(40000);
}, 180_000);
