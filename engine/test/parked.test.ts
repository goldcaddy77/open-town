// Parked cars: where a whole car may stand is worked out by rule (`src/parked.ts`), and which spaces hold which car is
// Open Cambridge's own draw (`viewer/parked-cars.mjs`, loaded through `src/render/parked-cars.ts`). Every car of the
// invented town is checked against every rule, each rule is shown to take out the car it must, the town's fill of 0
// draws none, and the drawing keeps to one draw for each kind, the far cars out and the phone's limits.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ChunkFeature, projector, type RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import {
  CAR_HALF_LENGTH_M,
  CAR_HALF_WIDTH_M,
  type Clearances,
  JUNCTION_REACH_M,
  type ParkedRoad,
  planParking,
  type Rect,
  rectCorners,
  rectHitsCircle,
  rectHitsRing,
  rectsOverlap,
} from "../src/parked";
import { drivesOnOf, fillOf, parkedPlanOf, parkedRoadsOf, wantsParked } from "../src/recipes/parked";
import {
  type RecipeContext,
  standingDrivewayRings,
  standingFootprints,
  standingPostPoints,
} from "../src/recipes/types";
import {
  DESKTOP,
  loadTheirCars,
  type ParkedCar,
  ParkedCars,
  PHONE,
  parkedCarsIn,
  theirCarsIfLoaded,
} from "../src/render/parked-cars";

// ---- The invented town: its streets and houses, read from the fixture's own files, in local metres.
const DATA = join(import.meta.dir, "../../tests/fixtures/packs/zz-testville/data");
const P = projector({ lon: 174.7805, lat: -41.2905, h_m: 0 });
const at = (e: number, n: number) => P.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const read = (file: string) =>
  JSON.parse(readFileSync(join(DATA, file), "utf8")).features as {
    geometry: { coordinates: number[][][] };
    properties: Record<string, unknown>;
  }[];
const local = (c: number[]): [number, number] => P.toLocal(c[0]!, c[1]!, 0).slice(0, 2) as [number, number];

const roadFeatures = (): ChunkFeature[] =>
  read("streets.geojson").map((f) => ({
    type: "Feature",
    geometry: f.geometry,
    properties: {
      _id: f.properties.seg,
      "road.name": f.properties.label,
      "road.surface_width_m": f.properties.carriage_m,
      "road.sidewalk_left_m": f.properties.footpath_l,
      "road.sidewalk_right_m": f.properties.footpath_r,
    },
  })) as unknown as ChunkFeature[];
const houseRings = (): [number, number][][] =>
  read("structures.geojson").map((f) => f.geometry.coordinates[0]!.map(local));

const spec = { recipe: "ribbon", parked: true } as RenderSpec;
const ctxOf = (extra: Partial<RecipeContext> = {}): RecipeContext => ({
  frame: P,
  settings: {},
  materials: {},
  hash: () => 0,
  lowPower: false,
  groundHeight: () => 0,
  ...extra,
});
const roads = parkedRoadsOf(roadFeatures(), spec, ctxOf());
const theirs = await loadTheirCars();

const rectOf = (c: ParkedCar): Rect => ({
  x: c.e,
  y: c.n,
  dx: c.dx,
  dy: c.dy,
  hl: c.lengthM / 2,
  hw: c.widthM / 2,
});
const ring = (r: Rect): [number, number][] => rectCorners(r).map((p) => [p[0], p[1]]);
/** The cars of a plan at full fill: every space that is free, as Open Cambridge's draw places them. */
const carsOf = (clear: Clearances, fill = 1) => parkedCarsIn(theirs, planParking(roads, clear), fill);
const NONE: Clearances = { footprints: [], driveways: [], trees: [], posts: [] };

