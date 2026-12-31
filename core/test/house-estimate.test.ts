// The house steps inside estimate(): pure input to output, no database. Invented town: a street along n = 0,
// houses on its north side facing south, so a front `u` runs from the west end of the wall.
import { expect, test } from "bun:test";
import { House, projector } from "@opentown/contracts";
import { buildHouse } from "../../engine/src/house/build";
import { buildingFrame, wallAt as engineWallAt } from "../../engine/src/house/frame";
import { doorsFromHouse, type HouseClaimRow } from "../src/compose/estimate-house";
import { buildingFrame as coreFrame, wallAt } from "../src/compose/frame";
import { estimate } from "../src/estimators";
import type { NearRoad } from "../src/estimators/entrances";
import { describedSides, estimateParts } from "../src/estimators/parts";
import { houseQuality } from "../src/publish/quality";

type Pt = [number, number];
const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];
const street: NearRoad = {
  line: [
    [-60, 0],
    [60, 0],
  ],
  surface_width_m: 6,
  sidewalk_left_m: 1.5,
  sidewalk_right_m: 1.5,
};
const frame = projector({ lon: 174.78, lat: -41.29, h_m: 0 });
const ring = box(-6, 8, 6, 18);
const neighbours = [box(-26, 8, -14, 18), box(14, 8, 26, 18)];

const door = { kind: "door", id: "front.d1", side: "front", u: 1, v: 0, w: 1, h: 2.1, type: "panel" };
const win = {
  kind: "window",
  id: "front.w1",
  side: "front",
  u: 4,
  v: 0.9,
  w: 1.2,
  h: 1.3,
  type: "double_hung",
};
const single = { arrangement: "single", homes: [{ number: "7", unit: null, span: null }] };
const pair = {
  arrangement: "side_by_side",
  homes: [
    { number: "7", unit: null, span: [0, 0.5] },
    { number: "9", unit: null, span: [0.5, 1] },
  ],
};

let n = 0;
const row = (
  entity_id: string,
  key: string,
  value: unknown,
  method: HouseClaimRow["method"],
): HouseClaimRow => ({
  entity_id,
  key,
  id: `c${++n}`,
  value,
  method,
  confidence: "medium",
  precedence: 100,
  as_of: null,
  source_key: null,
});

const run = (
  claims: HouseClaimRow[],
  homes: unknown = single,
  extra: Record<string, unknown> = {},
  plans: {
    entity_id: string;
    stable_key: string;
    size?: { scope: "home"; width_m: number; depth_m: number };
  }[] = [],
) =>
  estimate({
    settings: {},
    frame,
    house_claims: claims,
    plans,
    buildings: [
      {
        entity_id: "b1",
        stable_key: "k1",
        ring,
        front_bearing_deg: 180,
        site: { others: neighbours, roads: [street] },
        values: { "structure.kind": "building", homes, ...extra },
      },
    ],
  });
const byKey = (e: ReturnType<typeof estimate>) => Object.fromEntries(e.map((x) => [x.key, x]));

test("a composed house's door is the door the walk starts from", () => {
  const out = byKey(run([row("b1", "form.parts", { "7/front.d1": door, "7/front.w1": win }, "seen")]));
  const house = House.parse(out.house!.value);
  const given = house.parts.filter((p) => p.p[0] !== "estimated");
  expect(given.map((p) => p.part.id)).toEqual(["front.d1", "front.w1"]);
  // A home with a described front and nothing else: estimated parts on the other sides only.
  const guessed = house.parts.filter((p) => p.p[0] === "estimated");
  expect(guessed.length).toBeGreaterThan(0);
  expect(guessed.every((p) => "side" in p.part && p.part.side !== "front")).toBe(true);
  const doors = out["door.positions"]!.value as { position: Pt; bearing_deg: number }[];
  expect(doors).toHaveLength(1);
  // The door is 1 m wide at u = 1 from the west end (x = -6): centre x = -4.5, on the south wall (n = 8).
  const [e, nn] = frame.toLocal(doors[0]!.position[0], doors[0]!.position[1], 0);
  expect(e).toBeCloseTo(-4.5, 3);
  expect(nn).toBeCloseTo(8, 3);
  expect(doors[0]!.bearing_deg).toBe(180);
  // The walk estimate starts at that door, not at the middle of the wall.
  const walk = (out["front_walk.paths"]!.value as { path: Pt[] }[])[0]!;
  expect(walk.path[0]).toEqual(doors[0]!.position);
});

