import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { type HomeFrame, HouseFile, Part } from "@opentown/contracts";
import { elevationSvg } from "../src/compose/elevation";
import {
  checkPlanVersion,
  composeBuilding,
  needsLooking,
  type PlanIn,
  partHash,
  planParts,
  promoteToPlan,
  routeFix,
} from "../src/compose/house";
import { run } from "../src/compose/house-cli";
import type { PartsClaimIn } from "../src/compose/merge";
import { confirmedDrops, confirmedDropsMessage } from "../src/publish/quality";

let n = 0;
const claim = (over: Partial<PartsClaimIn> & Pick<PartsClaimIn, "value">): PartsClaimIn => ({
  id: `c${++n}`,
  method: "seen",
  confidence: "high",
  precedence: 100,
  as_of: null,
  source_key: null,
  origin: "own",
  ...over,
});
const door = {
  kind: "door",
  id: "front.d1",
  side: "front",
  u: 1,
  v: 0,
  w: 1,
  h: 2.1,
  type: "panel",
  sidelights: "left",
};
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
const sideWin = {
  kind: "window",
  id: "left.w1",
  side: "left",
  u: 2,
  v: 0.9,
  w: 1,
  h: 1.3,
  type: "double_hung",
};
const plan = (parts: Record<string, unknown> = {}): PlanIn => ({
  size: { scope: "home", width_m: 6, depth_m: 10 },
  claims: [
    claim({ method: "seen", value: { "front.d1": door, "front.w1": win, "left.w1": sideWin, ...parts } }),
  ],
});
const frame = (
  u0_m: number,
  exposed: HomeFrame["exposed"] = ["front", "right", "back", "left"],
): HomeFrame => ({
  u0_m,
  width_m: 6,
  first_floor_m: 0.5,
  exposed,
});
const frames = { a: frame(0), b: frame(6), c: frame(12) };
const ev = { method: "seen", confidence: "high" } as const;
const refs = { a: { plan: "p", ...ev }, b: { plan: "p", ...ev }, c: { plan: "p", ...ev } };
const mirrors = { b: { mirror: true, ...ev } };
const box = {
  width_m: 18,
  depth_m: 10,
  finishes: { wall: { color: "#cfc6b4" }, trim: { color: "#ffffff" }, roof: { color: "#555555" } },
};
const own = [
  claim({ value: { "c/front.w1": { kind: "window", shutters: true }, "c/left.w1": null } }),
  claim({
    value: { "b/finish.wall": { kind: "finish", id: "finish.wall", role: "wall", color: "#8899aa" } },
  }),
];
const compose = (p: PlanIn, o = own) => composeBuilding(o, { p }, refs, mirrors, frames, box);
const find = (h: ReturnType<typeof compose>, home: string, id: string) =>
  h.parts.find((x) => x.home === home && x.part.id === id)?.part as Record<string, unknown> | undefined;

test("three copies of one plan compose to the expected parts", () => {
  const h = compose(plan());
  // plain copy: plan parts at the home's place in the building frame
  expect(find(h, "a", "front.w1")).toMatchObject({ u: 3.5, v: 0.9, shutters: false });
  expect(find(h, "a", "left.w1")).toMatchObject({ side: "left", u: 2 });
  // mirrored copy: u -> 6 - u - w, sides and sidelights swap, shifted by the home's box
  expect(find(h, "b", "front.w1")).toMatchObject({ u: 6 + (6 - 3.5 - 1.2) });
  expect(find(h, "b", "front.d1")).toMatchObject({ u: 6 + (6 - 1 - 1), sidelights: "right" });
  // ids are not renamed by a mirror; the side is
  expect(h.parts.find((x) => x.home === "b" && x.part.id === "left.w1")?.part).toMatchObject({
    side: "right",
  });
  // patched and removed copy
  expect(find(h, "c", "front.w1")).toMatchObject({ shutters: true, u: 12 + 3.5 });
  expect(find(h, "c", "left.w1")).toBeUndefined();
  expect(h.parts.find((x) => x.home === "a" && x.part.id === "front.w1")?.p[3]).toBe("plan");
  expect(h.homes.map((x) => [x.home, x.mirror, x.fit])).toEqual([
    ["a", false, "good"],
    ["b", true, "good"],
    ["c", false, "good"],
  ]);
});

