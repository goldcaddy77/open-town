import { expect, test } from "bun:test";
import type { ChunkFeature, ReleaseManifest } from "@opentown/contracts";
import { calm, fillTemplate, inspectFeature, OLD_OUTLINE, plainDate, provenanceWords } from "../src/inspect";

test("shouting source labels read calmly, house numbers untouched", () => {
  expect(calm("27A ELM STREET")).toBe("27A Elm Street");
  expect(calm("Already Fine")).toBe("Already Fine");
  expect(fillTemplate("{address.label}", { "address.label": "5-7 OAK ST" })).toBe("5-7 Oak St");
});

test("a seen value names who saw it and when; a recorded one names its source", () => {
  const source = { title: "Field Visit" };
  expect(provenanceWords(["seen", "medium", "visit", "2026-11-20"], source)).toBe(
    "Seen on site, Field Visit, 20 Nov 2026",
  );
  expect(provenanceWords(["recorded", "high", "roll"], { title: "Rating Roll" })).toBe(
    "Recorded, rating roll",
  );
  expect(provenanceWords(undefined, undefined)).toBe("Recorded");
  expect(plainDate("2026-02-03")).toBe("3 Feb 2026");
  expect(plainDate("soon")).toBe("soon");
});

test("an outline older than the house says so, and is called an estimate, never measured", () => {
  const manifest = {
    attribution: [],
    attributes: {},
    settings: {},
    frame: { origin: { lon: 0, lat: 0, h_m: 0 } },
  } as unknown as ReleaseManifest;
  const layer = { key: "structures", title: "Buildings", inspect: { title: "{address.label}", rows: [] } };
  const feature = (extra: object) =>
    ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [0, 0] },
      properties: {
        _id: "e1",
        _kind: "building",
        "address.label": "9 ORCHARD WAY",
        _p: { _geometry: ["estimated", "low", null] },
        ...extra,
      },
    }) as unknown as ChunkFeature;
  const old = inspectFeature(
    manifest,
    layer as never,
    feature({ _f: { currency: "possibly_outdated", geometry_as_of: "2001-06-30", built_year: 2004 } }),
  );
  expect(old.notes).toContain("The town's outline may show the house that stood here before.");
  expect(old.notes).toContain("Outline: estimated.");
  expect(inspectFeature(manifest, layer as never, feature({})).notes).not.toContain(OLD_OUTLINE);
});

test("a corrected number in the title names its source and date, and the town's home numbers do not override it", () => {
  const manifest = {
    attribution: [{ key: "visit", title: "Field visit" }],
    attributes: { "address.label": { label: "Address" } },
    settings: {},
    frame: { origin: { lon: 0, lat: 0, h_m: 0 } },
  } as unknown as ReleaseManifest;
  const layer = { key: "structures", title: "Buildings", inspect: { title: "{address.label}", rows: [] } };
  const home = (label: string) => ({ label, number: label });
  const f = {
    type: "Feature",
    geometry: { type: "Point", coordinates: [0, 0] },
    properties: {
      _id: "e1",
      _kind: "building",
      "address.label": "1A ORCHARD WAY",
      homes: {
        arrangement: "side_by_side",
        estimated: [],
        homes: [home("11 ORCHARD WAY"), home("13 ORCHARD WAY")],
      },
      _p: { "address.label": ["seen", "high", "visit", "2026-11-20"] },
    },
  } as unknown as ChunkFeature;
  const i = inspectFeature(manifest, layer as never, f);
  expect(i.title).toBe("1A Orchard Way");
  expect(i.notes).toContain("Address: Seen on site, Field visit, 20 Nov 2026.");
  expect(i.homes).toEqual([]);
});

