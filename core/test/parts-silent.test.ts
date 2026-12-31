// Parts that say nothing about windows (a deck, a garage door, a dormer, a cross gable, a chimney, a solar
// panel) leave their wall's estimated windows alone, and a raised deck gets a door. Invented houses only.
import { expect, test } from "bun:test";
import { describedSides, estimateParts, type SeenParts } from "../src/estimators/parts";

const all = ["front", "right", "back", "left"] as const;
const frames = { a: { u0_m: 0, width_m: 12, first_floor_m: 0.6, exposed: [...all] } };
const part = (kind: string, extra: Record<string, unknown> = {}) => ({
  kind,
  id: `a.back.${kind}`,
  side: "back",
  u: 4,
  v: 0.5,
  w: 3,
  h: 1,
  ...extra,
});
const claims = (p: Record<string, unknown>) => [{ value: { [`a/${p.id}`]: p } }];
const seenOf = (): SeenParts => ({ decks: new Map(), doors: new Map() });
const estimate = (own: readonly { value: Record<string, unknown> }[]) => {
  const seen = seenOf();
  const described = describedSides(own, ["a"], {}, frames, 12, {}, seen);
  const c = estimateParts({
    ids: ["a"],
    frames,
    width_m: 12,
    depth_m: 10,
    storeys: 2,
    storey_m: 3,
    bay_m: 2.6,
    door: { width_m: 1, height_m: 2.1 },
    described,
    seen,
  });
  return { described, parts: Object.values(c[0]?.value ?? {}) as Record<string, unknown>[] };
};
const back = (ps: Record<string, unknown>[], kind: string) =>
  ps.filter((p) => p.kind === kind && p.side === "back");

test("each part that says nothing about windows leaves its side undescribed, and a window still describes it", () => {
  const extras: Record<string, Record<string, unknown>> = {
    deck: { depth_m: 2 },
    garage_door: { panels: 2 },
    dormer: { form: "gable" },
    cross_gable: { depth_m: 2 },
    chimney: {},
    solar: { in_m: 0.5, depth_m: 2 },
  };
  for (const [kind, extra] of Object.entries(extras))
    expect([...describedSides(claims(part(kind, extra)), ["a"], {}, frames, 12).get("a")!], kind).toEqual([]);
  const window = part("window", { type: "double_hung" });
  expect([...describedSides(claims(window), ["a"], {}, frames, 12).get("a")!]).toEqual(["back"]);
});

test("a house with a back deck keeps its estimated back windows and its front door", () => {
  const { described, parts } = estimate(claims(part("deck", { depth_m: 2 })));
  expect([...described.get("a")!]).toEqual([]);
  expect(back(parts, "window").length).toBeGreaterThanOrEqual(8);
  expect(parts.filter((p) => p.kind === "door" && p.side === "front")).toHaveLength(1);
});

test("a raised deck gets one estimated glass door, and no window stands over it", () => {
  const { parts } = estimate(claims(part("deck", { v: 0.5, depth_m: 2 })));
  const doors = back(parts, "door");
  expect(doors).toHaveLength(1);
  // The deck is u 4 to 7, 3 m wide: the door is its middle, one metre wide, on the deck's floor.
  expect(doors[0]).toMatchObject({ glass: true, u: 5, w: 1, v: 0.5, h: 2.1, type: "panel" });
  const covered = back(parts, "window").filter(
    (w) => (w.u as number) < 6.1 && (w.u as number) + (w.w as number) > 4.9 && (w.v as number) < 2.6,
  );
  expect(covered).toEqual([]);
  expect(back(parts, "window").length).toBeGreaterThan(0);
});

test("no door is guessed for a low deck, a front deck, a deck by a described door, or a deck on a party wall", () => {
  const doors = (own: readonly { value: Record<string, unknown> }[]) =>
    estimate(own).parts.filter((p) => p.kind === "door" && p.side !== "front");
  // 0.6 + (-0.3) is 0.3 m above the ground: under the 0.4 m a door needs.
  expect(doors(claims(part("deck", { v: -0.3, depth_m: 2 })))).toEqual([]);
  expect(doors(claims(part("deck", { side: "front", depth_m: 2 })))).toEqual([]);
  const own = [
    { value: { "a/a.back.deck": part("deck", { depth_m: 2 }) } },
    { value: { "a/a.back.door": part("door", { id: "a.back.door", type: "panel", w: 1, h: 2.1, v: 0 }) } },
  ];
  expect(doors(own)).toEqual([]);
  // Exactly 0.4 m up counts.
  expect(doors(claims(part("deck", { v: -0.2, depth_m: 2 })))).toHaveLength(1);
  // A party wall at the back: the home does not expose it, so nothing is put there.
  const party = { a: { ...frames.a, exposed: ["front", "left", "right"] as never } };
  const own2 = claims(part("deck", { depth_m: 2 }));
  const seen = seenOf();
  const described = describedSides(own2, ["a"], {}, party, 12, {}, seen);
  const c = estimateParts({
    ids: ["a"],
    frames: party,
    width_m: 12,
    depth_m: 10,
    storeys: 2,
    storey_m: 3,
    bay_m: 2.6,
    door: { width_m: 1, height_m: 2.1 },
    described,
    seen,
  });
  expect(Object.values(c[0]!.value).filter((p) => (p as { side: string }).side === "back")).toEqual([]);
});