test("changing the plan changes all three and flags the copy that had agreed", () => {
  const hash = partHash(Part.parse(win));
  const agreed = [claim({ value: { "a/front.w1": { agrees: hash } } }), ...own];
  const before = compose(plan(), agreed);
  expect(before.issues.filter((i) => i.code === "plan_changed_after_check")).toEqual([]);
  expect(before.homes[0]!.checked).toEqual(["front.w1"]);
  const after = compose(plan({ "front.w1": { ...win, type: "casement" } }), agreed);
  for (const home of ["a", "b", "c"])
    expect(find(after, home, "front.w1")).toMatchObject({ type: "casement" });
  expect(after.issues.filter((i) => i.code === "plan_changed_after_check").map((i) => i.home)).toEqual(["a"]);
  expect(after.homes[0]!.checked).toEqual([]);
});

test("an agrees from a claim that is not confirmed does not count", () => {
  const h = compose(plan(), [
    claim({ method: "estimated", value: { "a/front.w1": { agrees: partHash(Part.parse(win)) } } }),
  ]);
  expect(h.issues.map((i) => i.code)).toContain("agrees_not_confirmed");
  expect(h.homes[0]!.checked).toEqual([]);
});

test("a copy keeps its own wall colour, and unstated finishes come from today's values", () => {
  const h = compose(plan());
  expect(find(h, "b", "finish.wall")).toMatchObject({ color: "#8899aa" });
  expect(find(h, "a", "finish.wall")).toMatchObject({ color: "#cfc6b4" });
  expect(find(h, "a", "finish.trim")).toMatchObject({ color: "#ffffff" });
  expect(h.parts.find((x) => x.home === "a" && x.part.id === "finish.wall")?.p[0]).toBe("derived");
});

test("a finish on a plan is refused", () => {
  const p = plan({ "finish.wall": { kind: "finish", id: "finish.wall", role: "wall", color: "#000000" } });
  const h = compose(p);
  expect(h.issues.map((i) => i.code)).toContain("finish_on_plan");
  expect(find(h, "a", "finish.wall")).toMatchObject({ color: "#cfc6b4" });
  expect(checkPlanVersion(undefined, p).map((i) => i.code)).toEqual(["finish_on_plan"]);
});

test("two halves of a two-family with different entries stay different", () => {
  const f = { a: frame(0, ["front", "back", "left"]), b: frame(6, ["front", "back", "right"]) };
  const o = [
    claim({ value: { "a/front.d1": { ...door, u: 0.5 }, "b/front.d1": { ...door, u: 4, type: "slab" } } }),
  ];
  const h = composeBuilding(o, {}, {}, {}, f, { ...box, width_m: 12 });
  expect(find(h, "a", "front.d1")).toMatchObject({ u: 0.5, type: "panel" });
  expect(find(h, "b", "front.d1")).toMatchObject({ u: 10, type: "slab" });
  // no reference, no copying
  expect(h.parts.filter((x) => x.part.kind === "door")).toHaveLength(2);
  expect(h.homes.every((x) => x.plan === null)).toBe(true);
});

test("a part on a party wall is an issue and never drawn", () => {
  const f = { a: frame(0, ["front", "back", "left"]) };
  const o = [claim({ value: { "a/right.w1": { ...sideWin, id: "right.w1", side: "right" } } })];
  const h = composeBuilding(o, {}, {}, {}, f, { width_m: 18, depth_m: 10 });
  expect(h.parts).toEqual([]);
  expect(h.issues).toEqual([
    expect.objectContaining({ code: "part_on_party_wall", home: "a", id: "right.w1" }),
  ]);
  expect(elevationSvg(h, "right")).not.toContain("right.w1");
});

test("a claim naming a missing home, a missing plan or a poor fit raises an issue", () => {
  const f = { a: { ...frame(0), width_m: 7 } };
  const h = composeBuilding(
    [claim({ value: { "gone/front.w1": win } })],
    { p: plan() },
    { a: { plan: "p", ...ev }, z: { plan: "p", ...ev } },
    {},
    f,
    box,
  );
  expect(h.issues.map((i) => i.code).sort()).toEqual(["fit_poor", "unknown_home", "unknown_home"]);
  expect(h.homes[0]!.fit).toBe("poor");
  const m = composeBuilding([], {}, { a: { plan: "nope", ...ev } }, {}, f, box);
  expect(m.issues.map((i) => i.code)).toEqual(["unknown_plan"]);
});