test("each output keeps its own method; nothing is stamped estimated that is not", () => {
  const out = byKey(run([row("b1", "form.parts", { "7/front.d1": door }, "seen")]));
  expect(out.house).toMatchObject({ method: "derived", confidence: "medium" });
  expect(out["door.positions"]).toMatchObject({ method: "derived", confidence: "medium" });
  // The frame is the estimator's own guess and says so by leaving the method off (resolve writes it as estimated).
  expect(out["form.frame"]!.method).toBeUndefined();
  const p = House.parse(out.house!.value).parts[0]!.p;
  expect(p[0]).toBe("seen");
});

test("every estimated part carries estimated, and parts on a side another source gives are not guessed", () => {
  const house = House.parse(byKey(run([])).house!.value);
  expect(house.parts.length).toBeGreaterThan(0);
  for (const p of house.parts) expect(p.p[0]).toBe("estimated");
  const sides = new Set(house.parts.map((p) => ("side" in p.part ? p.part.side : null)));
  expect([...sides].sort()).toEqual(["back", "front", "left", "right"]);
  // One door, on the front.
  expect(house.parts.filter((p) => p.part.kind === "door").map((p) => p.part.id)).toEqual(["7.front.door"]);
  // A side marker alone also keeps the guesses off that side.
  const marked = House.parse(
    byKey(run([row("b1", "form.parts", { "7/back": { kind: "side", id: "back", side: "back" } }, "seen")]))
      .house!.value,
  );
  expect(marked.parts.some((p) => p.p[0] === "estimated" && "side" in p.part && p.part.side === "back")).toBe(
    false,
  );
});

test("a confirmed part never comes out as estimated, however it is inherited", () => {
  const plan = {
    entity_id: "p1",
    stable_key: "plan-a",
    size: { scope: "home" as const, width_m: 6, depth_m: 10 },
  };
  const claims = [
    row("b1", "form.parts", { "7/front.d1": door }, "seen"),
    row("p1", "form.parts", { "front.d1": { ...door, u: 2 }, "front.w1": win }, "seen"),
    row("b1", "plan.ref", { "7": { plan: "plan-a" } }, "seen"),
  ];
  const house = House.parse(byKey(run(claims, pair, {}, [plan])).house!.value);
  const own = house.parts.find((p) => p.part.id === "front.d1")!;
  expect(own.p[0]).toBe("seen");
  expect(own.p[3]).toBe("own");
  // Home 7 starts 6 m along the front (span 0 to 0.5 runs from the right), so its door at u = 1 is at 7.
  expect((own.part as { u: number }).u).toBeCloseTo(7, 3);
  // The plan's window is inherited with no mirror claim: it shows as estimated, never as seen.
  const inherited = house.parts.find((p) => p.part.id === "front.w1")!;
  expect(inherited.p[3]).toBe("plan");
  expect(inherited.p[0]).toBe("estimated");
});

test("with a reference and no mirror claim, the party wall decides the hand, as an estimate", () => {
  const plan = {
    entity_id: "p1",
    stable_key: "plan-a",
    size: { scope: "home" as const, width_m: 6, depth_m: 10 },
  };
  const claims = [
    row("p1", "form.parts", { "front.w1": win }, "seen"),
    row("b1", "plan.ref", { "7": { plan: "plan-a" }, "9": { plan: "plan-a" } }, "seen"),
  ];
  const out = byKey(run(claims, pair, {}, [plan]));
  // Home 7 is the right-hand half (span 0 to 0.5 runs from the right): party wall on its left, so the mirror image.
  expect(out["plan.mirror"]!.value).toEqual({ "7": true, "9": false });
  const house = House.parse(out.house!.value);
  expect(house.homes.map((h) => [h.home, h.mirror])).toEqual([
    ["7", true],
    ["9", false],
  ]);
});

