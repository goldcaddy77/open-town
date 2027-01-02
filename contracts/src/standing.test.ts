// The year a building starts to stand: what its version row carries, which row wins, and the words of the captions.
import { expect, test } from "bun:test";
import {
  addedCaption,
  countsIn,
  packStanding,
  standingFrom,
  standingIn,
  stepCaption,
  stepCaptions,
  tallyBuildingYears,
  unpackStanding,
  yearCaption,
} from "./standing";

const NOW = 2027;
const built = (year: number, estimated = false) => standingFrom({ year, estimated }, null);
const window = (from: number, to: number) => standingFrom({ year: 1990, estimated: false }, { from, to });

test("a building of 1949 is drawn in 1950 and one of 1951 is not; one with no year is drawn, lighter, before today", () => {
  expect(standingIn(packStanding(built(1949)), 1950, NOW)).toEqual({ drawn: true, light: false });
  expect(standingIn(packStanding(built(1951)), 1950, NOW)).toEqual({ drawn: false, light: false });
  // The year itself counts: a building stands from the year it starts.
  expect(standingIn(packStanding(built(1950)), 1950, NOW).drawn).toBe(true);
  const undated = packStanding(standingFrom(null, null));
  for (const y of [1600, 1950, 2026])
    expect(standingIn(undated, y, NOW)).toEqual({ drawn: true, light: true });
  // An estimated year starts the building there and draws it lighter until today.
  expect(standingIn(packStanding(built(1949, true)), 1950, NOW)).toEqual({ drawn: true, light: true });
  expect(standingIn(packStanding(built(1951, true)), 1950, NOW).drawn).toBe(false);
});

test("nothing is drawn lighter in the current year, when every building published stands", () => {
  const undated = packStanding(standingFrom(null, null));
  expect(standingIn(undated, NOW, NOW)).toEqual({ drawn: true, light: false });
  expect(standingIn(packStanding(built(1900, true)), NOW, NOW)).toEqual({ drawn: true, light: false });
  expect(standingIn(packStanding(built(1900, true)), NOW - 1, NOW).light).toBe(true);
});

test("a recorded window follows the window, not the building's own year, and stops being lighter after its last year", () => {
  const sure = window(1920, 1920);
  expect(sure).toEqual({ year: 1920, settledIn: 1920 });
  expect(standingIn(packStanding(sure), 1950, NOW)).toEqual({ drawn: true, light: false });
  expect(standingIn(packStanding(sure), 1919, NOW).drawn).toBe(false);
  // A window of several years starts at its first year and is lighter until its last has come.
  const wide = packStanding(window(1920, 1925));
  expect(standingIn(wide, 1919, NOW)).toEqual({ drawn: false, light: false });
  expect(standingIn(wide, 1920, NOW)).toEqual({ drawn: true, light: true });
  expect(standingIn(wide, 1924, NOW)).toEqual({ drawn: true, light: true });
  expect(standingIn(wide, 1925, NOW)).toEqual({ drawn: true, light: false });
  expect(standingIn(wide, 1990, NOW)).toEqual({ drawn: true, light: false });
  // A window too long for the bits is lighter for longer, never shorter.
  const long = unpackStanding(packStanding(window(1600, 1900)));
  expect(long.settledIn === null || long.settledIn >= 1900).toBe(true);
  // A window that cannot be read falls back to the year, and with neither there is none.
  expect(window(1930, 1920)).toEqual({ year: 1990, settledIn: 1990 });
  expect(standingFrom({ year: "old", estimated: false }, null)).toEqual({ year: null, settledIn: null });
  expect(standingFrom({ year: 1990.5, estimated: false }, null).year).toBeNull();
  expect(standingFrom({ year: 12, estimated: false }, null).year).toBeNull();
});

test("a row that is not a building is never moved by the year, and the bits round-trip", () => {
  expect(standingIn(0, 1500, NOW)).toEqual({ drawn: true, light: false });
  for (const year of [1000, 1650, 2026, 3046])
    expect(unpackStanding(packStanding(built(year, true)))).toEqual({
      building: true,
      year,
      settledIn: null,
    });
  expect(unpackStanding(packStanding(window(1920, 1925)))).toEqual({
    building: true,
    year: 1920,
    settledIn: 1925,
  });
  expect(packStanding(built(2026)) <= 0xffff).toBe(true);
});

