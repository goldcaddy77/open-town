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