test("a guessed plan.mirror carries no method of its own, and a seen one replaces it so inherited parts read seen", () => {
  const plan = [
    { entity_id: "p1", stable_key: "plan-a", size: { scope: "home" as const, width_m: 6, depth_m: 10 } },
  ];
  const base = [
    row("p1", "form.parts", { "front.w1": win }, "seen"),
    row("b1", "plan.ref", { "7": { plan: "plan-a" } }, "seen"),
  ];
  const guessed = byKey(run(base, pair, {}, plan));
  expect(guessed["plan.mirror"]!.method).toBeUndefined();
  const before = House.parse(guessed.house!.value).parts.find((p) => p.part.id === "front.w1")!;
  expect(before.p[0]).toBe("estimated");

  const said = byKey(run([...base, row("b1", "plan.mirror", { "7": true }, "seen")], pair, {}, plan));
  expect(said["plan.mirror"]).toBeUndefined();
  const after = House.parse(said.house!.value).parts.find((p) => p.part.id === "front.w1")!;
  expect(after.p[3]).toBe("plan");
  expect(after.p[0]).toBe("seen");
});

test("left- and right-hand copies get opposite mirrors, every inherited part reads estimated, and width sets the fit", () => {
  const claims = [
    row("p1", "form.parts", { "front.w1": win, "front.d1": door }, "seen"),
    row("b1", "plan.ref", { "7": { plan: "plan-a" }, "9": { plan: "plan-a" } }, "seen"),
  ];
  const homes = (width_m: number) => [
    { entity_id: "p1", stable_key: "plan-a", size: { scope: "home" as const, width_m, depth_m: 10 } },
  ];
  const same = byKey(run(claims, pair, {}, homes(6)));
  expect(same["plan.mirror"]!.value).toEqual({ "7": true, "9": false });
  const h = House.parse(same.house!.value);
  // The plan describes the front only; the estimator adds its own parts on the other sides.
  const inherited = h.parts.filter((p) => p.p[3] === "plan");
  expect(inherited.length).toBe(4);
  for (const p of inherited) {
    expect(p.part.side).toBe("front");
    expect(p.p[0]).toBe("estimated");
  }
  expect(h.homes.map((x) => x.fit)).toEqual(["good", "good"]);
  // Each copy is 8% wider than a plan 6 / 1.08 wide: poor. A 4% difference stays good.
  const wide = House.parse(byKey(run(claims, pair, {}, homes(6 / 1.08))).house!.value);
  expect(wide.homes.map((x) => x.fit)).toEqual(["poor", "poor"]);
  expect(wide.issues.map((i) => i.code)).toContain("fit_poor");
  const near = House.parse(byKey(run(claims, pair, {}, homes(6 / 1.04))).house!.value);
  expect(near.homes.map((x) => x.fit)).toEqual(["good", "good"]);
});

test("the halves of a two-family are never copied onto each other", () => {
  const claims = [row("b1", "form.parts", { "7/front.d1": door }, "seen")];
  const house = House.parse(byKey(run(claims, pair)).house!.value);
  const given = house.parts.filter((p) => p.p[0] !== "estimated");
  expect(given.map((p) => p.home)).toEqual(["7"]);
  // Each half is estimated on its own box, on its exposed sides only: 7 has no left wall, 9 has no right.
  const sidesOf = (home: string) =>
    new Set(
      house.parts
        .filter((p) => p.home === home && p.p[0] === "estimated")
        .map((p) => ("side" in p.part ? p.part.side : null)),
    );
  expect(sidesOf("7")).toEqual(new Set(["back", "right"]));
  expect(sidesOf("9")).toEqual(new Set(["front", "back", "left"]));
  // Nothing of 7's is placed on 9's half of the front (7 holds u from 6 to 12, 9 from 0 to 6).
  for (const p of house.parts)
    if (p.p[0] === "estimated" && p.part.kind === "window" && p.part.side === "front")
      expect(p.part.u + p.part.w / 2).toBeLessThan(6);
});

test("both halves of an undescribed two-family keep every estimated part inside the building", () => {
  const out = byKey(run([], pair));
  const house = House.parse(out.house!.value);
  for (const home of ["7", "9"])
    for (const side of ["front", "back"])
      for (const p of house.parts)
        if (p.home === home && "side" in p.part && p.part.side === side && "u" in p.part) {
          expect(p.part.u).toBeGreaterThanOrEqual(-1e-9);
          expect(p.part.u + p.part.w).toBeLessThanOrEqual(12 + 1e-9);
        }
  const built = buildHouse({
    ring,
    bearing_deg: 180,
    house: out.house!.value,
    wall_height_m: 6.5,
    foundation_m: 0.6,
  });
  expect(built).not.toBeNull();
  expect(built!.issues.filter((i) => i.code === "part_outside_home")).toEqual([]);
  // Each half has its own front door.
  expect(
    house.parts
      .filter((p) => p.part.kind === "door")
      .map((p) => p.home)
      .sort(),
  ).toEqual(["7", "9"]);
});

