// The property-card connector against a stand-in for the card site: a fixed list of building
// fields, nothing personal stored, cached or logged, a second run that asks for nothing.
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FieldMapping, Source } from "@opentown/contracts";
import {
  createCardConnector,
  EXTERIOR_LABELS,
  INTERIOR_LABELS,
  parseCardPage,
} from "../src/connectors/cards";
import { convertValue } from "../src/ingest";
import { discoverPacks, loadPack } from "../src/packs";

const OWNER = "Zelda Quimby";
const ROOT = join(import.meta.dir, "../..");

const exterior = (o: { color?: string; siding?: string; storeys?: string }) => `
<html><body><table>
<tr><td>Owner:</td><td>${OWNER}</td></tr>
<tr><td>Mailing Address:</td><td>1 Invented Lane</td></tr>
<tr><td>Sale Price:</td><td>$999,999</td></tr>
<tr><td>Assessed Value:</td><td>$850,000</td></tr>
</table>
<img src="/photos/card.jpg"><img src="/sketches/card.gif">
<table>
${o.color ? `<tr><td>House Color:</td><td>${o.color}</td></tr>` : ""}
${o.siding ? `<tr><td>Siding:</td><td>${o.siding}</td></tr>` : ""}
<tr><td>Frame:</td><td>Wood</td></tr>
${o.storeys ? `<tr><td>Stories:</td><td>${o.storeys}</td></tr>` : ""}
<tr><td>Roof Structure:</td><td>Gable</td></tr>
<tr><td>Roof Cover:</td><td>Asphalt</td></tr>
<tr><td>Foundation:</td><td>Concrete</td></tr>
<tr><td>Living Units:</td><td>1</td></tr>
</table></body></html>`;
const interior = (garages?: string) =>
  `<html><body><table><tr><td>Owner of Record:</td><td>${OWNER}</td></tr>
${garages === undefined ? "" : `<tr><td>Basement Garages:</td><td>${garages}</td></tr>`}</table></body></html>`;

// Account 1 has a garage, 2 has none recorded, 3 says zero.
const PAGES: Record<string, { ext: string; int: string }> = {
  "1": { ext: exterior({ color: "Gray", siding: "Vinyl", storeys: "2" }), int: interior("2") },
  "2": { ext: exterior({ color: "Cream", siding: "Brick", storeys: "1" }), int: interior() },
  "3": { ext: exterior({ color: "BLUE", siding: "Wood", storeys: "1.5" }), int: interior("0") },
};

let server: ReturnType<typeof Bun.serve>;
let requests: string[] = [];
let dir: string;
let packDir: string;
let cacheDir: string;
let siteUrl = "";

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const u = new URL(req.url);
      requests.push(`${u.pathname}${u.search}`);
      const acct = u.searchParams.get("AccountNumber") ?? "";
      const page = PAGES[acct];
      if (!page) return new Response("none", { status: 404 });
      if (u.pathname === "/Exterior.asp") return new Response(page.ext);
      if (u.pathname === "/Interior.asp") return new Response(page.int);
      return new Response("none", { status: 404 });
    },
  });
  siteUrl = `http://127.0.0.1:${server.port}`;
  dir = mkdtempSync(join(tmpdir(), "opentown-cards-"));
  packDir = join(dir, "pack");
  cacheDir = join(dir, "cache");
  mkdirSync(packDir, { recursive: true });
  writeFileSync(
    join(packDir, "accounts.geojson"),
    JSON.stringify({
      type: "FeatureCollection",
      features: ["1", "2", "3", "4"].map((account, i) => ({
        type: "Feature",
        properties: { account },
        geometry: { type: "Point", coordinates: [174.78 + i / 1000, -41.29] },
      })),
    }),
  );
});
afterAll(() => {
  server?.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

const source = (): Source => ({
  key: "cards",
  connector: "property-cards",
  url: siteUrl,
  path: "accounts.geojson",
  publisher: "Testville Assessor",
  license: "testville-open",
  attribution: "Testville Assessor",
});
const FIELDS = [
  "account",
  "house_color",
  "siding",
  "storeys",
  "roof_cover",
  "basement_garages",
  // Never present on a card page this connector reads, so never in a record.
  "owner_name",
];
/** The one folder, named for the site, that holds this run's card files. */
const siteCache = () => join(cacheDir, readdirSync(cacheDir)[0]!);
const connector = () =>
  createCardConnector({
    fetchFn: (url, init) => fetch(url, init),
    delayMs: () => 0,
    sleep: async () => {},
    cacheDir: () => cacheDir,
    today: () => "2026-12-28",
  });

/** Everything a run prints, so a name in a log line is caught. */
async function logged<T>(run: () => Promise<T>): Promise<{ result: T; text: string }> {
  const lines: string[] = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(saved) as (keyof typeof saved)[])
    console[k] = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    return { result: await run(), text: lines.join("\n") };
  } finally {
    Object.assign(console, saved);
  }
}

