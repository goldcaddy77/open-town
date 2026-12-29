import { expect, test } from "bun:test";
import { projector } from "@opentown/contracts";
import { entranceNote } from "../../engine/src/inspect";
import { estimate } from "../src/estimators";
import {
  distToRing,
  type EntranceInput,
  estimateDoors,
  estimateWalks,
  type NearRoad,
  pointInRing,
  windowsClearOfDoors,
} from "../src/estimators/entrances";

type Pt = [number, number];
const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];
// An invented street running east to west along the north-south line n = 0; houses stand on its
// north side facing south (bearing 180), 4 m apart, set back 8 m from the street's centre.
const street: NearRoad = {
  line: [
    [-60, 0],
    [60, 0],
  ],
  surface_width_m: 6,
  sidewalk_left_m: 1.5,
  sidewalk_right_m: 1.5,
};
const houses = [box(-26, 8, -14, 18), box(-6, 8, 6, 18), box(14, 8, 26, 18)];
const base = (over: Partial<EntranceInput> = {}): EntranceInput => ({
  ring: houses[1]!,
  front_bearing_deg: 180,
  homes: [{ span: null }],
  others: [houses[0]!, houses[2]!],
  roads: [street],
  foundation_m: 0.6,
  ...over,
});

const crosses = (path: Pt[], ring: Pt[]) => {
  for (let i = 0; i + 1 < path.length; i++)
    for (let t = 0; t <= 1; t += 0.02) {
      const p: Pt = [
        path[i]![0] + (path[i + 1]![0] - path[i]![0]) * t,
        path[i]![1] + (path[i + 1]![1] - path[i]![1]) * t,
      ];
      if (pointInRing(p, ring)) return true;
    }
  return false;
};

test("a single home gets one door on the wall facing the street, with steps for the raised floor", () => {
  const [d] = estimateDoors(base());
  expect(d).toMatchObject({ home: 0, e: 0, n: 8, bearing_deg: 180 });
  expect(d!.steps).toBe(4);
  expect(d!.rise_m).toBe(0.6);
  expect(estimateDoors(base({ foundation_m: 0 }))[0]!.steps).toBe(0);
  expect(estimateDoors(base({ front_bearing_deg: null }))).toEqual([]);
});

test("a two-family gets one door per home, each on its own half of the front", () => {
  const side = base({
    homes: [{ span: [0, 0.5] }, { span: [0.5, 1] }],
  });
  const doors = estimateDoors(side);
  expect(doors.map((d) => d.home)).toEqual([0, 1]);
  // Facing south, the front runs west to east in the building's own terms (axis 270): span 0 is east.
  expect(doors.map((d) => d.e)).toEqual([3, -3]);
  expect(doors.every((d) => d.n === 8)).toBe(true);
});

test("every walk reaches the sidewalk's edge and crosses no building", () => {
  for (const ring of houses) {
    const input = base({ ring, others: houses.filter((h) => h !== ring) });
    const walks = estimateWalks(input, estimateDoors(input));
    expect(walks).toHaveLength(1);
    const w = walks[0]!;
    expect(w.reaches_sidewalk).toBe(true);
    const end = w.path.at(-1)!;
    // The street is 6 m wide with a 1.5 m sidewalk, so the edge is 4.5 m from the centreline.
    expect(end[1]).toBeCloseTo(4.5, 1);
    for (const o of houses) expect(crosses(w.path.slice(1), o)).toBe(false);
  }
});

test("a walk shifts along the street to clear a building in its way, and never enters a neighbour's lot", () => {
  // A shed stands straight in front of the door.
  const shed = box(-1, 3, 1, 5.5);
  const lots = [box(-30, 4, -10, 30), box(10, 4, 30, 30)];
  const input = base({ others: [shed, houses[0]!, houses[2]!], lots });
  const w = estimateWalks(input, estimateDoors(input))[0]!;
  expect(w.reaches_sidewalk).toBe(true);
  expect(crosses(w.path.slice(1), shed)).toBe(false);
  // The whole 1 m strip, not just its centre line, stays out of both neighbour lots.
  for (let i = 1; i < w.path.length; i++)
    for (let t = 0; t <= 1; t += 0.05) {
      const a = w.path[i - 1]!;
      const b = w.path[i]!;
      const p: Pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      for (const lot of lots) expect(pointInRing(p, lot) || distToRing(p, lot) < 0.5).toBe(false);
    }
  expect(w.path.at(-1)![0]).not.toBe(0);
});