test("a composed house's inputs reach the door and the walk that read it", () => {
  const parts = { "7/front.d1": door, "7/front.w1": win };
  const out = byKey(run([row("b1", "form.parts", parts, "seen")], single, { "form.parts": parts }));
  for (const key of ["house", "door.positions", "front_walk.paths"])
    expect(out[key]!.inputs.keys).toContain("form.parts");
});

test("a building nobody described gets a house of estimated parts and a frame claim", () => {
  const out = byKey(run([]));
  expect(out.house).toMatchObject({ method: "estimated", confidence: "low" });
  expect(out["form.frame"]).toBeDefined();
  expect(out["openings.front"]).toBeUndefined();
  expect(out["door.positions"]).toBeDefined();
});

test("outside a published area nothing is estimated", () => {
  const out = byKey(
    estimate({
      settings: {},
      frame,
      buildings: [
        {
          entity_id: "b1",
          stable_key: "k1",
          ring,
          front_bearing_deg: 180,
          in_published_area: false,
          values: { "structure.kind": "building" },
        },
      ],
    }),
  );
  expect(out.house).toBeUndefined();
});

test("a house another source gives is kept, and its doors still feed the walk", () => {
  const given = House.parse(
    byKey(run([row("b1", "form.parts", { "7/front.d1": door }, "seen")])).house!.value,
  );
  const out = byKey(run([], single, { house: given }));
  expect(out.house).toBeUndefined();
  expect(out["door.positions"]).toBeDefined();
});

test("a second run over the same claims gives the same output", () => {
  const claims = [row("b1", "form.parts", { "7/front.d1": door, "7/front.w1": win }, "seen")];
  expect(JSON.stringify(run(claims))).toBe(JSON.stringify(run([...claims].reverse())));
});

test("the wall finder here matches the engine's", () => {
  const rings: Pt[][] = [
    ring,
    [
      [0, 0],
      [10, 0],
      [10, 4],
      [6, 4],
      [6, 9],
      [0, 9],
      [0, 0],
    ],
  ];
  for (const r of rings)
    for (const bearing of [180, 90, 200]) {
      const a = buildingFrame(r, bearing);
      const b = coreFrame(r, bearing);
      expect(b.bearing_deg).toBeCloseTo(a.bearing_deg, 9);
      for (const side of ["front", "right", "back", "left"] as const)
        for (const u of [0.5, 2, 5]) expect(wallAt(b, side, u)).toEqual(engineWallAt(a, side, u));
    }
});
const described = (own: number, plan: number, issues: string[] = []) =>
  House.parse({
    v: 1,
    homes: [{ home: "a", plan: null, mirror: false, fit: null }],
    parts: [
      ...Array.from({ length: own }, (_, i) => ({
        home: "a",
        part: { kind: "number_plate", id: `own.${i}`, side: "front", u: 1, v: 1, w: 0.2, h: 0.1 },
        p: ["seen", "high", null, "own"],
      })),
      ...Array.from({ length: plan }, (_, i) => ({
        home: "a",
        part: { kind: "number_plate", id: `plan.${i}`, side: "front", u: 2, v: 1, w: 0.2, h: 0.1 },
        p: ["estimated", "low", null, "plan"],
      })),
    ],
    issues: issues.map((code) => ({ code, message: code })),
  });

test("the quality report for a hand-made release", () => {
  const q = houseQuality([
    described(2, 1, ["part_on_party_wall"]),
    described(0, 3, ["fit_poor", "invalid_part", "part_on_party_wall"]),
    undefined,
    { not: "a house" },
    House.parse({ v: 1, homes: [], parts: [], issues: [] }),
  ]);
  expect(q).toEqual({
    buildings: 5,
    described: 2,
    share: 0.4,
    homes: 2,
    parts: { own: 2, plan: 4 },
    issues: { fit_poor: 1, invalid_part: 1, part_on_party_wall: 2 },
    dropped: 3,
  });
  expect(houseQuality([])).toMatchObject({ buildings: 0, described: 0, share: 0 });
});

