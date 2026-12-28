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
  sidewalk_m: 1.5,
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
  const shed = box(-2, 3, 2, 5.5);
  const lot = box(-10, 4, 10, 30);
  const input = base({ others: [shed, houses[0]!, houses[2]!], lot });
  const w = estimateWalks(input, estimateDoors(input))[0]!;
  expect(w.reaches_sidewalk).toBe(true);
  expect(crosses(w.path.slice(1), shed)).toBe(false);
  for (const p of w.path) expect(pointInRing(p, lot) || distToRing(p, lot) < 0.6).toBe(true);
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
