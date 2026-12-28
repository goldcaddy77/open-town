import { expect, test } from "bun:test";
import { type AddressPoint, estimateHomes, type HomesInput, splitNumbers } from "../src/estimators/homes";

// A 12 m wide house facing south (bearing 180) onto a street running east to west.
const ring: [number, number][] = [
  [-6, 5],
  [6, 5],
  [6, 15],
  [-6, 15],
  [-6, 5],
];
const pt = (label: string, e: number, n = 10): AddressPoint => ({
  number_label: label,
  number: Number.parseInt(label, 10),
  street: "BIRCH LANE",
  e,
  n,
});
const base = (over: Partial<HomesInput>): HomesInput => ({
  ring,
  front_bearing_deg: 180,
  storeys: 2,
  records: [],
  inside: [pt("22-24", 0)],
  neighbours: [pt("18", -30), pt("20", -15), pt("26", 15), pt("28", 30)],
  ...over,
});

test("house numbers split only when every part is a number", () => {
  expect(splitNumbers("22-24")).toEqual(["22", "24"]);
  expect(splitNumbers("10-10A")).toEqual(["10", "10A"]);
  expect(splitNumbers("7")).toEqual(["7"]);
  expect(splitNumbers("12 1/2")).toEqual(["12 1/2"]);
  expect(splitNumbers(null)).toEqual([]);
});

test("a side-by-side pair: one home per record, each on its own half, numbers rising with the street's", () => {
  const h = estimateHomes(
    base({
      records: [
        { number: "24", unit: null, storeys: 2, type: "Townhouse" },
        { number: "22", unit: null, storeys: 2, type: "Townhouse" },
      ],
    }),
  )!;
  expect(h.arrangement).toBe("side_by_side");
  expect(h.homes.map((x) => x.label)).toEqual(["22 BIRCH LANE", "24 BIRCH LANE"]);
  expect(h.homes.map((x) => x.storeys)).toEqual([2, 2]);
  expect(h.estimated).toContain("span");
  expect(h.estimated).not.toContain("number");
  // Facing south (180), the front runs along 270, 90 degrees clockwise from the facing.
  expect(h.axis_bearing_deg).toBe(270);
  // Numbers rise eastward, so along a westward axis 24 (east) comes first.
  expect(h.homes[1]!.span).toEqual([0, 0.5]);
  expect(h.homes[0]!.span).toEqual([0.5, 1]);
});

test("the sides flip when the neighbours' numbers run the other way", () => {
  const h = estimateHomes(base({ neighbours: [pt("28", -30), pt("26", -15), pt("20", 15)] }))!;
  expect(h.homes[0]!.number).toBe("22");
  expect(h.homes[0]!.span).toEqual([0, 0.5]);
});

test("one record for a two-family range splits into two homes, the split marked estimated", () => {
  const h = estimateHomes(
    base({
      inside: [pt("1-3", 0)],
      records: [{ number: "1-3", unit: null, storeys: 2, type: "Two family" }],
    }),
  )!;
  expect(h.homes.map((x) => x.number)).toEqual(["1", "3"]);
  expect(h.homes.every((x) => x.storeys === null)).toBe(true);
  expect(h.estimated).toContain("number");
});

test("flats one above the other, by storeys or by one shared number, have no sides", () => {
  const flats = estimateHomes(
    base({
      inside: [pt("5-7", 0)],
      records: [
        { number: "5-7", unit: "5", storeys: 1, type: "Flat" },
        { number: "5-7", unit: "7", storeys: 1, type: "Flat" },
      ],
    }),
  )!;
  expect(flats.arrangement).toBe("stacked");
  expect(flats.homes.map((x) => x.number)).toEqual(["5", "7"]);
  expect(flats.homes.every((x) => x.span === null)).toBe(true);
  const suffix = estimateHomes(base({ inside: [pt("10-10A", 0)] }))!;
  expect(suffix.arrangement).toBe("stacked");
  expect(suffix.homes.map((x) => x.number)).toEqual(["10", "10A"]);
});

test("a single house is one home with nothing estimated; a building with no address point has none", () => {
  const one = estimateHomes(
    base({ inside: [pt("9", 0)], records: [{ number: "9", unit: null, storeys: 2, type: "Detached" }] }),
  )!;
  expect(one.arrangement).toBe("single");
  expect(one.homes).toEqual([
    { number: "9", unit: null, label: "9 BIRCH LANE", storeys: 2, type: "Detached", span: null },
  ]);
  expect(one.estimated).toEqual([]);
  expect(estimateHomes(base({ inside: [] }))).toBeNull();
});

test("records of another house on the same lot are not this building's homes", () => {
  const h = estimateHomes(
    base({
      inside: [pt("9", 0)],
      records: [
        { number: "9", unit: null, storeys: 2, type: "Detached" },
        { number: "9R", unit: null, storeys: 1, type: "Cottage" },
      ],
    }),
  )!;
  expect(h.homes.map((x) => x.number)).toEqual(["9"]);
});

test("units named by their own house numbers are those homes, even when the address point differs", () => {
  // The address point says "15-15A"; the records say units 15 and 17 of "15-17".
  const h = estimateHomes(
    base({
      inside: [pt("15-15A", 0)],
      records: [
        { number: "15-17", unit: "15", storeys: 2, type: "Townhouse" },
        { number: "15-17", unit: "17", storeys: 2, type: "Townhouse" },
      ],
    }),
  )!;
  expect(h.homes.map((x) => [x.number, x.unit])).toEqual([
    ["15", null],
    ["17", null],
  ]);
  expect(h.arrangement).toBe("side_by_side");
});
