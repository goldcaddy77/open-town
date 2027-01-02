import { expect, test } from "bun:test";
import { createUsage, usageMarked } from "./usage";

const setup = (silent = false) => {
  const got: { type: string; detail: unknown }[] = [];
  const clock = { now: 0 };
  const usage = createUsage({
    target: {
      dispatchEvent: (e) => {
        got.push({ type: e.type, detail: (e as CustomEvent).detail });
        return true;
      },
    },
    nowMs: () => clock.now,
    silent,
  });
  return {
    got,
    usage,
    at: (ms: number) => {
      clock.now = ms;
    },
  };
};

test("town_loaded goes out once with whole seconds to load", () => {
  const s = setup();
  s.at(2600);
  s.usage.townLoaded();
  s.usage.townLoaded();
  expect(s.got).toEqual([
    { type: "opentown:usage", detail: { name: "town_loaded", props: { seconds_to_load: 3 } } },
  ]);
});

test("first_walk goes out once, after the load, with whole seconds since load", () => {
  const s = setup();
  s.usage.firstWalk();
  expect(s.got).toEqual([]);
  s.at(1000);
  s.usage.townLoaded();
  s.at(5200);
  s.usage.firstWalk();
  s.at(9000);
  s.usage.firstWalk();
  expect(s.got.slice(1)).toEqual([
    { type: "opentown:usage", detail: { name: "first_walk", props: { seconds_since_load: 4 } } },
  ]);
});

test("building_opened goes out each time and counts, carrying no address or id", () => {
  const s = setup();
  s.usage.buildingOpened();
  s.usage.buildingOpened();
  s.usage.buildingOpened();
  expect(s.got.map((g) => g.detail)).toEqual([
    { name: "building_opened", props: { buildings_opened: 1 } },
    { name: "building_opened", props: { buildings_opened: 2 } },
    { name: "building_opened", props: { buildings_opened: 3 } },
  ]);
  for (const g of s.got)
    for (const v of Object.values((g.detail as { props: object }).props)) expect(typeof v).toBe("number");
});

test("credits_opened goes out each time with no properties", () => {
  const s = setup();
  s.usage.creditsOpened();
  s.usage.creditsOpened();
  expect(s.got.map((g) => g.detail)).toEqual([
    { name: "credits_opened", props: {} },
    { name: "credits_opened", props: {} },
  ]);
});

test("in the picture mode nothing is dispatched", () => {
  const s = setup(true);
  s.usage.townLoaded();
  s.usage.firstWalk();
  s.usage.buildingOpened();
  s.usage.creditsOpened();
  expect(s.got).toEqual([]);
});

test("the anonymous-visits line shows with the mark and not without it, read each time", () => {
  const root = { dataset: {} as DOMStringMap };
  expect(usageMarked(root)).toBe(false);
  root.dataset.usage = "on";
  expect(usageMarked(root)).toBe(true);
  root.dataset.usage = "off";
  expect(usageMarked(root)).toBe(false);
});
