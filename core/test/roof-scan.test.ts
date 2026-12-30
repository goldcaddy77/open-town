// The roof-scan pack: no database needed.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { discoverPacks } from "../src/packs";

const ROOT = join(import.meta.dir, "../..");
const packs = discoverPacks([join(ROOT, "packs")]);
const scan = packs.find((p) => p.manifest.name === "roof-scan")!;
const core = packs.find((p) => p.manifest.name === "core")!;

test("a scan reading is measured, and the shape it copies onto a building is as strong as that", () => {
  const layer = scan.manifest.layers[0]!;
  expect(layer.method).toBe("measured");
  const strong = scan.manifest.derive.filter((d) => d.strength === "source").map((d) => d.key);
  expect(strong.sort()).toEqual(["roof.form", "roof.ridge_bearing_deg"]);
});

test("scan heights only fill a gap, so a recorded height is never replaced or disputed", () => {
  const heights = scan.manifest.derive.filter((d) => d.key.startsWith("height."));
  expect(heights.length).toBe(3);
  expect(heights.map((d) => d.key)).toContain("height.base_elevation_m");
  expect(heights.every((d) => d.strength === "derived")).toBe(true);
});

test("only plain shapes can be claimed: gable and flat, never hip", () => {
  const form = scan.manifest.layers[0]!.fields["roof.form"]!;
  expect(Object.values(form.map!).sort()).toEqual(["flat", "gable"]);
});

test("every key the pack writes is registered, and every derive reads a key the layer maps", () => {
  const registered = new Set((core.manifest.attributes ?? []).map((a) => a.key));
  const mapped = Object.keys(scan.manifest.layers[0]!.fields);
  for (const k of mapped) expect(registered.has(k)).toBe(true);
  for (const d of scan.manifest.derive) {
    expect(mapped).toContain(d.from_key);
    expect(d.via).toBe("contains");
    expect(d.to_kind).toBe("roof_scan");
    expect(d.rule).toBe("sole");
  }
});

test("the shipped scan file is empty: a deployment keeps its own", () => {
  const fc = JSON.parse(readFileSync(join(ROOT, "packs/roof-scan/data/roofs.geojson"), "utf8"));
  expect(fc.features).toEqual([]);
});