test("with a reference and no mirror claim, every inherited part counts as a guess", () => {
  const h = composeBuilding([], { p: plan() }, { a: { plan: "p", ...ev } }, {}, { a: frame(0) }, box);
  expect(h.parts.find((x) => x.part.id === "front.w1")?.p[0]).toBe("estimated");
});

test("input order does not change the result", () => {
  const a = compose(plan());
  const b = composeBuilding([...own].reverse(), { p: plan() }, refs, mirrors, frames, box);
  expect(JSON.stringify(b.parts.map((x) => x.part))).toBe(JSON.stringify(a.parts.map((x) => x.part)));
});

test("a plan version may not drop an id", () => {
  const prev = plan();
  const next: PlanIn = { ...prev, claims: [claim({ value: { "front.d1": door, "left.w1": null } })] };
  expect(checkPlanVersion(prev, next)).toEqual([
    expect.objectContaining({ code: "plan_id_dropped", id: "front.w1" }),
  ]);
  expect(checkPlanVersion(prev, plan())).toEqual([]);
});

test("SVG snapshots match", () => {
  const h = compose(plan());
  for (const side of ["front", "left", "right"] as const) {
    const file = resolve(import.meta.dir, "golden", `house-${side}.svg`);
    const svg = elevationSvg(h, side);
    if (process.env.UPDATE_GOLDEN || !existsSync(file)) writeFileSync(file, svg);
    expect(svg).toBe(readFileSync(file, "utf8"));
  }
});