// ---- The helpers every rule stands on, on cases whose answer is plain.
test("a footprint meets a ring, a circle or another footprint only where they really touch", () => {
  const car: Rect = { x: 0, y: 0, dx: 1, dy: 0, hl: 2, hw: 1 };
  const square = (cx: number, cy: number, h: number): [number, number][] => [
    [cx - h, cy - h],
    [cx + h, cy - h],
    [cx + h, cy + h],
    [cx - h, cy + h],
  ];
  expect(rectHitsRing(car, square(0, 0, 0.2))).toBe(true); // a ring inside the car
  expect(rectHitsRing(car, square(0, 0, 9))).toBe(true); // a ring round the car
  expect(rectHitsRing(car, square(2.9, 0, 1))).toBe(true); // a ring across the car's end
  expect(rectHitsRing(car, square(6, 0, 1))).toBe(false);
  expect(rectHitsRing(car, square(0, 3, 1), 0)).toBe(false); // 1 m of air
  expect(rectHitsRing(car, square(0, 3, 1), 1.1)).toBe(true); // a margin wider than the air
  expect(rectHitsRing({ ...car, dx: 0, dy: 1 }, square(3, 0, 1))).toBe(false); // turned, it is clear of it
  expect(rectHitsCircle(car, [3, 0], 1.01)).toBe(true);
  expect(rectHitsCircle(car, [3, 0], 0.99)).toBe(false);
  expect(rectHitsCircle(car, [2.8, 1.8], 1)).toBe(false); // off the corner, beyond its radius
  expect(rectsOverlap(car, { ...car, x: 3.9 })).toBe(true);
  expect(rectsOverlap(car, { ...car, x: 4.1 })).toBe(false);
  expect(rectsOverlap(car, { x: 1, y: 0, dx: 0, dy: 1, hl: 2, hw: 1 })).toBe(true); // crossed
});

// ---- Every car of the invented town.
/** The unit direction from the nearest road to a car: the way from the road out to the houses. */
function outward(c: ParkedCar): { x: number; y: number } {
  let best = { d: Infinity, x: 0, y: 0 };
  for (const road of roads)
    for (let i = 1; i < road.line.length; i++) {
      const [a, b] = [road.line[i - 1]!, road.line[i]!];
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const t = Math.max(0, Math.min(1, ((c.e - a[0]) * dx + (c.n - a[1]) * dy) / (dx * dx + dy * dy)));
      const [vx, vy] = [c.e - a[0] - dx * t, c.n - a[1] - dy * t];
      if (Math.hypot(vx, vy) < best.d)
        best = { d: Math.hypot(vx, vy), x: vx / Math.hypot(vx, vy), y: vy / Math.hypot(vx, vy) };
    }
  return best;
}

/** Some of everything that stands in the way, each on top of a car the town would otherwise have. */
function obstaclesOver(cars: ParkedCar[]) {
  const [house, drive, tree, pole] = [cars[2]!, cars[6]!, cars[10]!, cars[14]!];
  /** A rectangle `hl` long along a car and `hw` deep across it, its middle `across` out from the car's middle. */
  const box = (c: ParkedCar, across: number, hl: number, hw: number): [number, number][] => {
    const o = outward(c);
    return ring({ x: c.e + o.x * across, y: c.n + o.y * across, dx: c.dx, dy: c.dy, hl, hw });
  };
  return {
    // A house that stands on the curb.
    footprints: [box(house, 0, 3, 2)],
    // A drive from the middle of the sidewalk back to the houses, whose outline is 1.5 m clear of the car: what takes
    // the car is the strip in front of it.
    driveways: [box(drive, 5.65, 1.5, 3)],
    trees: [[tree.e, tree.n] as [number, number]],
    posts: [[pole.e + pole.dx * 2.6, pole.n + pole.dy * 2.6] as [number, number]],
    placed: { house, driveway: drive, tree, pole },
  };
}

