// The property type picks a storefront, school, apartment or house look; an unknown type keeps the house palette.
import { expect, test } from "bun:test";
import { lookOfType, palettePick } from "../src/estimators";
import { lookOf } from "../src/publish/look";

const house = { wall_material: "wood", wall_color: "#e9e4d8", trim_color: "#ffffff", roof_color: "#111111" };
const shop = { wall_material: "brick", wall_color: "#ffffff", trim_color: "#222222", roof_color: "#333333" };
const settings = {
  "estimate.palette": [house],
  "estimate.look_by_type": { Retail: "storefront", school: "school", Odd: "castle" },
  "estimate.palette_by_look": { storefront: [shop] },
};

test("a mapped property type gives its look, ignoring case and space", () => {
  expect(lookOfType(settings, " RETAIL ")).toBe("storefront");
  expect(lookOfType(settings, "school")).toBe("school");
});

test("an unknown, missing or non-string type, or a look nobody defined, gives no look", () => {
  for (const t of ["Warehouse", "Odd", "", null, undefined, 7]) expect(lookOfType(settings, t)).toBeNull();
});

test("a storefront draws from its own swatches; types without swatches or an unknown type keep the house pick", () => {
  expect(palettePick(settings, "k", null, "Retail")["wall.material"]).toBe("brick");
  expect(palettePick(settings, "k", null, "school")["wall.material"]).toBe("wood");
  expect(palettePick(settings, "k", null, "Warehouse")).toEqual(palettePick(settings, "k", null));
  expect(palettePick(settings, "k", null)["wall.material"]).toBe("wood");
});

test("the rough file's look takes the type's colours and says it is a guess", () => {
  const l = lookOf({ "building.style": "Retail" }, "k", settings, undefined, undefined);
  expect(l.guessed).toBe(true);
  expect(l.roofColor).not.toEqual(lookOf({}, "k", settings, undefined, undefined).roofColor);
});

// The shipped pack, not a toy: every look the pack names has a real brick colour, never the legacy white.
const pack = (await Bun.file(new URL("../../packs/core/pack.json", import.meta.url)).json()) as {
  settings: Record<string, unknown>;
};

test("the shipped pack's types give brick looks in a clay colour, marked as a guess", () => {
  for (const type of ["Retail", "School", "multi-family"]) {
    const l = lookOf({ "building.style": type }, "s1", pack.settings, undefined, undefined);
    expect(l.guessed).toBe(true);
    expect(l.wall).not.toEqual([255, 255, 255]);
  }
  const school = lookOf({ "building.style": "school" }, "s1", pack.settings, undefined, undefined);
  expect(school.wall[0]).toBeGreaterThan(school.wall[2]);
});

test("a mapped type with recorded colours keeps them and is not a guess", () => {
  const l = lookOf(
    { "building.style": "school", "wall.color": "#112233", "roof.color": "#445566" },
    "s1",
    pack.settings,
    undefined,
    undefined,
  );
  expect(l.guessed).toBe(false);
  expect(l.wall).toEqual([0x11, 0x22, 0x33]);
});