test("the CLI composes, checks and draws a file", async () => {
  const { run } = await import("../src/compose/house-cli");
  const { writeFileSync, mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(resolve(tmpdir(), "house-"));
  const file = resolve(dir, "b.json");
  writeFileSync(
    file,
    JSON.stringify({
      box: { width_m: 6, depth_m: 10 },
      frames: { a: frame(0) },
      own: [claim({ value: { "a/front.w1": win } })],
    }),
  );
  expect(JSON.parse(run("compose", [file]).out).parts).toHaveLength(1);
  expect(run("check", [file]).code).toBe(0);
  expect(run("elevation", [file, "--side", "front"]).out).toContain('data-part="front.w1"');
  expect(run("bogus", [file]).code).toBe(1);
});

test("mirroring without a plan size uses the home's width, and every claim of a part mirrors alike", () => {
  const f = { a: frame(0), b: frame(6) };
  const p: PlanIn = {
    claims: [
      claim({ method: "recorded", value: { "front.w1": { ...win, u: 1, w: 1 } } }),
      claim({ method: "seen", id: "z", value: { "front.w1": { kind: "window", w: 1.6 } } }),
    ],
  };
  const h = composeBuilding([], { p }, { b: { plan: "p", ...ev } }, { b: { mirror: true, ...ev } }, f, {
    ...box,
    width_m: 12,
  });
  // 6 - 1 - 1.6 = 3.4 (mirrored with the merged width), shifted by the home's box
  expect(find(h, "b", "front.w1")).toMatchObject({ w: 1.6 });
  expect((find(h, "b", "front.w1") as { u: number }).u).toBeCloseTo(6 + 3.4);
});

test("a building-scoped plan still scales centres to the copy", () => {
  const p: PlanIn = {
    size: { scope: "building", width_m: 10, depth_m: 10 },
    claims: [claim({ value: { "front.w1": { ...win, u: 8.8, w: 1 } } })],
  };
  const f = { a: { ...frame(0), width_m: 9.6 } };
  const h = composeBuilding([], { p }, { a: { plan: "p", ...ev } }, {}, f, { ...box, width_m: 9.6 });
  const u = (find(h, "a", "front.w1") as { u: number }).u;
  expect(u + 1).toBeLessThanOrEqual(9.6);
});

test("side elevations draw every home's parts over the walls, and whole-building and low parts fit", () => {
  const h = compose(plan());
  const svg = elevationSvg(h, "left");
  const lastWall = svg.lastIndexOf("<rect data-home=");
  expect(svg.indexOf('data-part="left.w1"')).toBeGreaterThan(lastWall);
  expect(svg.match(/data-part="left.w1"/g)).toHaveLength(1);
  const g = composeBuilding(
    [
      claim({
        value: {
          "a/front.g1": {
            kind: "garage_door",
            id: "front.g1",
            side: "front",
            u: 1,
            v: -2.2,
            w: 2,
            h: 2.1,
            panels: 4,
          },
          "*/front.n1": { kind: "light", id: "front.n1", side: "front", u: 5, v: 1, w: 0.3, h: 0.3 },
        },
      }),
    ],
    {},
    {},
    {},
    { a: frame(0) },
    box,
  );
  const s = elevationSvg(g, "front");
  expect(s).toContain('data-part="front.g1"');
  expect(s).toContain('data-part="front.n1"');
  const vb = s.match(/viewBox="0 0 (\S+) (\S+)"/)!;
  const bottom = Number(
    s
      .match(/data-part="front.g1"[^>]* y="(\S+)" width="\S+" height="(\S+)"/)!
      .slice(1)
      .reduce((a, b) => a + Number(b), 0),
  );
  expect(bottom).toBeLessThanOrEqual(Number(vb[2]));
});

const provOf = (h: ReturnType<typeof compose>, home: string) => {
  const e = h.parts.find((x) => x.home === home && x.part.id === "front.w1")!;
  return { p: e.p, as_of: e.as_of };
};

test("mirror_assumed is set only for an estimated mirror claim", () => {
  const est = { mirror: true, method: "estimated", confidence: "low" } as const;
  const run = (m: Record<string, unknown>) =>
    composeBuilding([], { p: plan() }, { a: { plan: "p", ...ev } }, m as never, { a: frames.a }, box);
  expect(run({}).homes[0]!.mirror_assumed).toBeUndefined();
  expect(run({ a: { mirror: false, ...ev } }).homes[0]!.mirror_assumed).toBeUndefined();
  expect(run({ a: { mirror: true, ...ev } }).homes[0]!.mirror_assumed).toBeUndefined();
  const h = run({ a: est });
  expect(h.homes[0]!.mirror_assumed).toBe(true);
  expect(provOf(h as never, "a").p[0]).toBe("estimated");
});

test("a plan part checked on a home becomes that home's own, with the check's method and day", () => {
  const hash = partHash(Part.parse(win));
  const run = (c: Partial<PartsClaimIn>) =>
    compose(plan(), [claim({ value: { "a/front.w1": { agrees: hash } }, ...c })]);
  expect(provOf(compose(plan()), "a").p[3]).toBe("plan");
  const photo = provOf(run({ method: "observed_photo", as_of: "2026-12-20" }), "a");
  expect(photo.p.slice(0, 4)).toEqual(["observed_photo", "high", null, "own"]);
  expect(photo.as_of).toBe("2026-12-20");
  expect(provOf(run({ method: "seen" }), "a").p[0]).toBe("seen");
  expect(provOf(run({ method: "seen" }), "a").p[3]).toBe("own");
  // the neighbour on the same plan is untouched
  expect(provOf(run({ method: "seen" }), "c").p[3]).toBe("plan");
});

// ---- fixes: routing, promotion, what needs looking at again ----

const agreeOn = (home: string, id: string, p: PlanIn, over: Partial<PartsClaimIn> = {}) =>
  claim({ value: { [`${home}/${id}`]: { agrees: partHash(planPartOf(p, id)) } }, ...over });
function planPartOf(p: PlanIn, id: string) {
  return composeBuilding([], { p }, { a: { plan: "p", ...ev } }, {}, { a: frame(0) }, box).parts.find(
    (x) => x.home === "a" && x.part.id === id,
  )!.part;
}

test("a wrong tap goes to the plan when no other copy checked it", () => {
  const p = plan();
  expect(routeFix("a", "front.w1", p, [], refs, "p")).toEqual({ to: "plan" });
  // a check by the tapped home itself, or on an old value, is not another copy's check
  const mine = [claim({ value: { "a/front.w1": { agrees: partHash(planParts(p).get("front.w1")!) } } })];
  expect(routeFix("a", "front.w1", p, mine, refs, "p")).toEqual({ to: "plan" });
  const stale = [claim({ value: { "b/front.w1": { agrees: "0000000000000000" } } })];
  expect(routeFix("a", "front.w1", p, stale, refs, "p")).toEqual({ to: "plan" });
  const guess = [
    claim({
      method: "estimated",
      value: { "b/front.w1": { agrees: partHash(planParts(p).get("front.w1")!) } },
    }),
  ];
  expect(routeFix("a", "front.w1", p, guess, refs, "p")).toEqual({ to: "plan" });
});

test("a wrong tap goes to this home when another copy checked the old value, and the pair is listed", () => {
  const p = plan();
  const hash = partHash(planParts(p).get("front.w1")!);
  const others = [
    claim({ value: { "c/front.w1": { agrees: hash } } }),
    claim({ value: { "b/front.w1": { agrees: hash } } }),
  ];
  expect(routeFix("a", "front.w1", p, others, refs, "p")).toEqual({
    to: "exception",
    home: "a",
    part: "front.w1",
    pairs: [
      ["a", "b"],
      ["a", "c"],
    ],
  });
  // a home on another plan does not count
  expect(routeFix("a", "front.w1", p, others, { a: refs.a }, "p")).toEqual({ to: "plan" });
});

test("a checked home promoted to a plan composes to the same home", () => {
  const f = frame(0);
  const homeOwn = [
    claim({
      method: "observed_photo",
      as_of: "2026-12-01",
      value: { "a/front.d1": door, "a/front.w1": win },
    }),
    claim({
      method: "seen",
      value: {
        "a/left.w1": sideWin,
        "a/finish.wall": { kind: "finish", id: "finish.wall", role: "wall", color: "#8899aa" },
      },
    }),
  ];
  const one = { a: f };
  const before = composeBuilding(homeOwn, {}, {}, {}, one, box);
  const r = promoteToPlan("a", homeOwn, { scope: "home", width_m: 6, depth_m: 10 }, ev, "q");
  const after = composeBuilding(r.own, { q: r.plan }, { a: r.ref }, { a: r.mirror }, one, box);
  const strip = (h: typeof before) => ({ parts: h.parts, issues: h.issues });
  expect(strip(after)).toEqual(strip(before));
  expect([...(after.homes[0]?.checked ?? [])].sort()).toEqual(["front.d1", "front.w1", "left.w1"]);
  // the finish stays on the home; the plan carries shapes only
  expect(JSON.stringify(r.plan)).not.toContain("finish");
  // and a plan fix later is noticed
  const moved = {
    ...r.plan,
    claims: [
      ...r.plan.claims,
      claim({
        origin: "plan",
        method: "observed_photo",
        precedence: 200,
        as_of: "2026-12-09",
        value: { "front.w1": { ...win, u: 4 } },
      }),
    ],
  };
  const again = composeBuilding(r.own, { q: moved }, { a: r.ref }, { a: r.mirror }, one, box);
  expect(again.issues.some((i) => i.code === "plan_changed_after_check" && i.id === "front.w1")).toBe(true);
});

test("a plan part changed after a copy checked it is listed by the command with its home and part", () => {
  const p = plan();
  const checked = [agreeOn("a", "front.w1", p)];
  const moved: PlanIn = {
    ...p,
    claims: [...p.claims, claim({ value: { "front.w1": { ...win, u: 4.2 } }, as_of: "2026-12-02" })],
  };
  const h = composeBuilding(checked, { p: moved }, refs, mirrors, frames, box);
  expect(needsLooking(h)).toEqual([
    { home: "a", concerns: [{ code: "plan_changed_after_check", parts: ["front.w1"] }] },
  ]);
  const path = `${process.env.TMPDIR ?? "/tmp"}/house-review-${process.pid}.json`;
  writeFileSync(path, JSON.stringify({ box, frames, own: checked, plans: { p: moved }, refs, mirrors }));
  const out = run("review", [path]);
  expect(out.code).toBe(0);
  expect(JSON.parse(out.out).review).toEqual(needsLooking(compose(moved, checked)));
});

test("a poor fit is listed with the parts the home inherits", () => {
  const wide = { b: { ...frame(6), width_m: 7 } };
  const h = composeBuilding([], { p: plan() }, { b: refs.b }, {}, wide, box);
  const l = needsLooking(h);
  expect(l.map((x) => x.home)).toEqual(["b"]);
  expect(l[0]!.concerns[0]!.code).toBe("fit_poor");
  expect(l[0]!.concerns[0]!.parts).toEqual(["front.d1", "front.w1", "left.w1"]);
});

test("a weaker, dated check does not lead a stronger one, and a stronger plan placement is not carried over", () => {
  const p = plan();
  const hash = partHash(planParts(p).get("front.w1")!);
  const strong = claim({ method: "measured", value: { "a/front.w1": { agrees: hash } } });
  const weak = claim({ method: "seen", as_of: "2026-12-05", value: { "a/front.w1": { agrees: hash } } });
  const h = composeBuilding([weak, strong], { p }, refs, mirrors, frames, box);
  const part = h.parts.find((x) => x.home === "a" && x.part.id === "front.w1")!;
  expect(part.p[0]).toBe("measured");
  expect(part.p[3]).toBe("own");
});

test("a stronger plan placement is not carried over a weaker check", () => {
  const p = plan();
  const hash = partHash(planParts(p).get("front.w1")!);
  const strong: PlanIn = {
    ...p,
    claims: [
      claim({
        method: "measured",
        precedence: 200,
        value: { "front.w1": { kind: "window", id: "front.w1" } },
      }),
      ...p.claims.map((c) => ({ ...c, method: "observed_photo" as const, precedence: 0 })),
    ],
  };
  const sameHash = partHash(planParts(strong).get("front.w1")!);
  expect(sameHash).toBe(hash);
  const check = claim({ method: "seen", value: { "a/front.w1": { agrees: sameHash } } });
  // Home a has a mirror claim of its own, so its plan claims are not capped at a guess (tier 2): without
  // the check the part is the plan's, its placement known from a photo; with it the check leads and no weaker placement is kept beside it.
  const withMirror = { ...mirrors, a: { mirror: false, ...ev } };
  const at = (own: PartsClaimIn[]) =>
    composeBuilding(own, { p: strong }, refs, withMirror, frames, box).parts.find(
      (x) => x.home === "a" && x.part.id === "front.w1",
    )!;
  const without = at([]);
  expect(without.p.slice(0, 4)).toEqual(["measured", "high", null, "plan"]);
  expect(without.p[4]).toBe("observed_photo");
  const part = at([check]);
  expect(planParts(strong).get("front.w1")).toBeDefined();
  expect(part.p[0]).toBe("seen");
  expect(part.p[3]).toBe("own");
  expect(part.p).toHaveLength(4);
});

test("promoting leaves a removed entry and an incomplete patch on the home", () => {
  const own2 = [
    claim({ method: "seen", value: { "a/front.w1": win, "a/front.d1": door } }),
    claim({ method: "measured", value: { "a/front.w1": null } }),
    claim({ method: "seen", value: { "a/left.w1": { kind: "window", shutters: true } } }),
  ];
  const r = promoteToPlan("a", own2, { scope: "home", width_m: 6, depth_m: 10 }, ev, "q");
  const lifted = new Set(r.plan.claims.flatMap((c) => Object.keys(c.value)));
  expect(lifted.has("front.w1")).toBe(false);
  expect(lifted.has("left.w1")).toBe(false);
  expect(lifted.has("front.d1")).toBe(true);
  const agreed = r.own.flatMap((c) =>
    Object.entries(c.value).filter(([, v]) => v && typeof v === "object" && "agrees" in v),
  );
  expect(agreed.map(([k]) => k)).toEqual(["a/front.d1"]);
  const one = { a: frame(0) };
  const before = composeBuilding(own2, {}, {}, {}, one, box);
  const after = composeBuilding(r.own, { q: r.plan }, { a: r.ref }, { a: r.mirror }, one, box);
  expect(after.parts).toEqual(before.parts);
});

test("promoting keeps a confirmed removal that a stronger confirmed part overrode", () => {
  const own2 = [
    claim({ method: "seen", value: { "a/front.w1": null } }),
    claim({ method: "measured", value: { "a/front.w1": win, "a/front.d1": door } }),
  ];
  const r = promoteToPlan("a", own2, { scope: "home", width_m: 6, depth_m: 10 }, ev, "q");
  const one = { a: frame(0) };
  const before = composeBuilding(own2, {}, {}, {}, one, box);
  const after = composeBuilding(r.own, { q: r.plan }, { a: r.ref }, { a: r.mirror }, one, box);
  expect(before.parts.some((x) => x.part.id === "front.w1")).toBe(true);
  expect(after.parts).toEqual(before.parts);
});

// ---- the command line: route and promote on a file ----

const writeFile = (name: string, v: unknown) => {
  const path = `${process.env.TMPDIR ?? "/tmp"}/house-${name}-${process.pid}.json`;
  writeFileSync(path, JSON.stringify(v));
  return path;
};
const shared = { box, frames, plans: { p: plan() }, refs, mirrors };

test("route: the plan when no other copy has checked, the exception with its pair when one has", () => {
  const p = plan();
  const open = writeFile("route-open", { ...shared, own: [] });
  const r = run("route", [open, "--home", "a", "--part", "front.w1"]);
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out)).toEqual({ to: "plan" });
  const checked = writeFile("route-checked", { ...shared, own: [agreeOn("b", "front.w1", p)] });
  const e = run("route", [checked, "--home", "a", "--part", "front.w1"]);
  expect(e.code).toBe(0);
  expect(JSON.parse(e.out)).toEqual({ to: "exception", home: "a", part: "front.w1", pairs: [["a", "b"]] });
  expect(JSON.parse(e.out)).toEqual(
    routeFix("a", "front.w1", p, [agreeOn("b", "front.w1", p)], refs, "p") as never,
  );
});