test("no car of the invented town stands on a walk, a crossing, a corner, in front of a driveway, or through a house, tree or pole", () => {
  const base = carsOf(NONE);
  expect(base.length).toBeGreaterThan(40);
  const over = obstaclesOver(base);
  const clear: Clearances = {
    footprints: [...houseRings(), ...over.footprints],
    driveways: over.driveways,
    trees: over.trees,
    posts: over.posts,
  };
  const cars = carsOf(clear);
  // The things in the way did take cars out, and left the rest of the town's cars alone.
  expect(cars.length).toBeLessThan(base.length);
  expect(cars.length).toBeGreaterThan(base.length - 12);
  const key = (c: ParkedCar) => `${c.e.toFixed(2)},${c.n.toFixed(2)}`;
  for (const c of Object.values(over.placed)) expect(cars.map(key)).not.toContain(key(c));

  // The roads' joints and crossings: where a side road meets another, and where two pieces of one street meet.
  const corners: { at: [number, number]; radius: number }[] = [
    { at: [0, 0], radius: 4.5 + 5 }, // the wider road's half width and the curb's round
  ];
  cars.forEach((c, i) => {
    const r = rectOf(c);
    const where = `car ${i} at ${key(c)}`;
    // Not on a walk: no corner of the body lies between a road's paving and the outer edge of its sidewalk.
    for (const p of rectCorners(r))
      for (const road of roads) {
        const d = distanceToRoad(road, p);
        expect(d <= road.half || d > road.reach, `${where} has a corner on the walk of ${road.id}`).toBe(
          true,
        );
      }
    // Not in a crossing or a corner.
    for (const k of corners)
      expect(rectHitsCircle(r, k.at, k.radius), `${where} is in the corner at ${k.at}`).toBe(false);
    // Not through a house, in front of a driveway, or through a tree or a pole.
    for (const h of clear.footprints) expect(rectHitsRing(r, h), `${where} is through a house`).toBe(false);
    for (const d of clear.driveways) expect(rectHitsRing(r, d), `${where} is on a driveway`).toBe(false);
    for (const t of clear.trees) expect(rectHitsCircle(r, t, 0.5), `${where} is through a tree`).toBe(false);
    for (const t of clear.posts) expect(rectHitsCircle(r, t, 0.3), `${where} is through a pole`).toBe(false);
    for (const o of cars.slice(i + 1))
      expect(rectsOverlap(r, rectOf(o)), `${where} overlaps a car`).toBe(false);
  });
});

function distanceToRoad(road: ParkedRoad, p: readonly [number, number]): number {
  let best = Infinity;
  for (let i = 1; i < road.line.length; i++) {
    const [a, b] = [road.line[i - 1]!, road.line[i]!];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t));
  }
  return best;
}

test("each kind of thing in the way takes out the car it would meet, and only that one", () => {
  const base = carsOf(NONE);
  const over = obstaclesOver(base);
  const key = (c: ParkedCar) => `${c.e.toFixed(2)},${c.n.toFixed(2)}`;
  const alone: Record<string, Clearances> = {
    house: { ...NONE, footprints: over.footprints },
    driveway: { ...NONE, driveways: over.driveways },
    tree: { ...NONE, trees: over.trees },
    pole: { ...NONE, posts: over.posts },
  };
  for (const [name, clear] of Object.entries(alone)) {
    const gone = base.filter((c) => !carsOf(clear).some((k) => key(k) === key(c)));
    expect(gone.length, `${name} took out no car, or several`).toBeGreaterThanOrEqual(1);
    expect(gone.length, `${name} took out too many cars`).toBeLessThanOrEqual(2);
    expect(gone.map(key), name).toContain(key(over.placed[name as keyof typeof over.placed]));
  }
});

test("a driveway keeps the strip in front of it clear, and only the strip of its own", () => {
  const base = carsOf(NONE);
  const key = (c: ParkedCar) => `${c.e.toFixed(2)},${c.n.toFixed(2)}`;
  // A pad from the middle of the sidewalk back to the houses: its outline is clear of the car, the strip in front of it is not.
  const car = base.find((c) => c.n < -1 && c.n > -4 && c.e < -40 && c.e > -100)!;
  const pad = (side: number): [number, number][] => [
    [car.e - 1.5, side * 5],
    [car.e + 1.5, side * 5],
    [car.e + 1.5, side * 11],
    [car.e - 1.5, side * 11],
  ];
  const south = carsOf({ ...NONE, driveways: [pad(-1)] }).map(key);
  const north = carsOf({ ...NONE, driveways: [pad(1)] }).map(key);
  expect(south).not.toContain(key(car));
  // Its neighbours a space away stand; and the same drive on the other side takes the cars over there, not this one.
  expect(base.length - south.length).toBe(1);
  expect(north).toContain(key(car));
  expect(base.length - north.length).toBe(1);
});