test("a building whose records name no home has one, called main, and its doors name no home", () => {
  const out = byKey(
    estimate({
      settings: {},
      frame,
      house_claims: [row("b1", "form.parts", { "main/front.d1": door }, "recorded")],
      buildings: [
        {
          entity_id: "b1",
          stable_key: "k1",
          ring,
          front_bearing_deg: 180,
          site: { others: neighbours, roads: [street] },
          values: { "structure.kind": "building" },
        },
      ],
    }),
  );
  expect(House.parse(out.house!.value).homes.map((h) => h.home)).toEqual(["main"]);
  expect((out["door.positions"]!.value as { home: number | null }[])[0]!.home).toBeNull();
});

test("a colour the town guesses fills a missing finish as a guess, and alone it is a guess like the rest", () => {
  const settings = {
    "estimate.palette": [
      { wall_material: "clapboard", wall_color: "#aabbcc", trim_color: "#ffffff", roof_color: "#444444" },
    ],
  };
  const make = (claims: HouseClaimRow[]) =>
    byKey(
      estimate({
        settings,
        frame,
        house_claims: claims,
        buildings: [
          {
            entity_id: "b1",
            stable_key: "k1",
            ring,
            front_bearing_deg: 180,
            site: { others: neighbours, roads: [street] },
            values: { "structure.kind": "building", homes: single },
          },
        ],
      }),
    );
  const with_door = House.parse(make([row("b1", "form.parts", { "7/front.d1": door }, "seen")]).house!.value);
  const wall = with_door.parts.find((p) => p.part.id === "finish.wall")!;
  expect(wall.p[0]).toBe("estimated");
  expect(with_door.parts.find((p) => p.part.id === "front.d1")!.p[0]).toBe("seen");
  // The finish is a guess, and so is every part: nothing here is described by a person.
  for (const p of House.parse(make([]).house!.value).parts) expect(p.p[0]).toBe("estimated");
});

test("a door written for the whole building feeds the walk, and a guessed position marks it a guess", () => {
  const out = byKey(run([row("b1", "form.parts", { "*/front.d1": door }, "seen")]));
  const doors = out["door.positions"]!.value as { position: Pt }[];
  expect(doors).toHaveLength(1);
  const [e] = frame.toLocal(doors[0]!.position[0], doors[0]!.position[1], 0);
  expect(e).toBeCloseTo(-4.5, 3);
  expect(out["door.positions"]).toMatchObject({ method: "derived" });
  // Seen to exist, but where it sits is only a guess: the doors say so.
  const house = House.parse(out.house!.value);
  house.parts[0]!.p[4] = "estimated";
  const guessed = doorsFromHouse(house, ring, 180, ["7"], 0.18);
  expect(guessed).toHaveLength(1);
  expect(guessed[0]!.guessed).toBe(true);
  // A nonsense step height does not make steps infinite.
  expect(Number.isFinite(doorsFromHouse(house, ring, 180, ["7"], 0)[0]!.steps)).toBe(true);
});

test("a patch that leaves out side does not hide the side its base part describes", () => {
  const base = {
    kind: "window",
    id: "front.w1",
    side: "front",
    u: 2,
    v: 0.9,
    w: 1.2,
    h: 1.3,
    type: "double_hung",
  };
  const claims = [
    { value: { "main/front.w1": base }, method: "recorded" as const, id: "a" },
    { value: { "main/front.w1": { kind: "window", shutters: true } }, method: "seen" as const, id: "b" },
  ];
  expect(
    describedSides(claims as never, ["main"])
      .get("main")!
      .has("front"),
  ).toBe(true);
  const gone = [...claims, { value: { "main/front.w1": null }, method: "surveyed" as const, id: "c" }];
  expect(
    describedSides(gone as never, ["main"])
      .get("main")!
      .has("front"),
  ).toBe(false);
});