test("route and promote refuse an unknown home, part or plan, and say which", () => {
  const file = writeFile("refuse", { ...shared, own: [claim({ value: { "a/front.w1": win } })] });
  const bad = (sub: string, rest: string[]) => run(sub, [file, ...rest]);
  const noHome = bad("route", ["--home", "zz", "--part", "front.w1"]);
  expect([noHome.code, noHome.out]).toEqual([1, "no home zz in the file\n"]);
  const noPart = bad("route", ["--home", "a", "--part", "front.zz"]);
  expect([noPart.code, noPart.out]).toEqual([1, "no part front.zz in plan p\n"]);
  const gone = writeFile("refuse-plan", { ...shared, plans: {}, own: [] });
  const noPlan = run("route", [gone, "--home", "a", "--part", "front.w1"]);
  expect(noPlan.code).toBe(1);
  expect(noPlan.out).toContain("no plan p in the file");
  const promoteHome = bad("promote", ["--home", "zz", "--plan", "q"]);
  expect([promoteHome.code, promoteHome.out]).toEqual([1, "no home zz in the file\n"]);
  const promotePlan = bad("promote", ["--home", "a", "--plan", "p"]);
  expect([promotePlan.code, promotePlan.out]).toEqual([1, "plan p is already in the file\n"]);
});