test("with no lot given, a walk stays nearer its own house than the neighbour's", () => {
  // A neighbour whose wall is 1 m off the middle house's corner pulls the walk's allowance in.
  const close = [box(-6, 8, 6, 18), box(7, 8, 19, 18)];
  const input = base({ ring: close[0]!, others: [close[1]!] });
  const w = estimateWalks(input, estimateDoors(input))[0]!;
  for (let i = 1; i < w.path.length; i++)
    for (let t = 0; t <= 1; t += 0.05) {
      const a = w.path[i - 1]!;
      const b = w.path[i]!;
      const p: Pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      expect(distToRing(p, close[0]!)).toBeLessThanOrEqual(distToRing(p, close[1]!) + 1e-6);
    }
});

// The same estimate through estimate(): the published fields, and another source replacing them.
const frame = projector({ lon: -71, lat: 42, h_m: 0 });
const building = (values: Record<string, unknown>) => ({
  entity_id: "b1",
  stable_key: "k1",
  ring: houses[1]!,
  front_bearing_deg: 180,
  site: { others: [houses[0]!, houses[2]!], roads: [street] },
  values: { "structure.kind": "building", ...values },
});
const keys = (e: ReturnType<typeof estimate>) => Object.fromEntries(e.map((x) => [x.key, x.value]));

test("door position, door style and walk path are fields an estimate fills only when nothing else does", () => {
  const est = keys(estimate({ settings: {}, frame, buildings: [building({})] }));
  expect(est["door.positions"]).toHaveLength(1);
  expect(est["door.style"]).toMatchObject({ material: "wood" });
  const walk = (est["front_walk.paths"] as { path: Pt[]; material: string; width_m: number }[])[0]!;
  expect(walk).toMatchObject({ material: "concrete", width_m: 1, reaches_sidewalk: true });
  // The path is longitude and latitude, and starts at the door.
  const door = (est["door.positions"] as { position: Pt }[])[0]!.position;
  expect(walk.path[0]).toEqual(door);

  // A door and a walk from another source (a measurement, a photo) replace the estimates as given.
  const doorAt: Pt = frame.toLonLat(-4, 8, 0).slice(0, 2) as Pt;
  const walkPath: Pt[] = [doorAt, frame.toLonLat(-4, 0, 0).slice(0, 2) as Pt];
  const given = {
    "door.positions": [{ home: 0, position: doorAt, bearing_deg: 180, steps: 2, rise_m: 0.3 }],
    "door.style": { material: "painted", color: "#336699", width_m: 0.9, height_m: 2.0 },
    "front_walk.paths": [{ home: 0, path: walkPath, material: "brick", width_m: 1.2 }],
  };
  const out = estimate({ settings: {}, frame, buildings: [building(given)] });
  expect(out.filter((x) => x.key in given)).toEqual([]);
});

test("a replaced door moves the estimated walk to start from it", () => {
  const doorAt: Pt = frame.toLonLat(-4, 8, 0).slice(0, 2) as Pt;
  const out = keys(
    estimate({
      settings: {},
      frame,
      buildings: [
        building({
          "door.positions": [{ home: 0, position: doorAt, bearing_deg: 180, steps: 0, rise_m: 0 }],
        }),
      ],
    }),
  );
  expect(out["door.positions"]).toBeUndefined();
  const walk = (out["front_walk.paths"] as { path: Pt[] }[])[0]!;
  expect(walk.path[0]![0]).toBeCloseTo(doorAt[0], 6);
  expect(walk.path[0]![1]).toBeCloseTo(doorAt[1], 6);
});

test("the tap panel says which of the door and the walk are estimates", () => {
  const e = ["estimated", "low"];
  const m = ["measured", "high"];
  expect(entranceNote({ "door.positions": e, "front_walk.paths": e })).toBe("Door and walk are estimated.");
  expect(entranceNote({ "door.positions": m, "front_walk.paths": e })).toBe("Walk is estimated.");
  expect(entranceNote({ "door.positions": e, "front_walk.paths": m })).toBe("Door is estimated.");
  expect(entranceNote({ "door.positions": m, "front_walk.paths": m })).toBeNull();
  expect(entranceNote({})).toBeNull();
});