test("a tapped house gives the town's words for colour and siding, with the card named as the source", () => {
  const manifest = {
    attribution: [{ key: "cards", title: "Testville property cards" }],
    attributes: { "wall.color": { label: "Wall colour" }, "wall.material": { label: "Wall material" } },
    settings: {},
    frame: { origin: { lon: 0, lat: 0, h_m: 0 } },
  } as unknown as ReleaseManifest;
  const layer = {
    key: "structures",
    title: "Buildings",
    inspect: { title: "House", rows: ["wall.color", "wall.material"] },
  };
  const feature = (p: object, prov: object) =>
    ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [0, 0] },
      properties: { _id: "e1", _kind: "building", ...p, _p: prov },
    }) as unknown as ChunkFeature;
  const card = {
    "wall.color": "#9fb09b",
    "wall.color_word": "GREEN",
    "wall.material": "wood",
    "wall.siding_word": "Vinyl",
  };
  const recorded = ["recorded", "medium", "cards"];
  const rows = inspectFeature(
    manifest,
    layer as never,
    feature(card, {
      "wall.color": recorded,
      "wall.color_word": recorded,
      "wall.material": recorded,
      "wall.siding_word": recorded,
    }),
  ).rows;
  expect(rows.map((r) => [r.label, r.value, r.provenance, r.estimated])).toEqual([
    ["Wall colour", "Green", "Recorded, testville property cards", false],
    ["Wall material", "Vinyl", "Recorded, testville property cards", false],
  ]);
  // A house with no card still shows its estimates, and says so.
  const estimated = ["estimated", "low", null];
  const none = inspectFeature(
    manifest,
    layer as never,
    feature(
      { "wall.color": "#e9e4d8", "wall.material": "wood" },
      { "wall.color": estimated, "wall.material": estimated },
    ),
  ).rows;
  expect(none.map((r) => [r.value, r.estimated])).toEqual([
    ["#E9E4D8", true],
    ["Wood", true],
  ]);
  // Something seen on the house outranks the town's word.
  const seen = inspectFeature(
    manifest,
    layer as never,
    feature(card, {
      "wall.color": ["seen", "high", null, "2026-12-01"],
      "wall.color_word": recorded,
      "wall.material": recorded,
      "wall.siding_word": recorded,
    }),
  ).rows;
  expect(seen[0]!.value).toBe("#9FB09B");
});

test("a house drawn from a finished model does not call its door and walk estimated", () => {
  const manifest = {
    attribution: [],
    attributes: {},
    settings: {},
    frame: { origin: { lon: 0, lat: 0, h_m: 0 } },
  } as unknown as ReleaseManifest;
  const layer = { key: "structures", title: "Buildings", inspect: { title: "House", rows: [] } };
  const notes = (extra: object) =>
    inspectFeature(
      manifest,
      layer as never,
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [0, 0] },
        properties: {
          _id: "e1",
          _kind: "building",
          _p: {
            "door.positions": ["estimated", "low", null],
            "front_walk.paths": ["estimated", "low", null],
          },
          ...extra,
        },
      } as unknown as ChunkFeature,
    ).notes;
  expect(notes({})).toContain("Door and walk are estimated.");
  expect(notes({ "house.model": { v: 1 } })).not.toContain("Door and walk are estimated.");
});

test("a tap on a building whose homes list was cut still says the whole count", () => {
  const manifest = {
    attribution: [],
    attributes: {},
    settings: {},
    frame: { origin: { lon: 0, lat: 0, h_m: 0 } },
  } as unknown as ReleaseManifest;
  const layer = { key: "structures", title: "Buildings", inspect: { title: "House", rows: [] } };
  const home = (n: number) => ({ label: `${n} ORCHARD WAY`, number: String(n) });
  const f = {
    type: "Feature",
    geometry: { type: "Point", coordinates: [0, 0] },
    properties: {
      _id: "e1",
      _kind: "building",
      homes: { arrangement: "stacked", estimated: [], count: 200, homes: [home(1), home(2)] },
      _p: {},
    },
  } as unknown as ChunkFeature;
  expect(inspectFeature(manifest, layer as never, f).notes).toContain(
    "200 homes, one above the other (estimated).",
  );
});