test("promote prints what promoteToPlan returns, refuses what is missing, and composes to the same parts once applied", () => {
  const own1 = [claim({ method: "seen", value: { "a/front.w1": win, "a/front.d1": door } })];
  const lone = { box, frames: { a: frame(0) }, own: own1, plans: {}, refs: {}, mirrors: {} };
  const file = writeFile("promote", lone);
  const missing = run("promote", [file, "--home", "a", "--plan", "q"]);
  expect(missing.code).toBe(1);
  expect(missing.out).toContain("missing --method");
  expect(missing.out).toContain("missing --width");
  const args = ["--home", "a", "--plan", "q", "--method", "seen", "--confidence", "high"];
  expect(run("promote", [file, ...args, "--scope", "home", "--width", "6"]).out).toContain("missing --depth");
  const r = run("promote", [file, ...args, "--scope", "home", "--width", "6", "--depth", "10"]);
  expect(r.code).toBe(0);
  const got = JSON.parse(r.out);
  const parsed = HouseFile.parse(lone);
  expect(got).toEqual(
    JSON.parse(
      JSON.stringify(
        promoteToPlan(
          "a",
          parsed.own as never,
          { scope: "home", width_m: 6, depth_m: 10 },
          { method: "seen", confidence: "high", source_key: null },
          "q",
        ),
      ),
    ),
  );
  // Applied to the file, the home composes to the same parts, now from the plan with its own checks.
  const applied = writeFile("promote-applied", {
    ...lone,
    own: got.own,
    plans: { q: got.plan },
    refs: { a: got.ref },
    mirrors: { a: got.mirror },
  });
  const before = JSON.parse(run("compose", [file]).out);
  const after = JSON.parse(run("compose", [applied]).out);
  const ids = (h: typeof before) =>
    h.parts
      .map((x: { part: unknown }) => x.part)
      .sort((a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1));
  expect(ids(after)).toEqual(ids(before));
  expect(run("check", [applied]).code).toBe(0);
});

