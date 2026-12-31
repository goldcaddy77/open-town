// Property cards through the whole pipeline on Testville: made-up card pages become recorded claims
// on the buildings that hold each card, win over the estimates, and are named as the source when a
// house is tapped. Needs a database (OPENTOWN_TEST_DATABASE_URL).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Chunk, ReleaseManifest } from "@opentown/contracts";
import { inspectFeature } from "../../engine/src/inspect";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { cutArea } from "../src/areas";
import { cardAccounts } from "../src/card-accounts";
import { publishTown } from "../src/publish";
import { cardPhotoCheck, resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const ROOT = join(import.meta.dir, "../..");
const TOWN = "zz-qq-testville";
// The town's own layout: a list of labels and values, owner first.
const page = (rows: [string, string][]) =>
  `<dl class="property-grid"><dt>Owner</dt><dd>Zelda Quimby</dd>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
const EXT = (color: string, siding: string, storeys: string) =>
  page([
    ["House color", color],
    ["Primary exterior siding", siding],
    ["Story height", storeys],
    ["Roof Cover", "Slate"],
  ]);
// 7003 has a garage count, 7005 has none on its card (an empty value), 7007 says zero.
const CARDS: Record<string, { ext: string; int: string }> = {
  "7003": { ext: EXT("Blue", "Brick", "2A"), int: page([["# Basement garages", "2"]]) },
  "7005": { ext: EXT("Green", "Stucco", "1T"), int: page([["# Basement garages", ""]]) },
  "7007": { ext: EXT("Red", "Wood", "3"), int: page([["# Basement garages", "0"]]) },
};

let db: TestDb;
let server: ReturnType<typeof Bun.serve>;
let dir: string;
let requests = 0;

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      requests++;
      const u = new URL(req.url);
      const c = CARDS[u.searchParams.get("AccountNumber") ?? ""];
      if (!c) return new Response("none", { status: 404 });
      return new Response(u.pathname === "/Exterior.asp" ? c.ext : c.int);
    },
  });
  dir = mkdtempSync(join(tmpdir(), "opentown-cards-db-"));
  const packs = join(dir, "packs");
  cpSync(join(ROOT, "tests/fixtures/card-packs"), packs, { recursive: true });
  const f = join(packs, "zz-cards/pack.json");
  writeFileSync(f, readFileSync(f, "utf8").replace("http://127.0.0.1:9", `http://127.0.0.1:${server.port}`));
  process.env.OPENTOWN_CARD_CACHE_DIR = join(dir, "cache");
  process.env.OPENTOWN_CARD_DELAY_MS = "0";
  db = await freshDatabase("cards");
});
afterAll(async () => {
  server?.stop(true);
  await db?.drop();
  delete process.env.OPENTOWN_CARD_CACHE_DIR;
  delete process.env.OPENTOWN_CARD_DELAY_MS;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const roots = () => [
  join(ROOT, "packs/core"),
  join(ROOT, "packs/house-keys"),
  join(ROOT, "tests/fixtures/packs"),
  join(dir, "packs"),
];

async function resolvedOf(account: string, key: string) {
  const [r] = await db.sql`SELECT r.value, r.method FROM resolved r
    JOIN entity_links l ON l.from_entity_id = r.entity_id AND l.rel = 'contains'
    JOIN entities c ON c.id = l.to_entity_id AND c.kind = 'card' AND c.stable_key = ${account}
    WHERE r.key = ${key}`;
  return r as { value: unknown; method: string } | undefined;
}

test("cards are read once, the missing garage count is listed, and the second sync asks for nothing", async () => {
  const lines: string[] = [];
  const r = await syncPacks(db.sql, roots(), (m) => lines.push(m));
  const cards = r.ingested.find((i) => i.pack === "zz-cards")!;
  expect(cards.counts.cards).toBe(3);
  expect(cards.counts.missing_basement_garages).toBe(1);
  expect(lines.join("\n")).toContain("no basement_garages for 1: 7005");
  expect(lines.join("\n")).not.toContain("Quimby");
  expect(requests).toBe(6);
  await syncPacks(db.sql, roots());
  expect(requests).toBe(6);
});

test("a card's colour, siding, storeys and garages replace the estimates; none is guessed", async () => {
  await resolveTown(db.sql, TOWN);
  expect(await resolvedOf("7003", "wall.color")).toMatchObject({ value: "#90a7b9", method: "recorded" });
  expect(await resolvedOf("7003", "wall.color_word")).toMatchObject({ value: "Blue", method: "recorded" });
  expect(await resolvedOf("7003", "wall.material")).toMatchObject({ value: "brick", method: "recorded" });
  // A building with its one card takes the card's storeys and counts; its roof colour is a guess the viewer makes, so none is stored.
  expect(await resolvedOf("7003", "stories")).toMatchObject({ value: 2, method: "recorded" });
  expect(await resolvedOf("7005", "stories")).toMatchObject({ value: 1, method: "recorded" });
  expect(await resolvedOf("7003", "roof.color")).toBeUndefined();
  expect(await resolvedOf("7003", "basement.garages")).toMatchObject({ value: 2, method: "recorded" });
  expect(await resolvedOf("7007", "basement.garages")).toMatchObject({ value: 0, method: "recorded" });
  // No count on the card: no value at all.
  expect(await resolvedOf("7005", "basement.garages")).toBeUndefined();
  expect(await resolvedOf("7005", "wall.color")).toMatchObject({ value: "#9fb09b", method: "recorded" });
  // No house stores a guessed colour: the viewer picks one from the building's key.
  const [est] =
    await db.sql`SELECT count(*)::int AS n FROM resolved r WHERE r.key = 'wall.color' AND r.method = 'estimated'`;
  expect(est!.n).toBe(0);
  // No owner name reached any table.
  const [leak] =
    await db.sql`SELECT (SELECT count(*) FROM claims WHERE value::text ILIKE '%quimby%')::int AS n`;
  expect(leak!.n).toBe(0);
});

test("tapping a carded house names the card as the source", async () => {
  const out = mkdtempSync(join(tmpdir(), "opentown-cards-out-"));
  try {
    await publishTown(db.sql, TOWN, localStore(out));
    const read = (p: string) => JSON.parse(readFileSync(join(out, p), "utf8"));
    const live = read("data/testville/live.json");
    const m = ReleaseManifest.parse(read(`data/${live.manifest.url}`));
    const layer = m.layers.find((l) => l.key === "structures")!;
    const [row] = await db.sql`SELECT l.from_entity_id::text AS id FROM entity_links l
      JOIN entities c ON c.id = l.to_entity_id AND c.kind = 'card' AND c.stable_key = '7003' WHERE l.rel = 'contains'`;
    const feature = m.chunks
      .flatMap((c) =>
        c.layers.structures ? (read(`data/${c.layers.structures.url}`) as Chunk).features : [],
      )
      .find((f) => f.properties._id === row!.id);
    expect(feature).toBeDefined();
    const info = inspectFeature(m, layer, feature!);
    const color = info.rows.find((x) => x.key === "wall.color")!;
    expect(color.estimated).toBe(false);
    // The town's own word, not the colour code we draw it with.
    expect(color.value).toBe("Blue");
    expect(color.provenance).toContain("testville property cards");
    const siding = info.rows.find((x) => x.key === "wall.material")!;
    expect(siding.value).toBe("Brick");
    expect(siding.provenance).toContain("testville property cards");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}, 60_000);

test("cardAccounts lists one account per carded home, and cardPhotoCheck compares colours without regard to case", async () => {
  // The fixture's homes carry no card account of their own: record one on a home inside the area.
  const [home] =
    await db.sql`SELECT e.id, (SELECT c.pack_version_id FROM claims c WHERE c.entity_id = e.id LIMIT 1) AS version
    FROM entities e WHERE e.town_id = ${TOWN} AND e.stable_key = 'R-9'`;
  expect(home?.version).toBeDefined();
  await db.sql`INSERT INTO claims (entity_id, key, value, method, pack_version_id, confidence)
    VALUES (${home!.id}, 'home.card_account', ${db.sql.json("7003")}, 'recorded', ${home!.version}, 1)`;
  await resolveTown(db.sql, TOWN);
  const list = await cardAccounts(db.sql, TOWN);
  const accounts = list.features.map((f) => f.properties.account);
  expect(accounts).toContain("7003");
  expect(new Set(accounts).size).toBe(accounts.length);
  expect(accounts.every((a) => /^\d{1,12}$/.test(a))).toBe(true);
  // Claims are append-only, so each case uses its own carded building. A photo claim carrying the
  // card's colour in another case is no disagreement; a different colour is one.
  const photo = async (account: string, value: string) => {
    await db.sql`INSERT INTO claims (entity_id, key, value, method, pack_version_id, confidence)
      SELECT c.entity_id, c.key, ${db.sql.json(value)}, 'observed_photo', c.pack_version_id, c.confidence FROM claims c
      JOIN entity_links l ON l.from_entity_id = c.entity_id AND l.rel = 'contains'
      JOIN entities k ON k.id = l.to_entity_id AND k.kind = 'card' AND k.stable_key = ${account}
      WHERE c.key = 'wall.color' AND c.method = 'recorded' LIMIT 1`;
    return cardPhotoCheck(db.sql, TOWN);
  };
  expect(await photo("7003", "#90A7B9")).toBe(0);
  expect(await photo("7005", "#112233")).toBe(1);
});

test("a wider town-line area adds no home to the card list until it says cards may be read, and stands beside the first unlisted and not the default", async () => {
  // A carded home in a building outside the first area and inside the town.
  const [link] = await db.sql`SELECT l.pack_version_id, l.method, l.confidence FROM entity_links l
    JOIN entities h ON h.id = l.to_entity_id AND h.stable_key = 'R-9' WHERE l.rel = 'has_record' LIMIT 1`;
  const [far] = await db.sql`SELECT b.id FROM entities b
    JOIN resolved_geometry rg ON rg.entity_id = b.id AND rg.role = 'footprint'
    JOIN coverage_areas ca ON ca.town_id = b.town_id AND ca.slug = 'main'
    WHERE b.town_id = ${TOWN} AND b.kind = 'building' AND NOT ST_Within(ST_PointOnSurface(rg.geom), ca.area)
    ORDER BY b.stable_key LIMIT 1`;
  expect(far).toBeDefined();
  const [home] = await db.sql`INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id)
    VALUES (${TOWN}, 'home', 'R-outside', ${link!.pack_version_id}) RETURNING id`;
  await db.sql`INSERT INTO entity_links (from_entity_id, to_entity_id, rel, pack_version_id, method, confidence)
    VALUES (${far!.id}, ${home!.id}, 'has_record', ${link!.pack_version_id}, ${link!.method}, ${link!.confidence})`;
  await db.sql`INSERT INTO claims (entity_id, key, value, method, pack_version_id, confidence)
    VALUES (${home!.id}, 'home.card_account', ${db.sql.json("7099")}, 'recorded', ${link!.pack_version_id}, 1)`;
  await resolveTown(db.sql, TOWN);
  const accounts = async () =>
    (await cardAccounts(db.sql, TOWN)).features.map((f) => f.properties.account).sort();
  const before = await accounts();
  expect(before).toContain("7003");
  expect(before).not.toContain("7099");

  const [main] =
    await db.sql`SELECT pack_version_id, selector FROM coverage_areas WHERE town_id = ${TOWN} AND slug = 'main'`;
  const selector = { layer: "addresses", where: {}, buffer_m: 0, edge: "town_line", read_cards: false };
  await db.sql`INSERT INTO coverage_areas (town_id, slug, title, selector, published, listed, is_default, pack_version_id)
    VALUES (${TOWN}, 'whole', 'Whole town', ${db.sql.json(selector as never)}, true, false, false, ${main!.pack_version_id})`;
  const [wide] =
    await db.sql`SELECT id, slug, selector FROM coverage_areas WHERE town_id = ${TOWN} AND slug = 'whole'`;
  // A town-line area needs no entity picked: its outline is the town's own boundary.
  const cut = await cutArea(db.sql, wide as never, []);
  expect(cut).not.toBeNull();
  const [{ n } = { n: 0 }] = await db.sql`SELECT count(*)::int AS n FROM coverage_areas
    WHERE town_id = ${TOWN} AND published AND slug IN ('main', 'whole')`;
  expect(n).toBe(2);
  const [{ d } = { d: 0 }] =
    await db.sql`SELECT count(*)::int AS d FROM coverage_areas WHERE town_id = ${TOWN} AND is_default`;
  expect(d).toBe(1);
  const [inside] =
    await db.sql`SELECT ST_Within(ST_PointOnSurface(rg.geom), ca.area) AS w FROM resolved_geometry rg
    JOIN coverage_areas ca ON ca.id = ${wide!.id} WHERE rg.entity_id = ${far!.id}`;
  expect(inside!.w).toBe(true);
  // The wider area holds the carded home but says no to cards: the list does not grow.
  expect(await accounts()).toEqual(before);
  // The same area saying yes does add it: the answer comes from the area, nothing else.
  await db.sql`UPDATE coverage_areas SET selector = selector || '{"read_cards": true}'::jsonb WHERE id = ${wide!.id}`;
  expect(await accounts()).toEqual([...before, "7099"].sort());
});
