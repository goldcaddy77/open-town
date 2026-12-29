import { expect, test } from "bun:test";
import { House, Part } from "@opentown/contracts";
import { buildHouse } from "../src/house/build";
import { partEstimated, partSentence, partTitle } from "../src/house/words";

const win = {
  kind: "window",
  id: "front.w1",
  side: "front",
  u: 1,
  v: 0.5,
  w: 1,
  h: 1.2,
  type: "double_hung",
};
const house = (p: unknown[], extra: object = {}, as_of?: string) => ({
  v: 1,
  homes: [{ home: "a", plan: "p1", mirror: false, fit: "good", ...extra }],
  parts: [
    {
      home: "a",
      part: { ...win, units: 1, trim: true, sill: true, shutters: false, finish: "trim" },
      p,
      as_of,
    },
  ],
  issues: [],
});
const say = (p: unknown[], extra?: object, as_of?: string) => {
  const h = House.parse(house(p, extra, as_of));
  const e = h.parts[0]!;
  return partSentence({ p: e.p, as_of: e.as_of, mirror_assumed: h.homes[0]!.mirror_assumed });
};

test("each origin and method has its sentence", () => {
  expect(say(["observed_photo", "high", "photo", "own"], {}, "2026-12-20")).toBe(
    "Checked against a photo, 20 Dec 2026",
  );
  expect(say(["observed_photo", "high", "photo", "own"])).toBe("Checked against a photo");
  expect(say(["seen", "high", "visit", "own"])).toBe("Seen on site");
  expect(say(["seen", "high", "plan", "plan"])).toBe("From the shared plan, not yet checked on this home");
  expect(say(["estimated", "low", null, "own"])).toBe("Estimated");
  expect(say(["estimated", "low", null, "plan"])).toBe("Estimated");
  expect(say(["estimated", "low", null, "plan"], { mirror: true, mirror_assumed: true })).toBe(
    "Estimated: assumed to be the mirror image of its plan",
  );
});

test("every own method has its plain word, and the title names the kind and side", () => {
  const words = {
    surveyed: "Surveyed",
    measured: "Measured",
    recorded: "Recorded",
    reported: "Reported",
    derived: "From linked records",
  };
  for (const [m, w] of Object.entries(words)) expect(say([m, "high", "src", "own"])).toBe(w);
  expect(partTitle(Part.parse(win))).toBe("Window, front");
  expect(
    partTitle(Part.parse({ kind: "garage_door", id: "g", side: "front", u: 1, v: 0, w: 2, h: 2, panels: 4 })),
  ).toBe("Garage door, front");
});

test("a position that is only recorded is not called estimated", () => {
  expect(say(["seen", "high", "visit", "own", "recorded"])).toBe("Seen on site");
  expect(partEstimated({ p: ["seen", "high", null, "own", "recorded"] })).toBe(false);
});

test("a weaker position is said after the sentence", () => {
  expect(say(["seen", "high", "visit", "own", "estimated"])).toBe("Seen on site, position estimated");
  expect(say(["estimated", "low", null, "own", "estimated"])).toBe("Estimated");
});

test("an estimated part never reads as anything but estimated", () => {
  for (const origin of ["own", "plan"] as const)
    for (const mirror_assumed of [true, false]) {
      const s = say(["estimated", "high", "src", origin], { mirror_assumed });
      expect(s.startsWith("Estimated")).toBe(true);
      expect(s).not.toMatch(/shared plan, not yet|Seen|Checked against|Measured|Surveyed|Recorded/);
    }
  expect(partEstimated({ p: ["seen", "high", null, "own", "estimated"] })).toBe(true);
  expect(partEstimated({ p: ["seen", "high", null, "own"] })).toBe(false);
});

test("the built house hands back the part under each triangle", () => {
  const ring: [number, number][] = [
    [0, 0],
    [10, 0],
    [10, 8],
    [0, 8],
    [0, 0],
  ];
  const built = buildHouse({
    ring,
    bearing_deg: 0,
    house: house(["seen", "high", "visit", "own"]),
    wall_height_m: 6,
    foundation_m: 0.5,
  });
  expect(built).not.toBeNull();
  expect(built!.drawn.map((d) => d.part.id)).toEqual(["front.w1"]);
  expect(built!.mesh.tags.length).toBe(built!.mesh.size);
  expect(built!.mesh.tags.some((t) => t === 0)).toBe(true);
  expect(partSentence(built!.drawn[0]!.how)).toBe("Seen on site");
});