test("the corner and the crosswalk keep a car back from the side road by a car's length and more", () => {
  const near = carsOf(NONE).filter((c) => Math.hypot(c.e, c.n) < 30);
  const widest = 4.5; // the side road's half width
  for (const c of near)
    expect(rectHitsCircle(rectOf(c), [0, 0], widest + JUNCTION_REACH_M - 0.01)).toBe(false);
  expect(CAR_HALF_LENGTH_M).toBeGreaterThan(3);
  expect(CAR_HALF_WIDTH_M).toBeGreaterThan(1);
});

test("a road too narrow to leave a lane between the rows has no cars, and a bridge has none", () => {
  const narrow = parkedRoadsOf(
    roadFeatures().map((f) => ({ ...f, properties: { ...f.properties, "road.surface_width_m": 5 } })),
    spec,
    ctxOf(),
  );
  expect(planParking(narrow)).toEqual([]);
  const bridge = parkedRoadsOf(
    roadFeatures().map((f) => ({ ...f, properties: { ...f.properties, "road.bridge": true } })),
    spec,
    ctxOf(),
  );
  expect(bridge).toEqual([]);
});

test("the same town gives the same rows and the same cars, and a town that drives on the left faces them the other way", () => {
  const rows = planParking(roads);
  expect(planParking(roads)).toEqual(rows);
  expect(parkedCarsIn(theirs, rows, 0.6)).toEqual(parkedCarsIn(theirs, rows, 0.6));
  const right = parkedCarsIn(theirs, planParking(roads, NONE, "right"), 1).filter(
    (c) => c.n < -1 && c.n > -4 && c.e < -40,
  );
  const left = parkedCarsIn(theirs, planParking(roads, NONE, "left"), 1).filter(
    (c) => c.n < -1 && c.n > -4 && c.e < -40,
  );
  expect(right.length).toBeGreaterThan(0);
  // On the south side of an east-west road, the right-hand town faces east, the left-hand town west.
  expect(right.every((c) => c.dx > 0.9)).toBe(true);
  expect(left.every((c) => c.dx < -0.9)).toBe(true);
});

// ---- The town's setting.
test("the town's fill is read as a number from 0 to 1, and 0 draws no car and loads nothing", () => {
  expect(fillOf({})).toBe(0.5);
  expect(fillOf({ "parked.fill": 0.25 })).toBe(0.25);
  expect(fillOf({ "parked.fill": 0 })).toBe(0);
  expect(fillOf({ "parked.fill": 7 })).toBe(1);
  expect(fillOf({ "parked.fill": -1 })).toBe(0);
  expect(fillOf({ "parked.fill": "0.4" })).toBe(0.4);
  for (const bad of ["lots", null, true, Number.NaN, ""]) expect(fillOf({ "parked.fill": bad })).toBe(0.5);
  expect(drivesOnOf({ "parked.drives_on": "left" })).toBe("left");
  expect(drivesOnOf({ "parked.drives_on": "sideways" })).toBe("right");

  expect(wantsParked(spec)).toBe(true);
  expect(wantsParked({ recipe: "ribbon" } as RenderSpec)).toBe(false);
  expect(parkedPlanOf(roadFeatures(), spec, ctxOf({ settings: { "parked.fill": 0 } }), NONE)).toBeNull();
  expect(parkedCarsIn(theirs, planParking(roads), 0)).toEqual([]);
  const some = parkedPlanOf(roadFeatures(), spec, ctxOf({ settings: { "parked.fill": 1 } }), NONE);
  expect(some?.fill).toBe(1);
  expect(some?.rows.length).toBeGreaterThan(0);
  // A fuller street has more cars, and the same spaces are taken each time.
  const count = (f: number) => parkedCarsIn(theirs, planParking(roads), f).length;
  expect(count(0.2)).toBeLessThan(count(0.6));
  expect(count(0.6)).toBeLessThanOrEqual(count(1));
});

