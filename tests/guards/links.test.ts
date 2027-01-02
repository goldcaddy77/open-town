// Deep links everywhere: every panel, dialog, view and mode of the page has an address or a written reason, the
// table of places is the one list (docs/links.md is made from it), and only site/src/places.ts reads the address.
// Everything here is derived from the page, so a new one is caught the moment it is added.
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { linksDoc, PLACES, readAddress, savedPlacesLink, writeAddress } from "../../site/src/places";

const ROOT = join(import.meta.dir, "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

/** Every part of the page that needs a link or a reason, named as the table's `covers` names it. */
function partsOfThePage(): string[] {
  const out: string[] = [];
  const html = read("site/index.html");
  // A dialog, or a hidden block that is not the page's own mains: a panel.
  for (const m of html.matchAll(/<(dialog|section|aside|div)\b([^>]*)>/g)) {
    const id = /\bid="([^"]+)"/.exec(m[2]!)?.[1];
    if (id && (m[1] === "dialog" || /\bhidden\b/.test(m[2]!)))
      out.push(`${m[1] === "dialog" ? "dialog" : "panel"}:${id}`);
  }
  for (const m of read("contracts/src/view-report.ts").matchAll(/mode: z\.enum\(\[([^\]]+)\]\)/g))
    for (const v of m[1]!.matchAll(/"([^"]+)"/g)) out.push(`view:${v[1]}`);
  for (const f of readdirSync(join(ROOT, "features"), { withFileTypes: true })) {
    if (!f.isDirectory() || !existsSync(join(ROOT, `features/${f.name}/src/feature.ts`))) continue;
    const src = read(`features/${f.name}/src/feature.ts`);
    const id = /\bid: "([^"]+)",\s*kind:/.exec(src)?.[1];
    if (id) out.push(`mode:${id}`);
  }
  return out;
}

test("the list a copied link carries is read after the # and written by the one module", () => {
  const link = savedPlacesLink("abc_-9", "/testville/main", "https://example.test");
  expect(link).toBe("https://example.test/testville/main#places=abc_-9");
  expect(readAddress("?view=map", "/testville/main", link.slice(link.indexOf("#"))).savedPlaces).toBe(
    "abc_-9",
  );
  expect(readAddress("", "/testville", "").savedPlaces).toBeNull();
  expect(readAddress("", "/testville", "#other=1").savedPlaces).toBeNull();
});

test("every panel, dialog, view and mode of the page is covered by a place with an address or a reason", () => {
  const parts = partsOfThePage();
  // The page must really have some, or the derivation above has gone blind.
  expect(parts).toEqual(
    expect.arrayContaining(["dialog:credits", "panel:inspect", "view:map", "view:street", "mode:walk"]),
  );
  const covered = new Map(PLACES.flatMap((p) => p.covers.map((c) => [c, p] as const)));
  const bare = parts.filter((c) => {
    const p = covered.get(c);
    return !p || (!p.key && !p.reason);
  });
  expect(bare).toEqual([]);
});

test("a place with no address key says why", () => {
  expect(PLACES.filter((p) => !p.key && !p.reason && p.kind !== "page").map((p) => p.name)).toEqual([]);
});

test("docs/links.md is the table, as written by linksDoc()", () => {
  expect(read("docs/links.md")).toBe(linksDoc());
});

test("only site/src/places.ts reads the address", () => {
  const bad = readdirSync(join(ROOT, "site/src"))
    .filter((f) => f.endsWith(".ts") && f !== "places.ts")
    .filter((f) => /location\.(search|pathname|href|hash)|URLSearchParams/.test(read(`site/src/${f}`)));
  expect(bad).toEqual([]);
});

test("a written link keeps time and light and drops the test switches", () => {
  const search =
    "?time=2026-06-21T17:30:00Z&light=dark&render=1&perf=1&perfstable=1&phone=1&showcase=1&era_level=2&camera=x";
  const url = writeAddress(
    { view: "map", thing: "b-1", panel: "sources", year: 2005 },
    search,
    "/testville/main",
  );
  expect(url).toBe(
    "/testville/main?time=2026-06-21T17%3A30%3A00Z&light=dark&view=map&thing=b-1&panel=sources&year=2005",
  );
  expect(readAddress(url.slice(url.indexOf("?")), "/testville/main", "")).toMatchObject({
    town: "testville",
    area: "main",
    view: "map",
    thing: "b-1",
    panel: "sources",
    year: 2005,
    time: "2026-06-21T17:30:00Z",
    light: "dark",
  });
});

test("a year in the address opens that year, and a year that is not a year opens nothing", () => {
  expect(readAddress("?year=1950", "/testville/main").year).toBe(1950);
  for (const bad of ["?year=abc", "?year=19.5", "?year=12", "?year=99999", "?year=", ""])
    expect(readAddress(bad, "/testville/main").year).toBeNull();
  expect(writeAddress({ view: "street", year: null }, "?year=1950", "/testville/main")).toBe(
    "/testville/main",
  );
});

test("?go= is read as a feature id and written only for a mode other than walking", () => {
  expect(readAddress("?go=row", "/testville/main").go).toBe("row");
  for (const bad of ["?go=", "?go=Row", "?go=../x", "?go=1a", ""])
    expect(readAddress(bad, "/testville/main").go).toBeNull();
  expect(writeAddress({ view: "street", go: "row" }, "", "/testville/main")).toBe("/testville/main?go=row");
  expect(writeAddress({ view: "street", go: "walk" }, "?go=row", "/testville/main")).toBe("/testville/main");
  expect(writeAddress({ view: "street", go: null }, "?go=row", "/testville/main")).toBe("/testville/main");
});