test("a walk keeps its whole width clear of a building beside it", () => {
  // A neighbour's wall 0.35 m from the door's line would put the strip's edge inside it.
  const close = [box(-6, 8, 6, 18), box(0.35, 1, 5, 5)];
  const input = base({ ring: close[0]!, others: [close[1]!] });
  const w = estimateWalks(input, estimateDoors(input))[0]!;
  expect(w.reaches_sidewalk).toBe(true);
  for (let i = 1; i < w.path.length; i++)
    for (let t = 0; t <= 1; t += 0.05) {
      const a = w.path[i - 1]!;
      const b = w.path[i]!;
      expect(distToRing([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], close[1]!)).toBeGreaterThan(
        0.5,
      );
    }
});

test("a lot that ends at the right of way does not stop a walk on the strip before the sidewalk", () => {
  // The neighbours' lots end 3 m from the centreline, short of the sidewalk's edge at 4.5 m.
  const lots = [box(-30, 3, -10, 30), box(10, 3, 30, 30)];
  const input = base({ lots });
  const w = estimateWalks(input, estimateDoors(input))[0]!;
  expect(w.reaches_sidewalk).toBe(true);
  expect(w.path.at(-1)![1]).toBeCloseTo(4.5, 1);
});

test("a house turned from the street has its door on the wall it stands on, facing out from that wall", () => {
  // A square turned 30 degrees, with the street's facing 180: the door faces the wall's own normal.
  const a = (30 * Math.PI) / 180;
  const turned: Pt[] = box(-6, 8, 6, 18).map(([x, y]) => [
    x * Math.cos(a) - y * Math.sin(a),
    x * Math.sin(a) + y * Math.cos(a),
  ]);
  const [d] = estimateDoors(base({ ring: turned }));
  expect(d!.bearing_deg).toBeCloseTo(150, 0);
});

test("a road with a sidewalk on one side only ends the walk at the pavement edge on the bare side", () => {
  const bare: NearRoad = { ...street, sidewalk_left_m: null, sidewalk_right_m: null };
  const w = estimateWalks(base({ roads: [bare] }), estimateDoors(base()))[0]!;
  // Surface 6 m wide and no sidewalk: the walk meets the pavement edge, 3 m from the centreline.
  expect(w.path.at(-1)![1]).toBeCloseTo(3, 1);
  // The line runs west to east, so the north side is on its left: a left-only sidewalk reaches 4.5 m.
  const left: NearRoad = { ...street, sidewalk_left_m: 1.5, sidewalk_right_m: null };
  expect(estimateWalks(base({ roads: [left] }), estimateDoors(base()))[0]!.path.at(-1)![1]).toBeCloseTo(
    4.5,
    1,
  );
});

test("homes stacked behind a narrow front share the doors that fit", () => {
  const stack = base({ ring: box(-2, 8, 2, 18), homes: Array.from({ length: 6 }, () => ({ span: null })) });
  const doors = estimateDoors(stack);
  expect(doors.length).toBeLessThan(6);
  expect(doors.every((d) => d.home === null)).toBe(true);
  const xs = doors.map((d) => d.e).sort((p, q) => p - q);
  for (let i = 1; i < xs.length; i++) expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(1.8);
});

test("an unmeasured road ends the walk at the default pavement edge, with no invented sidewalk", () => {
  const bare: NearRoad = { ...street, surface_width_m: null, sidewalk_left_m: null, sidewalk_right_m: null };
  const w = estimateWalks(base({ roads: [bare] }), estimateDoors(base()))[0]!;
  // The default surface is 7 m wide, matching the road drawing, so the edge is 3.5 m from the centreline.
  expect(w.path.at(-1)![1]).toBeCloseTo(3.5, 1);
});

test("side-by-side homes with no known sides own no door", () => {
  const input = base({ homes: [{ span: null }, { span: null }], arrangement: "side_by_side" });
  const doors = estimateDoors(input);
  expect(doors).toHaveLength(2);
  expect(doors.map((d) => d.home)).toEqual([null, null]);
  // With sides known, each door still belongs to its home; stacked homes keep their own door.
  expect(estimateDoors(base({ homes: [{ span: [0, 0.5] }, { span: [0.5, 1] }] })).map((d) => d.home)).toEqual(
    [0, 1],
  );
  expect(
    estimateDoors(base({ homes: [{ span: null }, { span: null }], arrangement: "stacked" })).map(
      (d) => d.home,
    ),
  ).toEqual([0, 1]);
});

