// A building's year reaches every level of the published town (street, middle and rough files) and the page's
// version table, on an invented town. No browser, no database.
import { expect, test } from "bun:test";
import {
  decodeBinary,
  packStanding,
  STANDING_BUILDING,
  STANDING_DOUBT_SHIFT,
  STANDING_DOUBT_UNTIL_NOW,
  STANDING_YEAR_BASE,
  STANDING_YEAR_MASK,
  standingFrom,
  standingIn,
} from "@opentown/contracts";
import * as THREE from "three";
import { compilePyramid, numericIds, type PyramidFeature } from "../../core/src/publish/lod";
import { shownInYear, TIME_FILTER_GLSL, WAVE_FULL } from "../src/render/time-texture";
import { tileMeshOf, VersionTable } from "../src/streaming/tiles";

const house = (id: string, e: number, flags: number | undefined): PyramidFeature => ({
  id,
  cls: "building",
  states: [
    {
      born_seq: 0,
      parts: [
        [
          [e, 10],
          [e + 8, 10],
          [e + 8, 20],
          [e, 20],
        ],
      ],
      z: 20,
      top: 26,
      ...(flags !== undefined ? { flags } : {}),
    },
  ],
});
const road: PyramidFeature = {
  id: "lane",
  cls: "road",
  states: [
    {
      born_seq: 0,
      parts: [
        [
          [0, 0],
          [60, 0],
        ],
      ],
      z: 20,
    },
  ],
};
const standing = (year: number | null) =>
  packStanding(standingFrom(year ? { year, estimated: false } : null, null));
const features = [
  house("early", 0, standing(1949)),
  house("late", 12, standing(1951)),
  house("undated", 24, standing(null)),
  road,
];
const ids = numericIds(features.map((f) => f.id));
const blobs = compilePyramid({
  features,
  groundAt: () => 20,
  ids,
  epochStarts: [],
  past: [],
  lineage: [],
});
const nameOf = new Map([...ids].map(([k, v]) => [v, k]));

/** What the year 1950 does to each feature of a file, by name: drawn, and drawn lighter. */
function in1950(bytes: Uint8Array) {
  const blob = decodeBinary(bytes);
  const out: Record<string, { drawn: boolean; light: boolean }> = {};
  for (const v of blob.versions)
    out[nameOf.get(blob.features[v.geom_idx]!.entity_id)!] = standingIn(v.flags, 1950, 2027);
  return out;
}

test("with the year at 1950, a building of 1949 is drawn and one of 1951 is not, at every level; one with no year is drawn lighter", () => {
  for (const role of ["lod0", "lod1", "lod2"] as const) {
    const files = blobs.filter((b) => b.role === role);
    expect(files.length).toBeGreaterThan(0);
    const seen = Object.assign({}, ...files.map((b) => in1950(b.bytes)));
    expect(seen.early).toEqual({ drawn: true, light: false });
    expect(seen.late).toEqual({ drawn: false, light: false });
    expect(seen.undated).toEqual({ drawn: true, light: true });
    // Roads stay as they are: the year never moves them.
    if (seen.lane) expect(seen.lane).toEqual({ drawn: true, light: false });
  }
});

test("the page's version table keeps the year bits of each row, and the shader's rule agrees with the published one", () => {
  const versions = new VersionTable();
  const file = blobs.find((b) => b.role === "lod0" && b.entities.includes("early"))!;
  tileMeshOf(file.bytes, { material: () => new THREE.MeshBasicMaterial(), versions });
  // Every row carries its building's bits in the flags the shader reads, and the shader's rule is the published one.
  for (const row of versions.rows)
    for (const year of [1900, 1949, 1950, 1951, 2026])
      expect(shownInYear(row.flags, WAVE_FULL, year)).toBe(standingIn(row.flags >>> 16, year, 2027).drawn);
  const early = versions.rows.find(
    (r) => r.flags >>> 16 !== 0 && standingIn(r.flags >>> 16, 1948, 2027).drawn === false,
  );
  expect(early).toBeDefined();
  // A building of a year rises with a wave offset of its own, so the new ones come in part by part.
  expect(shownInYear(early!.flags, early!.wave, 0)).toBe(true);
  expect(shownInYear(early!.flags, early!.wave, 1949, WAVE_FULL)).toBe(true);
  expect(shownInYear(early!.flags, WAVE_FULL, 1949, 0)).toBe(false);
});

test("the shader is built from the same bit layout and year rules as the published rows", () => {
  // The shader cannot run here: its text is checked for the constants and the current-year rule of `standingIn`.
  for (const bit of [
    STANDING_BUILDING,
    STANDING_YEAR_MASK,
    STANDING_YEAR_BASE,
    STANDING_DOUBT_SHIFT,
    STANDING_DOUBT_UNTIL_NOW,
  ])
    expect(TIME_FILTER_GLSL).toContain(`${bit}u`);
  expect(TIME_FILTER_GLSL).toContain("uYear >= uYearNow");
});
