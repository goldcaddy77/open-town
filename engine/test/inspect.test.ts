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
      homes: { arrangement: "side_by_side", estimated: [], homes: [home("11 ORCHARD WAY"), home("13 ORCHARD WAY")] },
      _p: { "address.label": ["seen", "high", "visit", "2026-11-20"] },
    },
  } as unknown as ChunkFeature;
  const i = inspectFeature(manifest, layer as never, f);
  expect(i.title).toBe("1A Orchard Way");
  expect(i.notes).toContain("Address: Seen on site, Field visit, 20 Nov 2026.");
  expect(i.homes).toEqual([]);
});
