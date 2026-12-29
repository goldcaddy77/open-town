import { expect, test } from "bun:test";
import type { DeriveRule } from "@opentown/contracts";
import { applyDerive, cornerBuildings } from "../src/resolve";
import { joinLabels } from "../src/resolve/join";
import type { Winner } from "../src/resolve/pick";

test("two address points in one building read as the town writes a two-family", () => {
  expect(joinLabels(["45 BIRCH LANE", "43 BIRCH LANE"])).toBe("43-45 BIRCH LANE");
  expect(joinLabels(["22-24 BIRCH LANE"])).toBe("22-24 BIRCH LANE");
  expect(joinLabels(["4 ELM CT", "6 ELM CT", "5 ELM CT"])).toBe("4, 5, 6 ELM CT");
  expect(joinLabels(["8 ASH ST", "112 OAK ST"])).toBe("8 ASH ST & 112 OAK ST");
  expect(joinLabels(["9 BIRCH LANE", "9 BIRCH LANE"])).toBe("9 BIRCH LANE");
});

// A corner building holds address points on two streets; its title joins only the faced street's.
const win = (value: unknown, source_key = "s"): Winner => ({
  id: "",
  value,
  method: "recorded",
  confidence: "medium",
  precedence: 0,
  as_of: null,
  source_key,
  disputed: false,
});
const point = (label: string, street: string) =>
  new Map([
    ["address.label", win(label)],
    ["address.street", win(street)],
  ]);
const rule: DeriveRule = {
  entity_kind: "building",
  key: "address.label",
  via: "contains",
  from_key: "address.label",
  rule: "join_distinct",
  strength: "source",
};
const corner = () => {
  const kinds = new Map([
    ["b1", "building"],
    ["p1", "address"],
    ["p2", "address"],
    ["p3", "address"],
  ]);
  const links = ["p1", "p2", "p3"].map((to) => ({ from: "b1", to, rel: "contains" }));
  const base = new Map([
    ["p1", point("18 FIR ROAD", "FIR ROAD")],
    ["p2", point("20 FIR ROAD", "Fir  Road")],
    ["p3", point("24 PINE STREET", "PINE STREET")],
  ]);
  return { kinds, links, base };
};

test("a corner building joins only the address points on the street it faces", () => {
  const { kinds, links, base } = corner();
  expect(cornerBuildings([rule], kinds, links, base)).toEqual(["b1"]);
  const faced = applyDerive([rule], kinds, links, base, new Map([["b1", "FIR ROAD"]]));
  expect(faced.map((d) => d.value)).toEqual(["18-20 FIR ROAD"]);
  // Facing the other street, the title is that street's single point.
  const other = applyDerive([rule], kinds, links, base, new Map([["b1", "PINE STREET"]]));
  expect(other.map((d) => d.value)).toEqual(["24 PINE STREET"]);
});

test("with no street known, or none of the points on it, every point is joined as before", () => {
  const { kinds, links, base } = corner();
  expect(applyDerive([rule], kinds, links, base)[0]!.value).toBe(
    "18 FIR ROAD & 20 FIR ROAD & 24 PINE STREET",
  );
  const elsewhere = applyDerive([rule], kinds, links, base, new Map([["b1", "OAK LANE"]]));
  expect(elsewhere[0]!.value).toBe("18 FIR ROAD & 20 FIR ROAD & 24 PINE STREET");
  // A building whose points share one street is no corner.
  base.delete("p3");
  expect(cornerBuildings([rule], kinds, links, base)).toEqual([]);
});

// A card describes one home: a building takes its counts only from its one card.
const sole = (key: string, from: string): DeriveRule => ({
  entity_kind: "building",
  key,
  via: "contains",
  from_key: from,
  rule: "sole",
  strength: "source",
  to_kind: "card",
});
const SOLE_RULES = [
  sole("stories", "home.storeys"),
  sole("basement.garages", "home.garages"),
  sole("building.living_units", "home.living_units"),
];
const card = (storeys: number, garages: number, units: number) =>
  new Map([
    ["home.storeys", win(storeys)],
    ["home.garages", win(garages)],
    ["home.living_units", win(units)],
  ]);

test("a building with one card takes the card's storeys, garages and living units", () => {
  const kinds = new Map([
    ["b1", "building"],
    ["c1", "card"],
  ]);
  const links = [{ from: "b1", to: "c1", rel: "contains" }];
  const out = applyDerive(SOLE_RULES, kinds, links, new Map([["c1", card(2, 1, 1)]]));
  expect(Object.fromEntries(out.map((d) => [d.key, d.value]))).toEqual({
    stories: 2,
    "basement.garages": 1,
    "building.living_units": 1,
  });
  // As strong as the card, so it replaces an estimate.
  expect(out.every((d) => d.method === "recorded")).toBe(true);
});

test("a building with two cards of one storey each keeps its estimate, and takes no count", () => {
  const kinds = new Map([
    ["b1", "building"],
    ["c1", "card"],
    ["c2", "card"],
  ]);
  const links = ["c1", "c2"].map((to) => ({ from: "b1", to, rel: "contains" }));
  const base = new Map([
    ["c1", card(1, 1, 1)],
    ["c2", card(1, 1, 1)],
  ]);
  expect(applyDerive(SOLE_RULES, kinds, links, base)).toEqual([]);
  // A second card that has nothing to give still means the building is not one home.
  base.set("c2", new Map());
  expect(applyDerive(SOLE_RULES, kinds, links, base)).toEqual([]);
});

test("an address point in the building does not stop its one card from giving its counts", () => {
  const kinds = new Map([
    ["b1", "building"],
    ["a1", "address"],
    ["c1", "card"],
  ]);
  const links = ["a1", "c1"].map((to) => ({ from: "b1", to, rel: "contains" }));
  const out = applyDerive(SOLE_RULES, kinds, links, new Map([["c1", card(2, 1, 1)]]));
  expect(out.map((d) => d.key).sort()).toEqual(["basement.garages", "building.living_units", "stories"]);
});