test("a page is reduced to the building fields; an owner name reaches no record, cache file or log", async () => {
  requests = [];
  const { result, text } = await logged(() => connector().fetch(source(), { fields: FIELDS, packDir }));
  expect(result.records.map((r) => r.props)).toEqual([
    {
      account: "1",
      house_color: "Gray",
      siding: "Vinyl",
      storeys: "2",
      roof_cover: "Asphalt",
      basement_garages: "2",
    },
    { account: "2", house_color: "Cream", siding: "Brick", storeys: "1", roof_cover: "Asphalt" },
    {
      account: "3",
      house_color: "BLUE",
      siding: "Wood",
      storeys: "1.5",
      roof_cover: "Asphalt",
      basement_garages: "0",
    },
  ]);
  const everything = [
    JSON.stringify(result),
    text,
    ...readdirSync(siteCache()).map((f) => readFileSync(join(siteCache(), f), "utf8")),
  ].join("\n");
  for (const secret of [OWNER, "Quimby", "Invented Lane", "999,999", "850,000", "Owner", "Sale Price"])
    expect(everything).not.toContain(secret);
  // The read date is the card's date, and a cache file holds only the fixed fields.
  expect(result.editedAt?.toISOString().slice(0, 10)).toBe("2026-12-28");
  expect(Object.keys(JSON.parse(readFileSync(join(siteCache(), "1.json"), "utf8"))).sort()).toEqual([
    "account",
    "fields",
    "read",
  ]);
});

test("a home with no basement garage count is listed as missing, never guessed", async () => {
  const { result } = await logged(() => connector().fetch(source(), { fields: FIELDS, packDir }));
  // Account 2 gives none; 3 says zero, which is a count; 4 has no card at all.
  expect(result.missing!.basement_garages).toEqual(["2", "4"]);
  expect(result.records.find((r) => r.props.account === "2")!.props).not.toHaveProperty("basement_garages");
  expect(result.records.find((r) => r.props.account === "3")!.props.basement_garages).toBe("0");
  expect(result.records.some((r) => r.props.account === "4")).toBe(false);
});

test("only the exterior and interior pages are asked for, once per account, then nothing", async () => {
  // Fresh cache: every readable account costs exactly two requests; the unreadable one is retried.
  rmSync(cacheDir, { recursive: true, force: true });
  requests = [];
  await logged(() => connector().fetch(source(), { fields: FIELDS, packDir }));
  const paths = new Set(requests.map((r) => r.split("?")[0]));
  expect([...paths].sort()).toEqual(["/Exterior.asp", "/Interior.asp"]);
  expect(requests.every((r) => /^\/(Exterior|Interior)\.asp\?AccountNumber=\d+&Card=1$/.test(r))).toBe(true);
  expect(requests.filter((r) => r.includes("AccountNumber=1&")).length).toBe(2);
  const first = requests.length;
  expect(first).toBeGreaterThanOrEqual(6);

  // A second run reads the cache; the only requests are for the account with no card, which was
  // never cached because a page that could not be read is tried again.
  requests = [];
  const second = await logged(() => connector().fetch(source(), { fields: FIELDS, packDir }));
  expect(requests.every((r) => r.includes("AccountNumber=4&"))).toBe(true);
  expect(second.result.records.length).toBe(3);
});

test("with every card cached, a second run makes no network requests at all", async () => {
  const list = JSON.parse(readFileSync(join(packDir, "accounts.geojson"), "utf8"));
  list.features = list.features.filter(
    (f: { properties: { account: string } }) => f.properties.account !== "4",
  );
  writeFileSync(join(packDir, "accounts.geojson"), JSON.stringify(list));
  requests = [];
  await logged(() => connector().fetch(source(), { fields: FIELDS, packDir }));
  expect(requests).toEqual([]);
  const down = createCardConnector({
    fetchFn: () => Promise.reject(new Error("offline")),
    delayMs: () => 0,
    sleep: async () => {},
    cacheDir: () => cacheDir,
    today: () => "2026-12-28",
  });
  const offline = await logged(() => down.fetch(source(), { fields: FIELDS, packDir }));
  expect(offline.result.records.length).toBe(3);
});

test("the parser keeps only known labels and short plain values", () => {
  const html = `<table><tr><td>Owner</td><td>Someone</td></tr><tr><td>Frame:</td><td>Wood &amp; Steel</td></tr>
    <tr><td>Foundation:</td><td><b>Stone</b></td></tr><tr><td>Siding:</td><td><script>x()</script></td></tr></table>`;
  expect(parseCardPage(html, { frame: ["frame"], foundation: ["foundation"], siding: ["siding"] })).toEqual({
    frame: "Wood & Steel",
    foundation: "Stone",
  });
});