test("a wall already described by a photographed window gets no guessed deck door", () => {
  const own = [
    ...claims(part("window", { id: "a.back.w1", type: "double_hung", u: 5, v: 0.9, w: 1, h: 1.3 })),
    { value: { "a/a.back.deck": part("deck", { id: "a.back.deck", v: 0, depth_m: 2 }) } },
  ];
  const { described, parts } = estimate(own);
  expect([...described.get("a")!]).toEqual(["back"]);
  expect(back(parts, "door")).toEqual([]);
});

test("a building deck on stacked homes gets one door, and every home keeps its windows clear of it", () => {
  const f = { u0_m: 0, width_m: 12, first_floor_m: 0.6, exposed: [...all] };
  const frames2 = { a: f, b: f };
  const run = (value: Record<string, unknown>) => {
    const seen = seenOf();
    const ids = ["a", "b"];
    const described = describedSides([{ value }], ids, {}, frames2, 12, {}, seen);
    const c = estimateParts({
      ids,
      frames: frames2,
      width_m: 12,
      depth_m: 10,
      storeys: 2,
      storey_m: 3,
      bay_m: 2.6,
      door: { width_m: 1, height_m: 2.1 },
      described,
      seen,
    });
    return Object.values(c[0]?.value ?? {}) as Record<string, unknown>[];
  };
  const deck = (id: string) => ({ kind: "deck", id, side: "back", u: 4, v: 0, w: 3, h: 1, depth_m: 2 });
  const whole = run({ "*/back.deck": deck("back.deck") });
  const doors = whole.filter((p) => p.kind === "door" && p.side === "back");
  expect(doors).toHaveLength(1);
  // A deck of the second home only: the first home's storey-0 windows still keep clear of its door.
  const second = run({ "b/b.back.deck": deck("b.back.deck") });
  expect(second.filter((p) => p.kind === "door" && p.side === "back")).toHaveLength(1);
  const over = second.filter(
    (p) =>
      p.kind === "window" &&
      p.side === "back" &&
      (p.u as number) < 6.1 &&
      (p.u as number) + (p.w as number) > 4.9 &&
      (p.v as number) < 2.6,
  );
  expect(over).toEqual([]);
});

test("a whole-building second-floor deck is one door from the home that holds that storey, and a described wall wins", () => {
  const f = { u0_m: 0, width_m: 12, first_floor_m: 0.6, exposed: [...all] };
  const frames2 = { a: f, b: f };
  const run = (value: Record<string, unknown>) => {
    const seen = seenOf();
    const ids = ["a", "b"];
    const described = describedSides([{ value }], ids, {}, frames2, 12, {}, seen);
    const c = estimateParts({
      ids,
      frames: frames2,
      width_m: 12,
      depth_m: 10,
      storeys: 2,
      storey_m: 3,
      bay_m: 2.6,
      door: { width_m: 1, height_m: 2.1 },
      described,
      seen,
    });
    return Object.values(c[0]?.value ?? {}) as Record<string, unknown>[];
  };
  const deck = { kind: "deck", id: "back.deck", side: "back", u: 4, v: 3, w: 3, h: 1, depth_m: 2 };
  const win = (id: string) => ({
    kind: "window",
    id,
    side: "back",
    u: 2,
    v: 0.9,
    w: 1,
    h: 1.3,
    type: "double_hung",
  });
  const doorsOf = (ps: Record<string, unknown>[]) => ps.filter((p) => p.kind === "door" && p.side === "back");
  // The first home's back wall is described: the second home's storey holds the deck, so it has the door.
  const a = run({ "a/a.back.w1": win("a.back.w1"), "*/back.deck": deck });
  expect(doorsOf(a)).toMatchObject([{ id: "b.back.deck1.door", u: 5, v: 3 }]);
  // The second home's back wall is described: its photographed wall wins, and no door is guessed anywhere.
  const b = run({ "b/b.back.w1": win("b.back.w1"), "*/back.deck": deck });
  expect(doorsOf(b)).toEqual([]);
  // A deck at ground level is the first home's.
  expect(doorsOf(run({ "*/back.deck": { ...deck, v: 0.5 } }))).toMatchObject([{ id: "a.back.deck1.door" }]);
});

test("a garage door on the wall does not stop a raised deck's estimated door", () => {
  const own = [
    ...claims(part("garage_door", { id: "a.back.gd", panels: 2, u: 0, w: 3 })),
    { value: { "a/a.back.deck": part("deck", { id: "a.back.deck", v: 0.5, depth_m: 2, u: 6 }) } },
  ];
  expect(back(estimate(own).parts, "door")).toHaveLength(1);
});