const photo = (value: Record<string, unknown>, over: Partial<PartsClaimIn> = {}) =>
  claim({ method: "observed_photo", as_of: "2026-12-20", source_key: "photo-1", value, ...over });
const placed = (value: Record<string, unknown>) =>
  claim({ method: "estimated", confidence: "low", source_key: "estimator", value });
const lone = (o: PartsClaimIn[]) => composeBuilding(o, {}, {}, {}, { a: frame(0) }, box);

test("a photographed entry with no id and its placement in a second claim give the whole part", () => {
  const h = lone([
    photo({ "a/front.w9": { kind: "window", side: "front", type: "double_hung", shutters: true } }),
    placed({ "a/front.w9": { u: 2, v: 0.9, w: 1.1, h: 1.3 } }),
  ]);
  expect(h.issues.filter((i) => i.code === "invalid_part")).toEqual([]);
  const x = h.parts.find((q) => q.home === "a" && q.part.id === "front.w9");
  expect(x?.part).toMatchObject({ kind: "window", id: "front.w9", type: "double_hung", u: 2, w: 1.1 });
  // existence from the photo, position from the weaker claim
  expect(x?.p).toEqual(["observed_photo", "high", "photo-1", "own", "estimated"]);
});

test("an entry whose id disagrees with its key is dropped and listed; a placement with no kind is too", () => {
  const h = lone([
    photo({ "a/front.w1": { kind: "window", id: "front.w2", type: "double_hung", side: "front" } }),
    placed({ "a/front.w3": { u: 1, v: 1, w: 1, h: 1 } }),
  ]);
  expect(h.parts.filter((q) => q.home === "a" && q.part.kind === "window")).toEqual([]);
  expect(h.issues).toEqual([
    expect.objectContaining({ code: "invalid_part", home: "a", id: "front.w1", confirmed: true }),
    expect.objectContaining({ code: "invalid_part", home: "a", id: "front.w3" }),
  ]);
  expect(h.issues[0]!.message).toContain("differs from its key");
  expect(h.issues[1]!.confirmed).toBeUndefined();
});