test("a town's word maps to the palette in any case, and an account is read from a link", () => {
  const colour: FieldMapping = { from: "house_color", map: { gray: "#b3b7b8", Blue: "#90a7b9" } };
  expect(convertValue("GRAY", colour, "string")).toBe("#b3b7b8");
  expect(convertValue("blue", colour, "string")).toBe("#90a7b9");
  expect(convertValue("Mauve", colour, "string")).toBeUndefined();
  const acct: FieldMapping = { from: "AssessorURL", pattern: "[?&]anum=(\\d+)" };
  expect(convertValue("https://example.invalid/Summary.asp?x=1&anum=4567", acct, "string")).toBe("4567");
  expect(convertValue("https://example.invalid/Summary.asp", acct, "string")).toBeUndefined();
});

test("the shipped packs load, map only fields on the fixed list, and never owner, sale or value", () => {
  const packs = discoverPacks([join(ROOT, "packs")]);
  const cards = packs.find((p) => p.manifest.name === "ma-arlington-cards")!;
  const mapped = Object.values(cards.manifest.layers[0]!.fields).map((f) => f.from);
  expect(new Set(mapped)).toEqual(
    new Set([
      "house_color",
      "siding",
      "storeys",
      "roof_cover",
      "roof_structure",
      "frame",
      "foundation",
      "living_units",
      "basement_garages",
    ]),
  );
  // Every colour word lands on a hex colour of the small palette.
  const colours = cards.manifest.layers[0]!.fields["wall.color"]!.map!;
  expect(Object.values(colours).every((v) => /^#[0-9a-f]{6}$/.test(String(v)))).toBe(true);
  expect(new Set(Object.values(colours)).size).toBeLessThanOrEqual(14);
  expect(loadPack(join(ROOT, "tests/fixtures/card-packs/zz-cards")).manifest.sources[0]!.connector).toBe(
    "property-cards",
  );
});

test("a label ending a row never reads the next row, and nested layout tables still parse", () => {
  const trailing = `<table><tr><td colspan="2">Exterior Wall</td></tr><tr><td>${OWNER}</td><td>Gray</td></tr></table>`;
  expect(parseCardPage(trailing, EXTERIOR_LABELS)).toEqual({});
  const header = `<table><tr><th>Siding</th></tr><tr><td>${OWNER}</td></tr></table>`;
  expect(parseCardPage(header, EXTERIOR_LABELS)).toEqual({});
  const nested = `<table><tr><td>Banner text <table><tr><td>House Color:</td><td>Gray</td></tr>
    <tr><td>Siding:</td><td>Vinyl</td></tr></table></td></tr></table>`;
  expect(parseCardPage(nested, EXTERIOR_LABELS)).toEqual({ house_color: "Gray", siding: "Vinyl" });
  const sibling = `<table><tr><td><table><tr><td>Exterior Wall</td></tr></table></td><td>${OWNER}</td></tr></table>`;
  expect(parseCardPage(sibling, EXTERIOR_LABELS)).toEqual({});
});

test("a non-numeric count is no value, so the home is listed as missing", () => {
  const page = (v: string) => `<table><tr><td>Basement Garages:</td><td>${v}</td></tr></table>`;
  for (const v of ["N/A", "None", "TBD"]) expect(parseCardPage(page(v), INTERIOR_LABELS)).toEqual({});
  expect(parseCardPage(page("2"), INTERIOR_LABELS)).toEqual({ basement_garages: "2" });
  expect(parseCardPage(page("0"), INTERIOR_LABELS)).toEqual({ basement_garages: "0" });
});

test("a row left unclosed inside a nested table never leaks onto the outer row", () => {
  const html = `<table><tr><td><table><tr><td>Exterior Wall</td></table></td><td>${OWNER}</td></tr></table>`;
  expect(parseCardPage(html, EXTERIOR_LABELS)).toEqual({});
});

test("two sites sharing one cache folder keep separate card files", async () => {
  rmSync(cacheDir, { recursive: true, force: true });
  await logged(() => connector().fetch(source(), { fields: FIELDS, packDir }));
  const other = { ...source(), url: source().url!.replace("127.0.0.1", "localhost") };
  await logged(() => connector().fetch(other, { fields: FIELDS, packDir }));
  expect(readdirSync(cacheDir).length).toBe(2);
});

test("an empty account list creates no cache folder", async () => {
  rmSync(cacheDir, { recursive: true, force: true });
  const empty = join(dir, "empty");
  mkdirSync(empty, { recursive: true });
  writeFileSync(join(empty, "accounts.geojson"), JSON.stringify({ type: "FeatureCollection", features: [] }));
  await logged(() => connector().fetch(source(), { fields: FIELDS, packDir: empty }));
  expect(existsSync(cacheDir)).toBe(false);
});
