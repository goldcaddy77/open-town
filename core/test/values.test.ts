// Values are read for phone numbers, email addresses and the name of a person; names of streets, parks and
// businesses still load. Every name here is invented. No database.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPack } from "../src/packs";
import { describeFinding, readsAs, scanColumns } from "../src/privacy/values";

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

test("street, park, business and place names are not people", () => {
  for (const v of [
    "Quillon Way",
    "Zebulon Park",
    "Quillon Hardware Ltd",
    "Zebulon Quillon Street",
    "Quillon Park, Zebulon Way",
    "Zebulon Common",
    "North Quillon Road",
    "Quillon Library",
    "Zebulon Bakery",
    "12 Quillon Way",
    "Quillon",
    "",
    "1923",
    "0412345678901",
    "555010",
  ])
    expect(readsAs(v)).toBeNull();
  expect(readsAs(42)).toBeNull();
  expect(readsAs(null)).toBeNull();
});

test("a phone number, an email address and a person's name are each read, in any column", () => {
  expect(readsAs("call (555) 010-0143")).toBe("phone number");
  expect(readsAs("555-010-0143")).toBe("phone number");
  expect(readsAs("+1 555 010 0143")).toBe("phone number");
  expect(readsAs("zebulon@quillon.invalid")).toBe("email address");
  expect(readsAs("Quillon, Zebulon")).toBe("person name");
  expect(readsAs("QUILLON, ZEBULON A")).toBe("person name");
  expect(readsAs("Mr Zebulon Quillon")).toBe("person name");
  expect(readsAs("Zebulon Q. Quillon")).toBe("person name");
  expect(readsAs("Zebulon Quillon Jr")).toBe("person name");
  expect(readsAs("Quillon Zebulon ET AL")).toBe("person name");
  // "Dr" opens a title and ends a street.
  expect(readsAs("Dr. Zebulon Quillon")).toBe("person name");
  expect(readsAs("Dr Quillon Park")).toBeNull();
  expect(readsAs("Quillon Dr")).toBeNull();
});

test("a finding names the column and a count, never the value", () => {
  const rows = [
    { label: "Quillon Way", tag: "555-010-0143" },
    { label: "Zebulon Park", tag: "555-010-0144" },
    { label: "Quillon, Zebulon", tag: "zebulon@quillon.invalid" },
  ];
  const found = scanColumns(rows, ["label", "tag"]);
  expect(found).toEqual(
    expect.arrayContaining([
      { column: "tag", kind: "phone number", count: 2 },
      { column: "tag", kind: "email address", count: 1 },
      { column: "label", kind: "person name", count: 1 },
    ]),
  );
  const said = found.map(describeFinding).join("; ");
  expect(said).toContain("column tag holds 2 values that read as a phone number");
  expect(said).not.toContain("555");
  expect(said).not.toContain("Zebulon");
});

const packWith = (labels: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), "opentown-values-"));
  made.push(dir);
  mkdirSync(join(dir, "data"));
  writeFileSync(
    join(dir, "data/a.geojson"),
    JSON.stringify({
      type: "FeatureCollection",
      features: labels.map((l, i) => ({
        type: "Feature",
        properties: { id: `a${i}`, label: l },
        geometry: { type: "Point", coordinates: [0, 0] },
      })),
    }),
  );
  writeFileSync(
    join(dir, "pack.json"),
    JSON.stringify({
      name: "zz-values",
      version: "1.0.0",
      kind: "layer",
      title: "Values (invented)",
      licenses: [{ id: "open", name: "Open", redistribution: "allowed" }],
      sources: [
        {
          key: "a",
          connector: "geojson-file",
          path: "data/a.geojson",
          publisher: "Quillon Council",
          license: "open",
          attribution: "Quillon Council",
        },
      ],
      attributes: [{ key: "thing.label", type: "string", label: "Label" }],
      layers: [
        {
          key: "a",
          entity_kind: "thing",
          geometry: "point",
          from: "a",
          id: "id",
          fields: { "thing.label": { from: "label" } },
          method: "recorded",
        },
      ],
    }),
  );
  return dir;
};

test("a pack whose innocent column holds a phone number is refused with the column and a count", () => {
  const dir = packWith(["Quillon Way", "555-010-0143", "(555) 010-0199"]);
  let said = "";
  try {
    loadPack(dir);
  } catch (e) {
    said = (e as Error).message;
  }
  expect(said).toContain("column label holds 2 values that read as a phone number");
  expect(said).not.toContain("555");
});

test("a pack of street, park and business names still loads", () => {
  const dir = packWith(["Quillon Way", "Zebulon Park", "Quillon Hardware Ltd", "Zebulon Common"]);
  expect(loadPack(dir).manifest.name).toBe("zz-values");
});

test("a source path outside the pack folder is refused before the file there is read", () => {
  const dir = packWith(["Quillon Way"]);
  const outside = join(dir, "..", `outside-${Date.now()}.geojson`);
  writeFileSync(outside, "not json at all");
  made.push(outside);
  const f = join(dir, "pack.json");
  const m = JSON.parse(readFileSync(f, "utf8"));
  m.sources[0].path = `../${outside.split("/").pop()}`;
  writeFileSync(f, JSON.stringify(m));
  expect(() => loadPack(dir)).toThrow(/must stay inside the pack folder/);
});