test("the plan keeps cars off what the town holds: houses, driveways, trees and posts", () => {
  const spaces = (clear: Partial<Clearances>) =>
    parkedPlanOf(roadFeatures(), spec, ctxOf({ settings: { "parked.fill": 1 } }), {
      ...NONE,
      ...clear,
    })!.rows.reduce((n, r) => n + r.spaces.length, 0);
  const free = spaces({});
  const on = (e: number, n: number): [number, number][] => [
    [e - 2, n - 1],
    [e + 2, n - 1],
    [e + 2, n + 1],
    [e - 2, n + 1],
  ];
  expect(spaces({ footprints: [on(-60, -2.4)] })).toBeLessThan(free);
  expect(spaces({ driveways: [on(-60, -6)] })).toBeLessThan(free);
  expect(spaces({ trees: [[-60, -2.4]] })).toBeLessThan(free);
  expect(spaces({ posts: [[-60, -2.4]] })).toBeLessThan(free);
  // A thing far from every road takes none.
  expect(spaces({ trees: [[-60, 90]], posts: [[-60, 90]], footprints: [on(-60, 90)] })).toBe(free);
});

test("a driveway a whole car fits in holds one, inside its outline; a short one, or one with a tree in it, holds none", () => {
  const drive = (e: number, n: number, length: number, width = 3): [number, number][] => [
    [e, n],
    [e + width, n],
    [e + width, n + length],
    [e, n + length],
  ];
  const inDrive = (clear: Partial<Clearances>) =>
    carsOf({ ...NONE, ...clear }).filter((c) => c.n > 5 && c.e < -65 && c.e > -73);
  const inDrive2 = (clear: Partial<Clearances>) =>
    carsOf({ ...NONE, ...clear }).filter((c) => c.n < -5 && c.e < -65 && c.e > -73);
  const long = drive(-70, 6, 10);
  const cars = inDrive({ driveways: [long] });
  expect(cars).toHaveLength(1);
  const car = cars[0]!;
  // The whole body lies inside the drive, and its nose points down the drive.
  for (const p of rectCorners(rectOf(car)))
    expect(rectHitsRing({ x: p[0], y: p[1], dx: 1, dy: 0, hl: 0, hw: 0 }, long)).toBe(true);
  expect(Math.abs(car.dy)).toBeGreaterThan(0.99);
  expect(inDrive({ driveways: [drive(-70, 6, 5)] })).toEqual([]);
  expect(inDrive({ driveways: [drive(-70, 6, 10, 2)] })).toEqual([]);
  expect(inDrive({ driveways: [long], trees: [[-68.5, 11]] })).toEqual([]);
  expect(inDrive({ driveways: [long], footprints: [drive(-70, 14.4, 5)] })).toEqual([]);
  // A drive that runs across the sidewalk: the car stands behind it, or there is none, and no part of it is on the walk.
  const walk = roads[0]!.reach;
  const fromCurb = inDrive2({ driveways: [drive(-70, -13, 10)] });
  expect(fromCurb).toHaveLength(1);
  for (const c of fromCurb)
    for (const p of rectCorners(rectOf(c))) expect(Math.abs(p[1])).toBeGreaterThan(walk);
  expect(inDrive2({ driveways: [drive(-70, -11, 8)] })).toEqual([]);
  // The same drive gives the same car again.
  expect(inDrive({ driveways: [long] })).toEqual(cars);
});

test("houses, driveways, trees and poles are read from the layers' features, whatever order the layers stand in", () => {
  const point = {
    type: "Feature",
    geometry: { type: "Point", coordinates: at(5, 5) },
    properties: {},
  } as unknown as ChunkFeature;
  const shape = {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [[at(0, 0), at(4, 0), at(4, 4), at(0, 4), at(0, 0)]] },
    properties: {},
  } as unknown as ChunkFeature;
  const layers = [
    { key: "poles", entity_kind: "pole", render: { recipe: "pole" } },
    { key: "props", entity_kind: "prop", render: { recipe: "prop" } },
    { key: "trees", entity_kind: "tree", render: { recipe: "tree" } },
    { key: "homes", entity_kind: "building", render: { recipe: "building" } },
    { key: "drives", entity_kind: "driveway", render: { recipe: "surface" } },
    { key: "nothing", entity_kind: "other" },
  ];
  expect(standingPostPoints(layers, () => [point], P)).toHaveLength(2);
  expect(standingFootprints(layers, () => [shape], P)).toHaveLength(1);
  expect(standingDrivewayRings(layers, () => [shape], P)).toHaveLength(1);
});