test("the caption counts the buildings, says how many are drawn lighter, and says once what stays as it is", () => {
  const t = tallyBuildingYears([
    built(1900),
    built(1924),
    built(1924, true),
    window(1920, 1925),
    built(1930),
    standingFrom(null, null),
  ]);
  expect(t).toEqual({
    total: 6,
    undated: 1,
    years: [
      [1900, 1],
      [1920, 1],
      [1924, 2],
      [1930, 1],
    ],
    doubtful: [
      [1920, 1925, 1],
      [1924, 0, 1],
    ],
  });
  expect(countsIn(t, 1924, NOW)).toEqual({ standing: 4, total: 6, light: 3, uncounted: 1 });
  expect(countsIn(t, 1926, NOW)).toEqual({ standing: 4, total: 6, light: 2, uncounted: 1 });
  expect(countsIn(t, 1800, NOW)).toEqual({ standing: 0, total: 6, light: 1, uncounted: 1 });
  const said = yearCaption(t, 1924, NOW);
  expect(said).toBe(
    "1924. 4 of 6 buildings stand. 3 buildings are drawn lighter because their years are estimated or not known. 1 building with no year is drawn but not counted. Roads, land, trees and poles stay as they are today.",
  );
  expect(said.split("Roads, land, trees and poles").length).toBe(2);
  expect(yearCaption(tallyBuildingYears([built(1900)]), 1900, NOW)).toBe(
    "1900. 1 of 1 building stands. Roads, land, trees and poles stay as they are today.",
  );
});

test("in the current year every building stands, none is lighter, and none is left uncounted", () => {
  const two = [window(1920, 1925), standingFrom(null, null)];
  expect(yearCaption(tallyBuildingYears(two), NOW, NOW)).toBe(
    "2027. 2 of 2 buildings stand. Roads, land, trees and poles stay as they are today.",
  );
  expect(standingIn(packStanding(two[0]!), 1990, NOW).light).toBe(false);
  expect(standingIn(packStanding(two[1]!), NOW, NOW).light).toBe(false);
});

test("a step says what it added in plain words, and a step with nothing to see has no caption", () => {
  expect(addedCaption([{ kind: "tree", count: 14469 }])).toBe("Added 14,469 trees");
  expect(addedCaption([{ kind: "tree", count: 1 }])).toBe("Added 1 tree");
  expect(
    addedCaption([
      { kind: "tree", count: 2 },
      { kind: "building", count: 3 },
      { kind: "pole", count: 4 },
    ]),
  ).toBe("Added 3 buildings, 4 poles and 2 trees");
  // Parcels, addresses and empty counts cannot be seen in the town.
  expect(addedCaption([{ kind: "parcel", count: 9000 }])).toBeNull();
  expect(addedCaption([{ kind: "tree", count: 0 }])).toBeNull();
  expect(stepCaption("pack_ingest", [{ kind: "address", count: 5 }])).toBeNull();
  expect(stepCaption("estimator_update", [])).toBeNull();
  expect(stepCaption("era_upgrade", [])).toBe("Improved how the town looks");
});

test("a release that changes nothing, and the links of a load, add no step of their own", () => {
  // One pack version made 18,480 buildings; then its links; then three releases that leave the look as it was.
  const added = new Map([["pv", [{ kind: "building", count: 18480 }]]]);
  const step = (kind: string, era_level: number, pack_version_id: string | null) => ({
    kind,
    era_level,
    pack_version_id,
  });
  expect(
    stepCaptions(
      [
        step("pack_ingest", 1, "pv"),
        step("pack_ingest", 1, "pv"),
        step("era_upgrade", 1, null),
        step("era_upgrade", 1, null),
        step("era_upgrade", 1, null),
      ],
      added,
    ),
  ).toEqual(["Added 18,480 buildings", null, null, null, null]);
  // A release that raises the look does say so, once.
  expect(
    stepCaptions(
      [step("era_upgrade", 1, null), step("era_upgrade", 2, null), step("era_upgrade", 2, null)],
      added,
    ),
  ).toEqual([null, "Improved how the town looks", null]);
  expect(stepCaptions([], added)).toEqual([]);
});
