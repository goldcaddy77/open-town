// The year a building starts to stand: what its version row carries, which row wins, and the words of the captions.
import { expect, test } from "bun:test";
import {
  addedCaption,
  countsIn,
  packStanding,
  standingFrom,
  standingIn,
  stepCaption,
  tallyBuildingYears,
  unpackStanding,
  yearCaption,
} from "./standing";

const built = (year: number, estimated = false) => standingFrom({ year, estimated }, null);

test("a building of 1949 is drawn in 1950 and one of 1951 is not; one with no year is drawn, lighter, in every year", () => {
  expect(standingIn(packStanding(built(1949)), 1950)).toEqual({ drawn: true, light: false });
  expect(standingIn(packStanding(built(1951)), 1950)).toEqual({ drawn: false, light: false });
  // The year itself counts: a building stands from the year it starts.
  expect(standingIn(packStanding(built(1950)), 1950).drawn).toBe(true);
  const undated = packStanding(standingFrom(null, null));
  for (const y of [1600, 1950, 2026]) expect(standingIn(undated, y)).toEqual({ drawn: true, light: true });
  // An estimated year starts the building there and draws it lighter wherever it is drawn.
  expect(standingIn(packStanding(built(1949, true)), 1950)).toEqual({ drawn: true, light: true });
  expect(standingIn(packStanding(built(1951, true)), 1950).drawn).toBe(false);
});

test("a recorded window follows the window, not the building's own year", () => {
  const sure = standingFrom({ year: 1990, estimated: false }, { from: 1920, to: 1920 });
  expect(sure).toEqual({ year: 1920, estimated: false });
  expect(standingIn(packStanding(sure), 1950).drawn).toBe(true);
  // A window of several years is an estimate that starts at its first year.
  expect(standingFrom({ year: 1990, estimated: false }, { from: 1920, to: 1925 })).toEqual({
    year: 1920,
    estimated: true,
  });
  // A window that cannot be read falls back to the year, and with neither there is none.
  expect(standingFrom({ year: 1990, estimated: false }, { from: 1930, to: 1920 })).toEqual({
    year: 1990,
    estimated: false,
  });
  expect(standingFrom({ year: "old", estimated: false }, null)).toEqual({ year: null, estimated: false });
  expect(standingFrom({ year: 1990.5, estimated: false }, null).year).toBeNull();
  expect(standingFrom({ year: 12, estimated: false }, null).year).toBeNull();
});

test("a row that is not a building is never moved by the year, and the bits round-trip", () => {
  expect(standingIn(0, 1500)).toEqual({ drawn: true, light: false });
  for (const year of [1000, 1650, 2026, 5094])
    expect(unpackStanding(packStanding(built(year, true)))).toEqual({
      building: true,
      year,
      estimated: true,
    });
  expect(packStanding(built(2026)) <= 0xffff).toBe(true);
});

test("the caption counts the buildings, says how many are drawn lighter, and says once what stays as it is", () => {
  const t = tallyBuildingYears([
    built(1900),
    built(1924),
    built(1924, true),
    built(1930),
    standingFrom(null, null),
  ]);
  expect(t).toEqual({
    total: 5,
    undated: 1,
    years: [
      [1900, 1, 0],
      [1924, 1, 1],
      [1930, 1, 0],
    ],
  });
  expect(countsIn(t, 1924)).toEqual({ standing: 3, total: 5, light: 2 });
  expect(countsIn(t, 1800)).toEqual({ standing: 0, total: 5, light: 1 });
  const said = yearCaption(t, 1924);
  expect(said).toBe(
    "1924. 3 of 5 buildings stand. 2 buildings are drawn lighter because their years are estimated or not known. Roads, land, trees and poles stay as they are today.",
  );
  expect(said.split("Roads, land, trees and poles").length).toBe(2);
  expect(yearCaption(tallyBuildingYears([built(1900)]), 1900)).toBe(
    "1900. 1 of 1 building stands. Roads, land, trees and poles stay as they are today.",
  );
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