test("stacked homes on a narrow front get no doors closer than the gap", () => {
  const ids = ["1", "2", "3", "4", "5", "6"];
  const frame = { u0_m: 0, width_m: 4, first_floor_m: 0.5, exposed: ["front", "back"] } as never;
  const out = estimateParts({
    ids,
    frames: Object.fromEntries(ids.map((i) => [i, frame])),
    width_m: 4,
    depth_m: 8,
    storeys: 3,
    storey_m: 2.8,
    bay_m: 3,
    door: { width_m: 1, height_m: 2.1 },
    described: new Map(),
  });
  const us = Object.values(out[0]!.value as Record<string, { kind: string; u: number; w: number }>)
    .filter((p) => p.kind === "door")
    .map((p) => p.u + p.w / 2)
    .sort((a, b) => a - b);
  expect(us.length).toBeLessThanOrEqual(2);
  for (let i = 1; i < us.length; i++) expect(us[i]! - us[i - 1]!).toBeGreaterThanOrEqual(1.8);
});

test("a side described only by entries with no id or kind in them is not guessed over", () => {
  const claims = [
    row(
      "b1",
      "form.parts",
      { "7/front.w1": { kind: "window", side: "front", type: "double_hung" } },
      "observed_photo",
    ),
    row("b1", "form.parts", { "7/front.w1": { u: 4, v: 0.9, w: 1.2, h: 1.3 } }, "estimated"),
  ];
  const sides = describedSides(
    claims.map((c) => ({ value: c.value as Record<string, unknown>, method: c.method, id: c.id })),
    ["7"],
  );
  expect(sides.get("7")?.has("front")).toBe(true);
});

// Front stretches of 0.67 m only: a 1 m door fits nowhere on the front wall.
const narrowFront: Pt[] = [
  [-1.005, 8],
  [-0.335, 8],
  [-0.335, 9],
  [0.335, 9],
  [0.335, 8],
  [1.005, 8],
  [1.005, 18],
  [-1.005, 18],
  [-1.005, 8],
];
const doorsOut = (homes: unknown) => {
  const e = byKey(
    estimate({
      settings: {},
      frame,
      house_claims: [],
      plans: [],
      buildings: [
        {
          entity_id: "b1",
          stable_key: "k1",
          ring: narrowFront,
          front_bearing_deg: 180,
          site: { others: [], roads: [street] },
          values: { "structure.kind": "building", ...(homes ? { homes } : {}) },
        },
      ],
    }),
  );
  return e["door.positions"]?.value as unknown[] | undefined;
};

test("a building with no homes record whose door fits nowhere gets no steps", () => {
  expect(doorsOut(undefined)).toBeUndefined();
});

test("a single home whose door fits nowhere gets no steps", () => {
  expect(doorsOut(single)).toBeUndefined();
});

test("a low house with blocks gets a lower first floor: a door under the eave and windows at least 0.8 m tall", () => {
  // Invented ranch: 2.5 m eave. The set foundation is 0.6 m; with blocks the floor drops to 0.3 m (2.2 m of wall).
  const low = {
    "height.base_elevation_m": 0,
    "height.eave_elevation_m": 2.5,
    "height.top_elevation_m": 4.2,
  };
  const block = {
    ring: [
      [174.78, -41.29],
      [174.7801, -41.29],
      [174.7801, -41.2901],
    ],
    eave_m: 2.5,
    top_m: 4.2,
    roof: "gable",
    ridge_bearing_deg: null,
  };
  const withBlocks = byKey(run([], single, { ...low, "form.blocks": [block] }));
  const without = byKey(run([], single, low));
  const floor = (e: ReturnType<typeof byKey>) =>
    Object.values(e["form.frame"]!.value as Record<string, { first_floor_m: number }>)[0]!.first_floor_m;
  expect(floor(without)).toBe(0.6);
  expect(floor(withBlocks)).toBe(0.3);
  const parts = (e: ReturnType<typeof byKey>) =>
    Object.values((e.house!.value as { parts: { part: Record<string, unknown> }[] }).parts).map(
      (x) => x.part,
    );
  const doorPart = parts(withBlocks).find((p) => p.kind === "door")!;
  expect(0.3 + (doorPart.v as number) + (doorPart.h as number)).toBeLessThan(2.5);
  const windows = parts(withBlocks).filter((p) => p.kind === "window");
  expect(windows.length).toBeGreaterThan(0);
  for (const w of windows) expect(w.h as number).toBeGreaterThanOrEqual(0.8);
});