// ---- The drawing.
const busy = (lengthM: number): ParkedRoad[] => [
  {
    id: "long",
    name: "",
    line: [
      [0, 0],
      [lengthM, 0],
    ],
    half: 3.75,
    reach: 5.7,
  },
];

test("many cars are one draw for each kind, far ones are left out, and the phone keeps to its limits", () => {
  const rows = planParking(busy(1600));
  const everyCar = parkedCarsIn(theirs, rows, 1).length;
  expect(theirCarsIfLoaded()).not.toBeNull();
  for (const [lowPower, limits] of [
    [true, PHONE],
    [false, DESKTOP],
  ] as const) {
    const cars = new ParkedCars(rows, 1, lowPower, () => 0);
    cars.updateMatrixWorld(true);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(100, 1.6, 0);
    camera.updateMatrixWorld();
    expect(cars.refresh(camera)).toBe(true);
    const meshes = cars.children[0]!.children.filter(
      (c): c is THREE.InstancedMesh => (c as THREE.InstancedMesh).isInstancedMesh,
    );
    const bodies = meshes.filter((m) => m.name.startsWith("Parked ") && !m.name.includes("contact shade"));
    // One draw for each kind (and each close or far version of it), never one for each car.
    expect(new Set(bodies.map((m) => m.name)).size).toBe(bodies.length);
    expect(bodies.length).toBeLessThanOrEqual(8);
    const drawn = bodies.reduce((n, m) => n + m.count, 0);
    // A long street holds far more cars than the limit: only the limit is drawn.
    expect(everyCar).toBeGreaterThan(150);
    expect(drawn).toBe(limits.cars);
    expect(meshes.find((m) => m.name.includes("contact shade"))!.count).toBe(limits.cars);
    // And every one of them is near: none beyond the range, so the far end of the street is left out.
    const m = new THREE.Matrix4();
    const spot = new THREE.Vector3();
    for (const body of bodies)
      for (let i = 0; i < body.count; i++) {
        body.getMatrixAt(i, m);
        spot.setFromMatrixPosition(m).applyMatrix4(cars.matrixWorld);
        expect(Math.hypot(spot.x - 100, spot.z)).toBeLessThanOrEqual(limits.rangeM + 1);
      }
  }
});

test("a camera far from every row asks for nothing and draws nothing", () => {
  const cars = new ParkedCars(planParking(busy(200)), 1, false, () => 0);
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(5000, 1.6, 5000);
  camera.updateMatrixWorld();
  expect(cars.refresh(camera)).toBe(false);
  expect(cars.children).toEqual([]);
});

test("on a bend no corner of a car hangs over the edge of the paving", () => {
  const bend: ParkedRoad = {
    id: "bend",
    name: "",
    line: [
      [0, 0],
      [60, 0],
      [60, 60],
    ],
    half: 3.75,
    reach: 5.7,
  };
  const rows = planParking([bend]);
  const straight = planParking(busy(120));
  const total = (r: typeof rows) => r.reduce((n, x) => n + x.spaces.length, 0);
  // The spaces the outside of the bend cannot hold are left out.
  expect(total(rows)).toBeLessThan(total(straight));
  const cars = parkedCarsIn(theirs, rows, 1);
  expect(cars.length).toBeGreaterThan(10);
  for (const c of cars)
    for (const p of rectCorners(rectOf(c)))
      expect(distanceToRoad(bend, p), `a corner of the car at ${c.e},${c.n}`).toBeLessThanOrEqual(bend.half);
});
