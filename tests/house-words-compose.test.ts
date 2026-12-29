import { expect, test } from "bun:test";
import { Part } from "@opentown/contracts";
import { composeBuilding, partHash } from "../core/src/compose/house";
import { partSentence } from "../engine/src/house/words";

const win = {
  kind: "window",
  id: "front.w1",
  side: "front",
  u: 3.5,
  v: 0.9,
  w: 1.2,
  h: 1.3,
  type: "double_hung",
};
const ev = { method: "seen", confidence: "high" } as const;
const frames = {
  a: { u0_m: 0, width_m: 6, first_floor_m: 0.5, exposed: ["front", "right", "back", "left"] as never },
};
const claim = (value: Record<string, unknown>, method: string, as_of: string | null) => ({
  id: "c",
  value,
  method: method as never,
  confidence: "high" as const,
  precedence: 100,
  as_of,
  source_key: null,
  origin: "own" as const,
});
const plans = {
  p: {
    size: { scope: "home" as const, width_m: 6, depth_m: 10 },
    claims: [claim({ "front.w1": win }, "seen", null)],
  },
};
const box = { width_m: 6, depth_m: 10 };
const say = (own: ReturnType<typeof claim>[], mirrors: Record<string, unknown>) => {
  const h = composeBuilding(own, plans, { a: { plan: "p", ...ev } }, mirrors as never, frames, box);
  const e = h.parts.find((x) => x.part.id === "front.w1")!;
  return partSentence({ p: e.p, as_of: e.as_of, mirror_assumed: h.homes[0]!.mirror_assumed });
};

test("composed provenance reads as the right sentence", () => {
  const agrees = { "a/front.w1": { agrees: partHash(Part.parse(win)) } };
  expect(say([], { a: { mirror: false, ...ev } })).toBe("From the shared plan, not yet checked on this home");
  expect(say([claim(agrees, "observed_photo", "2026-12-20")], { a: { mirror: false, ...ev } })).toBe(
    "Checked against a photo, 20 Dec 2026",
  );
  expect(say([claim(agrees, "seen", null)], {})).toBe("Seen on site");
  expect(say([], { a: { mirror: true, method: "estimated", confidence: "low" } })).toBe(
    "Estimated: assumed to be the mirror image of its plan",
  );
});