test("the file schema takes a placement with no kind and still refuses unknown fields", () => {
  const f = (v: unknown) =>
    HouseFile.safeParse({
      box,
      frames: { a: frame(0) },
      own: [{ id: "x", value: { "a/front.w9": v }, method: "estimated", confidence: "low" }],
    }).success;
  expect(f({ u: 1, w: 1 })).toBe(true);
  expect(f({ u: 1, colour: "red" })).toBe(false);
  expect(f({})).toBe(false);
});

test("a dropped confirmed part stops the release, naming the building and part; a dropped guess is listed", () => {
  const bad = lone([photo({ "a/front.w1": { kind: "window", id: "front.w2", type: "double_hung" } })]);
  const guess = lone([placed({ "a/front.w3": { u: 1, v: 1, w: 1, h: 1 } })]);
  const lost = confirmedDrops([
    { building: "TV-1", house: bad },
    { building: "TV-2", house: guess },
  ]);
  expect(lost).toEqual([expect.objectContaining({ building: "TV-1", home: "a", part: "front.w1" })]);
  expect(confirmedDropsMessage(lost)).toContain("TV-1/a part front.w1");
  expect(confirmedDrops([{ building: "TV-2", house: guess }])).toEqual([]);
});

test("an id that differs from its key is no issue once a confirmed removal leads the entry", () => {
  const h = lone([
    photo({ "a/front.w1": null }),
    placed({ "a/front.w1": { kind: "window", id: "front.w9", type: "double_hung", u: 1, v: 1, w: 1, h: 1 } }),
  ]);
  expect(h.issues.filter((i) => i.code === "invalid_part")).toEqual([]);
});

test("a patch with no kind that holds more than placement is dropped, never given a borrowed kind", () => {
  const h = lone([
    photo({ "a/front.w1": { kind: "window", type: "double_hung", side: "front" } }),
    placed({ "a/front.w1": { u: 1, shutters: true } }),
  ]);
  expect(h.parts.find((q) => q.home === "a" && q.part.id === "front.w1")).toBeUndefined();
  expect(h.issues).toEqual([
    expect.objectContaining({ code: "invalid_part", id: "front.w1", confirmed: true }),
  ]);
});