test("no door overlaps a window, on a front with one door and on a front with two", () => {
  // Facing south the run starts at the east end and runs west: a window at x metres is x metres west of it.
  const fromEast = (ring: Pt[], doors: { e: number }[], at: number[]) => {
    const east = Math.max(...ring.map((p) => p[0]));
    return Math.min(
      ...at.flatMap((x) => doors.map((d) => Math.abs(east - x - d.e))),
      Number.POSITIVE_INFINITY,
    );
  };
  // One door on a 12 m front with three bays: the middle bay's window would sit on the door.
  const one = base();
  const d1 = estimateDoors(one);
  const w1 = windowsClearOfDoors(one.ring, 180, d1, 3, 1);
  expect(w1.at_m.length).toBeGreaterThanOrEqual(2);
  expect(fromEast(one.ring, d1, w1.at_m)).toBeGreaterThanOrEqual((1 + 0.9) / 2);
  // Two doors on a narrow 6 m front, two bays: each window would sit on a door.
  const narrow = base({ ring: box(-3, 8, 3, 18), homes: [{ span: [0, 0.5] }, { span: [0.5, 1] }] });
  const d2 = estimateDoors(narrow);
  expect(d2).toHaveLength(2);
  const w2 = windowsClearOfDoors(narrow.ring, 180, d2, 2, 1);
  expect(fromEast(narrow.ring, d2, w2.at_m)).toBeGreaterThanOrEqual((1 + 0.9) / 2);
  // The doors are never the thing that moved.
  expect(d2.map((d) => d.e)).toEqual([1.5, -1.5]);
  // Without any door, every bay keeps its window.
  expect(windowsClearOfDoors(one.ring, 180, [], 3, 1).at_m).toHaveLength(3);
});

test("estimate() publishes only windows that clear the doors", () => {
  const out = keys(estimate({ settings: {}, frame, buildings: [building({})] }));
  const open = out["openings.front"] as { windows_per_storey: number; windows_at_m: number[] };
  // Upper storeys have no door, so they keep every bay; the ground floor loses the ones a door stands in.
  expect(open.windows_per_storey).toBeGreaterThanOrEqual(open.windows_at_m.length);
  const door = (out["door.positions"] as { position: Pt }[])[0]!.position;
  const [de] = frame.toLocal(door[0], door[1], 0);
  const east = Math.max(...houses[1]!.map((p) => p[0]));
  for (const x of open.windows_at_m) expect(Math.abs(east - x - de!)).toBeGreaterThanOrEqual(0.95);
});

test("a building outside every published area gets no parts, only massing", () => {
  const out = keys(
    estimate({
      settings: {},
      frame,
      buildings: [
        {
          ...building({}),
          in_published_area: false,
          homes: { records: [], inside: [], neighbours: [], source_id: null },
        },
      ],
    }),
  );
  for (const k of ["homes", "door.positions", "door.style", "front_walk.paths", "openings.front"])
    expect(k in out).toBe(false);
  expect(out["roof.form"]).toBeDefined();
  expect(
    keys(estimate({ settings: {}, frame, buildings: [{ ...building({}), in_published_area: true }] }))[
      "door.positions"
    ],
  ).toBeDefined();
});

test("a step rise outside a walkable range is clamped", () => {
  expect(estimateDoors(base({ step_rise_m: 0 }))[0]!.steps).toBe(6);
  expect(estimateDoors(base({ step_rise_m: 5 }))[0]!.steps).toBe(3);
  expect(estimateDoors(base({ step_rise_m: Number.NaN }))[0]!.steps).toBe(4);
});

test("the short stub from a door to its stoop keeps its width clear", () => {
  // A road so wide the stoop already sits inside the sidewalk's edge, so the stub is the whole walk.
  const wide: NearRoad = { ...street, surface_width_m: 14 };
  const door = estimateDoors(base({ roads: [wide] }));
  const clearWalk = estimateWalks(base({ roads: [wide] }), door)[0]!;
  expect(clearWalk.reaches_sidewalk).toBe(true);
  // A post beside the stub, clear of its foot but not of its middle.
  const post = box(-0.1, 7.6, 0.1, 7.9);
  const blocked = estimateWalks(base({ roads: [wide], others: [post] }), door)[0]!;
  expect(blocked.reaches_sidewalk).toBe(false);
});
