// Rounded corners, on an invented sloping, noisy block: where two streets with sidewalks meet (a T, a cross, a slant of
// 60 degrees, and three streets at one point) the curb follows an arc and the road fills the space outside it, the curb
// ramps down to its lip, one sidewalk runs round, the lawn meets the sidewalk's top, and no edge is left open. Plain
// functions, no browser.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import type * as THREE from "three";
import type { CornerReport } from "../src/corner";
import { Ground, type Pt, segDistance } from "../src/ground";
import { CROWN_M, ribbon, roadWays, straighten, straightenFeature } from "../src/recipes/ribbon";
import type { RecipeContext } from "../src/recipes/types";
import { healSeams } from "../src/seams";
import { clipFeature } from "../src/streaming/street";
import { flatWithin, isFlat, selectLeaves, sharedNodes, strays } from "../src/terrain-lod";
import { openEdges, type Tri } from "./open-edges";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const at = (e: number, n: number) => frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];

const nodeNoise = (i: number, j: number) => {
  const x = Math.sin(i * 12.9898 + j * 78.233) * 43758.5453;
  return 0.04 * (2 * (x - Math.floor(x)) - 1);
};
/** Scan noise of up to 4 cm on the scan's 2 m lattice, bilinear between. */
const noise = (e: number, n: number) => {
  const [i, j] = [Math.floor(e / 2), Math.floor(n / 2)];
  const [u, v] = [e / 2 - i, n / 2 - j];
  return (
    nodeNoise(i, j) * (1 - u) * (1 - v) +
    nodeNoise(i + 1, j) * u * (1 - v) +
    nodeNoise(i, j + 1) * (1 - u) * v +
    nodeNoise(i + 1, j + 1) * u * v
  );
};
const sloped = (e: number, n: number) => 0.06 * e + 0.04 * n + 0.3 * Math.sin(e / 9) + noise(e, n);
const flat = () => 0;

const road = (id: string, pts: Pt[], name = "", extra: Record<string, unknown> = {}): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "LineString", coordinates: pts.map(([e, n]) => at(e, n)) },
    properties: {
      _id: id,
      ...(name ? { "road.name": name } : {}),
      "road.surface_width_m": 7,
      "road.sidewalk_left_m": 2,
      "road.sidewalk_right_m": 2,
      ...extra,
    },
  }) as unknown as ChunkFeature;

const spec = { recipe: "ribbon" } as never;
const HALF_M = 3.5;
const REGION: [Pt, Pt] = [
  [-64, -64],
  [64, 64],
];

const listTriangles = (a: ArrayLike<number>): Tri[] => {
  const out: Tri[] = [];
  for (let k = 0; k + 8 < a.length; k += 9) out.push(Array.from({ length: 9 }, (_, i) => a[k + i]!));
  return out;
};

const grids = new WeakMap<readonly Tri[], Map<string, Tri[]>>();
/** Triangles by 4 m cell of their box, found once for a list. */
function gridOf(tris: readonly Tri[]): Map<string, Tri[]> {
  let grid = grids.get(tris);
  if (grid) return grid;
  grid = new Map();
  for (const t of tris) {
    const xs = [t[0]!, t[3]!, t[6]!];
    const zs = [t[2]!, t[5]!, t[8]!];
    for (let a = Math.floor(Math.min(...xs) / 4); a <= Math.floor(Math.max(...xs) / 4); a++)
      for (let b = Math.floor(Math.min(...zs) / 4); b <= Math.floor(Math.max(...zs) / 4); b++) {
        const list = grid.get(`${a},${b}`);
        if (list) list.push(t);
        else grid.set(`${a},${b}`, [t]);
      }
  }
  grids.set(tris, grid);
  return grid;
}

/** Height of the highest triangle among `tris` over a point (east, north), or null. */
function topOver(tris: readonly Tri[], e: number, n: number): number | null {
  let top: number | null = null;
  for (const t of gridOf(tris).get(`${Math.floor(e / 4)},${Math.floor(-n / 4)}`) ?? []) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = t as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const [an, bn, cn] = [-az, -bz, -cz];
    const d = (bn - cn) * (ax - cx) + (cx - bx) * (an - cn);
    if (Math.abs(d) < 1e-12) continue;
    const u = ((bn - cn) * (e - cx) + (cx - bx) * (n - cn)) / d;
    const v = ((cn - an) * (e - cx) + (ax - cx) * (n - cn)) / d;
    const w = 1 - u - v;
    if (u >= -1e-9 && v >= -1e-9 && w >= -1e-9) top = Math.max(top ?? -Infinity, u * ay + v * by + w * cy);
  }
  return top;
}

/** The street as the viewer draws it: the ways, the ground that gives way to them, and each surface's triangles. */
function drawn(
  roads: ChunkFeature[],
  base: (e: number, n: number) => number,
  corners = true,
  driveways: Pt[][] = [],
) {
  const ways = roadWays(roads, spec, frame, base, CROWN_M, corners && { driveways });
  const g = new Ground({ base, ways: [...ways.values()] });
  const ctx: RecipeContext = {
    frame,
    settings: {},
    materials: {},
    hash: () => 7,
    lowPower: false,
    groundHeight: (e, n) => g.height(e, n),
    baseHeight: (e, n) => g.landHeight(e, n),
    scanHeight: base,
    standHeight: (e, n) => g.standHeight(e, n),
    ways,
    driveways,
  };
  const built = ribbon.build(roads, spec, ctx);
  const bySurface: Record<string, Tri[]> = { road: [], sidewalk: [], curb: [] };
  for (const pk of built.pickables) {
    const a = (pk.mesh as THREE.Mesh).geometry.getAttribute("position").array;
    bySurface[pk.surface ?? ""]?.push(...listTriangles(a));
  }
  const leaves = selectLeaves(
    REGION[0],
    REGION[1],
    [0, 0],
    (m, s, d) =>
      !g.touches(m, [m[0] + s, m[1] + s]) && isFlat((a, b) => g.landHeight(a, b), m, s, flatWithin(d)),
  );
  const shared = sharedNodes(leaves);
  const joined: number[] = [];
  leaves.forEach((l, i) => {
    const m = g.mesh(l.min, [l.min[0] + l.size, l.min[1] + l.size], l.size / l.cells, shared[i]!);
    for (const v of m.ground) joined.push(v);
  });
  const ground = listTriangles(healSeams(joined));
  const [roadTris, sidewalkTris, curbTris] = [bySurface.road!, bySurface.sidewalk!, bySurface.curb!];
  return {
    ways,
    ground,
    road: roadTris,
    sidewalk: sidewalkTris,
    curb: curbTris,
    ribbon: [...roadTris, ...sidewalkTris, ...curbTris],
  };
}

/** The most any curb or sidewalk stands over a road's surface in a box, over the points just inside any road's edge. */
function raisedOverRoads(d: ReturnType<typeof drawn>, [e0, e1]: Pt, [n0, n1]: Pt, step = 0.25) {
  let checked = 0;
  let worst = -Infinity;
  let at: Pt = [0, 0];
  for (let e = e0; e <= e1; e += step)
    for (let n = n0; n <= n1; n += step) {
      // Inside some road's surface, a little in from its edge (the edge is where the curb begins).
      const onRoad = [...d.ways.values()].some((w) => {
        const line = w.line;
        for (let i = 0; i + 1 < line.length; i++)
          if (segDistance([e, n], line[i]!, line[i + 1]!) < w.half - 0.1) return true;
        return false;
      });
      if (!onRoad) continue;
      const surface = topOver(d.road, e, n);
      expect(surface).not.toBeNull();
      checked++;
      for (const over of [topOver(d.curb, e, n), topOver(d.sidewalk, e, n)])
        if (over !== null && over - surface! > worst) [worst, at] = [over - surface!, [e, n]];
    }
  return { checked, worst, at };
}

/** The area (square metres) inside a box that no triangle covers, sampled every `step` metres: a hole in the ground and the strips together. */
function bareArea(tris: readonly Tri[], [e0, e1]: Pt, [n0, n1]: Pt, step = 0.1): number {
  let bare = 0;
  for (let e = e0; e <= e1; e += step)
    for (let n = n0; n <= n1; n += step) if (topOver(tris, e, n) === null) bare++;
  return bare * step * step;
}

/** The open edges within `within` metres of the junction (all of them by default). */
const noOpenEdges = (d: ReturnType<typeof drawn>, within = Number.POSITIVE_INFINITY) =>
  openEdges([d.ground, d.ribbon])
    .filter((o) => Math.hypot(o.at[0], o.at[2]) < within)
    .slice(0, 6)
    .map((o) =>
      JSON.stringify([
        o.group,
        (o as never as { a: number[] }).a.map((x) => Math.round(x * 1000) / 1000),
        (o as never as { b: number[] }).b.map((x) => Math.round(x * 1000) / 1000),
      ]),
    );

const deg = (d: number) => (d * Math.PI) / 180;
const ray = (from: Pt, d: number, len: number): Pt => [
  from[0] + len * Math.cos(deg(d)),
  from[1] + len * Math.sin(deg(d)),
];
const ORIGIN: Pt = [0, 0];
const main = () =>
  road(
    "main",
    [
      [-45, 0],
      [45, 0],
    ],
    "Alpha",
  );

/**
 * The junctions: a T, a cross and one street meeting another at 60 degrees. As in the junction tests, the side streets
 * end a little past the main street's middle and carry no crown, so no junction is cut exactly on a triangle edge.
 */
const noCrown = { "road.crown_m": 0 };
const junctions: [string, () => ChunkFeature[]][] = [
  [
    "T",
    () => [
      main(),
      road(
        "side",
        [
          [0.5, 0.7],
          [4, 45],
        ],
        "Beta",
        noCrown,
      ),
    ],
  ],
  [
    "cross",
    () => [
      main(),
      road(
        "south",
        [
          [-3, -45],
          [-0.4, -0.7],
        ],
        "Beta",
        noCrown,
      ),
      road(
        "north",
        [
          [0.5, 0.7],
          [4, 45],
        ],
        "Gamma",
        noCrown,
      ),
    ],
  ],
  ["60 degrees", () => [main(), road("side", [ray([0.5, 0.7], 60, 45), [0.5, 0.7]], "Beta", noCrown)]],
];
const grounds: [string, (e: number, n: number) => number][] = [
  ["flat", flat],
  ["sloping", sloped],
];

/** Each corner once (both of its streets hold it). */
const cornersOf = (d: ReturnType<typeof drawn>) => [
  ...new Set([...d.ways.values()].flatMap((w) => w.corners)),
];

const mid = (a: Pt, b: Pt): Pt => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const toward = (from: Pt, to: Pt, m: number): Pt => {
  const len = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  return [from[0] + ((to[0] - from[0]) / len) * m, from[1] + ((to[1] - from[1]) / len) * m];
};

for (const [shape, make] of junctions)
  for (const [ground, base] of grounds) {
    const d = drawn(make(), base);
    const corners = cornersOf(d);

    test(`a ${shape} on ${ground} land has a curve at each corner with sidewalk round it and road outside it`, () => {
      // Two corners each side of a T's side street; four at a cross.
      expect(corners.length).toBe(shape === "cross" ? 4 : 2);
      for (const c of corners) {
        const k = Math.floor(c.us.length / 2);
        const [road0, curb1, walk2] = [c.arcs[0]![k]!, c.arcs[1]![k]!, c.arcs[2]![k]!];
        // Just outside the curve, toward the square corner where the two roads' edges meet, is road with no curb or sidewalk.
        const out = toward(road0, c.x, Math.min(0.4, Math.hypot(c.x[0] - road0[0], c.x[1] - road0[1]) / 2));
        expect(topOver(d.road, out[0], out[1])).not.toBeNull();
        expect(topOver(d.curb, out[0], out[1])).toBeNull();
        expect(topOver(d.sidewalk, out[0], out[1])).toBeNull();
        // Round it, the curb and then the sidewalk.
        const curb = mid(road0, curb1);
        const walk = mid(curb1, walk2);
        expect(topOver(d.curb, curb[0], curb[1])).not.toBeNull();
        expect(topOver(d.sidewalk, walk[0], walk[1])).not.toBeNull();
        // Nowhere does the sidewalk lie on the road.
        expect(topOver(d.road, walk[0], walk[1])).toBeNull();
      }
    });

    test(`a ${shape} on ${ground} land has a ramp at each corner: the curb drops to the lip in the arc's middle`, () => {
      for (const c of corners) {
        const [k0, kFull] = [Math.floor(c.us.length / 2), c.us.findIndex((u) => c.rise(u) >= 1)];
        const over = (k: number) => {
          const p = mid(c.arcs[0]![k]!, c.arcs[1]![k]!);
          const r = toward(c.arcs[0]![k]!, c.x, 0.05);
          const [curb, road0] = [topOver(d.curb, p[0], p[1]), topOver(d.road, r[0], r[1])];
          return curb === null || road0 === null ? null : curb - road0;
        };
        const lowest = Math.min(...c.us.flatMap((u, k) => (c.rise(u) === 0 ? [over(k) ?? 9] : [])));
        expect(lowest).toBeLessThan(0.045);
        expect(c.rise(c.us[k0]!)).toBe(0);
        expect(kFull).toBeGreaterThanOrEqual(0);
        expect(over(kFull)!).toBeGreaterThan(0.12);
      }
    });

    test(`a ${shape} on ${ground} land has no open edge and no sidewalk on the road`, () => {
      expect(noOpenEdges(d)).toEqual([]);
      const r = raisedOverRoads(d, [-14, 14], [-14, 14]);
      expect(r.checked).toBeGreaterThan(500);
      expect(r.worst).toBeLessThan(0.03);
    });

    test(`a ${shape} on ${ground} land: the lawn meets the sidewalk's top along its back edge and round the corner`, () => {
      const spots: [Pt, Pt][] = [];
      // Along the straight: a point a hand inside the back edge and one a hand outside, on both sides of the main street.
      const back = 3.5 + 0.15 + 2;
      for (const e of [-30, -22, 26, 34])
        for (const side of [1, -1])
          spots.push([
            [e, side * (back - 0.05)],
            [e, side * (back + 0.05)],
          ]);
      // Round each corner: on the sidewalk just off its outer arc, and on the lawn just inside it (the centre lies in the block).
      for (const c of corners)
        for (const k of [1, Math.floor(c.us.length / 2), c.us.length - 2])
          spots.push([toward(c.arcs[2]![k]!, c.centre, -0.02), toward(c.arcs[2]![k]!, c.centre, 0.02)]);
      let worst = 0;
      for (const [inside, outside] of spots) {
        const [walk, lawn] = [
          topOver(d.sidewalk, inside[0], inside[1]),
          topOver(d.ground, outside[0], outside[1]),
        ];
        // Both are there: a hole beside the sidewalk is a failure, not a spot to skip.
        expect([inside, walk, outside, lawn]).not.toContain(null);
        worst = Math.max(worst, Math.abs(walk! - lawn!));
      }
      expect(worst).toBeLessThan(0.03);
    });
  }

test("a side with no sidewalk stays at road height", () => {
  const bare = road(
    "bare",
    [
      [-45, 0],
      [45, 0],
    ],
    "Alpha",
    { "road.sidewalk_left_m": 0, "road.sidewalk_right_m": 0 },
  );
  const d = drawn([bare], sloped);
  for (const e of [-20, -5, 10, 30]) {
    const surface = topOver(d.road, e, 3.5 - 0.1)!;
    const lawn = topOver(d.ground, e, 3.5 + 0.05)!;
    expect(Math.abs(lawn - surface)).toBeLessThan(0.05);
  }
});

for (const [shape, turns] of [
  ["turning 30 and 30", [30, -30]],
  ["turning 40 and 20", [40, -20]],
] as const)
  for (const [ground, base] of grounds)
    test(`three streets meeting at one point on ${ground} land, ${shape} degrees, have no curb or sidewalk above any road`, () => {
      const roads = [
        road("a", [[-45, 0], ORIGIN], "Alpha"),
        road("b", [ORIGIN, ray(ORIGIN, turns[0], 45)], "Beta"),
        road("c", [ORIGIN, ray(ORIGIN, turns[1], 45)], "Gamma"),
      ];
      const r = raisedOverRoads(drawn(roads, base), [-14, 14], [-14, 14]);
      expect(r.checked).toBeGreaterThan(500);
      expect(r.worst).toBeLessThan(0.03);
    });

/** Two squares side by side, built as the streamed street builds each: ground cut for the whole roads, strips drawn from the roads cut at the square's edge. */
function squares(unstraight: ChunkFeature[], base: (e: number, n: number) => number, size: number) {
  // As the streamed street does: the whole roads are straightened once, before they are cut.
  const roads = unstraight.map((f) => straightenFeature(f, frame));
  const whole = roadWays(roads, spec, frame, base, CROWN_M, { lattice_m: size, straightened: true });
  const streamed = [...new Set([...whole.values()].flatMap((w) => w.corners))];
  const g = new Ground({ base, ways: [...whole.values()] });
  const tris: Tri[] = [];
  for (const box of [
    [0, 0, size, size],
    [size, 0, 2 * size, size],
  ] as const) {
    const cut = roads.flatMap((f) => clipFeature(f, frame, [...box]) ?? []);
    const ways = roadWays(cut, spec, frame, base, CROWN_M, {
      wholeRoadCorners: streamed,
      straightened: true,
    });
    const ctx: RecipeContext = {
      frame,
      settings: {},
      materials: {},
      hash: () => 7,
      lowPower: false,
      groundHeight: (e, n) => g.height(e, n),
      baseHeight: (e, n) => g.landHeight(e, n),
      scanHeight: base,
      standHeight: (e, n) => g.standHeight(e, n),
      ways,
      driveways: [],
    };
    for (const pk of ribbon.build(cut, spec, ctx).pickables)
      tris.push(...listTriangles((pk.mesh as THREE.Mesh).geometry.getAttribute("position").array));
    tris.push(...listTriangles(healSeams(g.mesh([box[0], box[1]], [box[2], box[3]], 1).ground)));
  }
  return { tris, corners: streamed.length };
}

/** A road with no sidewalk (a lane, an alley, a service road). */
const bareRoad = (id: string, pts: Pt[], name: string, width = 5): ChunkFeature =>
  road(id, pts, name, {
    "road.surface_width_m": width,
    "road.sidewalk_left_m": 0,
    "road.sidewalk_right_m": 0,
  });

// Things that stand near a junction, each of which a round must keep clear of: a table row for each, flat and sloping.
const hazards: [string, () => ChunkFeature[]][] = [
  [
    "a lane with no sidewalk 10 m along the main street",
    () => [
      main(),
      road(
        "side",
        [
          [0.5, 0.7],
          [0.5, 45],
        ],
        "Beta",
        noCrown,
      ),
      bareRoad(
        "lane",
        [
          [10, 0.7],
          [10, 45],
        ],
        "Lane",
      ),
    ],
  ],
  [
    "a lane with no sidewalk 9 m along the main street",
    () => [
      main(),
      road(
        "side",
        [
          [0.5, 0.7],
          [0.5, 45],
        ],
        "Beta",
        noCrown,
      ),
      bareRoad(
        "lane",
        [
          [9, 0.7],
          [9, 45],
        ],
        "Lane",
      ),
    ],
  ],
  [
    "a bare road leaving the junction at 45 degrees",
    () => [
      main(),
      road(
        "side",
        [
          [0.5, 0.7],
          [0.5, 45],
        ],
        "Beta",
        noCrown,
      ),
      bareRoad("lane", [[1, 0], ray([1, 0], 45, 45)], "Lane"),
    ],
  ],
];
for (const [what, make] of hazards)
  for (const [ground, base] of grounds)
    test(`${what}, on ${ground} land: no curb or sidewalk stands over any road, and no new open edge`, () => {
      const [on, off] = [drawn(make(), base), drawn(make(), base, false)];
      const r = raisedOverRoads(on, [-14, 20], [-14, 14]);
      expect(r.checked).toBeGreaterThan(500);
      expect(r.worst).toBeLessThan(0.03);
      expect(noOpenEdges(on).length).toBeLessThanOrEqual(noOpenEdges(off).length);
      // Its corner is still round on the side away from the lane.
      expect(cornersOf(on).length).toBeGreaterThan(0);
    });

// A street that bends after the junction: the cut across its strip is slanted where the bend is near and sharp, and the
// ring would not meet it there, so that corner stays square; a gentle or distant bend keeps both rounds. Each row:
// how far past the junction the bend is, how far it turns, and how many corners are made (of the two at a T).
for (const [len, turn, corners] of [
  [9, 40, 1],
  [6.5, -40, 1],
  [7.5, -40, 1],
  [7.5, 22, 1],
  [15, 20, 2],
  [20, -20, 2],
  [30, 40, 2],
  [40, 1, 2],
  [80, 40, 2],
] as const)
  for (const [ground, base] of grounds)
    test(`the main street bends ${turn} degrees ${len} m past the junction, on ${ground} land: ${corners} round corners, no hole beside the sidewalk`, () => {
      const roads = [
        road("bend", [[-45, 0], ORIGIN, [len, 0], ray([len, 0], turn, 37)], "Alpha"),
        road("side", [ORIGIN, [0, 45]], "Beta"),
      ];
      const d = drawn(roads, base);
      expect(cornersOf(d).length).toBe(corners);
      expect(bareArea([...d.ground, ...d.ribbon], [-2, 14], [-2, 14])).toBeLessThan(0.005);
    });

// A slanted cut must not let the round's back edge bulge over the straight back line: no bare lawn and no new open edge.
for (const len of [11, 12])
  for (const [ground, base] of grounds)
    test(`the main street bends -20 degrees ${len} m past the junction, on ${ground} land: 2 corners, no bare ground and no new open edge beside the round`, () => {
      const make = () => [
        road("bend", [[-45, 0], ORIGIN, [len, 0], ray([len, 0], -20, 37)], "Alpha"),
        road(
          "side",
          [
            [0.5, 0.7],
            [0.5, 45],
          ],
          "Beta",
        ),
      ];
      const [on, off] = [drawn(make(), base), drawn(make(), base, false)];
      expect(cornersOf(on).length).toBe(2);
      expect(bareArea([...on.ground, ...on.ribbon], [5, 9], [4.5, 7], 0.02)).toBe(0);
      expect(noOpenEdges(on).length).toBeLessThanOrEqual(noOpenEdges(off).length);
    });

// A crowned lane that turns about 8 degrees some 80 m from a T: its corners stay round.
for (const [ground, base] of grounds)
  test(`a crowned lane that bends gently 80 m from a junction, on ${ground} land, keeps its two round corners`, () => {
    const lane = { "road.surface_width_m": 6.5, "road.sidewalk_left_m": 1.8, "road.sidewalk_right_m": 1.8 };
    const roads = [
      road(
        "a",
        [
          [-140, -84],
          [-60, -80],
          [20, -88],
          [100, -84],
        ],
        "Alpha",
        lane,
      ),
      road(
        "b",
        [
          [100, -130],
          [100, -84],
          [100, -50],
        ],
        "Beta",
        lane,
      ),
    ];
    const d = drawn(roads, base);
    // The lane ends on the other street: a T, two corners, each near the junction.
    expect(cornersOf(d).length).toBe(2);
    for (const c of cornersOf(d)) expect(Math.hypot(c.x[0] - 100, c.x[1] + 84)).toBeLessThan(12);
  });

// Two streets whose sidewalks differ in width: the round's back edge runs from one to the other without a bare gap.
// Where they meet at a slant and differ by over a metre, the round on the side that would leave one stays square.
for (const [widths, turn, corners] of [
  [[1.2, 2.5], 90, 2],
  [[2.5, 1.2], 90, 2],
  [[1.5, 2], 75, 2],
  [[1.2, 2.5], 45, 1],
  [[1.2, 2.5], 40, 1],
  [[2.5, 1.2], 45, 1],
  [[2.5, 1.2], 40, 1],
  // Equal widths: a wide-angled block keeps both rounds, the other street's kept sidewalk covering the strip.
  [[2, 2], 45, 2],
  [[2, 2], 40, 2],
] as const)
  for (const [ground, base] of grounds)
    test(`sidewalks ${widths[0]} m and ${widths[1]} m wide meet at ${turn} degrees, on ${ground} land: a round, no bare gap, no open edge beside it`, () => {
      const wide = (w: number) => ({ "road.sidewalk_left_m": w, "road.sidewalk_right_m": w });
      const roads = [
        road(
          "m",
          [
            [-45, 0],
            [45, 0],
          ],
          "Alpha",
          wide(widths[0]),
        ),
        road("s", [[0.3, 0.7], ray([0.3, 0.7], turn, 45)], "Beta", wide(widths[1])),
      ];
      const [on, off] = [drawn(roads, base), drawn(roads, base, false)];
      expect(cornersOf(on).length).toBe(corners);
      expect(bareArea([...on.ground, ...on.ribbon], [-14, 14], [-2, 14])).toBe(0);
      expect(noOpenEdges(on).length).toBeLessThanOrEqual(noOpenEdges(off).length);
    });

test("a driveway across where a round would stand keeps its 3.6 cm lip, flat and sloping", () => {
  const drive: Pt[] = [
    [5, 3],
    [8, 3],
    [8, 20],
    [5, 20],
  ];
  for (const [, base] of grounds) {
    const roads = [main(), road("side", [ORIGIN, [0, 45]], "Beta")];
    const [on, off] = [drawn(roads, base, true, [drive]), drawn(roads, base, false, [drive])];
    for (const e of [5.5, 6.5, 7, 7.5, 7.9]) {
      const [a, b] = [topOver(on.curb, e, 3.575), topOver(off.curb, e, 3.575)];
      expect(a).not.toBeNull();
      expect(Math.abs(a! - b!)).toBeLessThan(0.005);
    }
  }
});

// A town with no ground heights gives the ribbon no ways: it makes its own, and they keep the driveways too.
test("a driveway across where a round would stand keeps its lip when the ribbon makes its own ways", () => {
  const drive: Pt[] = [
    [5, 3],
    [8, 3],
    [8, 12],
    [5, 12],
  ];
  const roads = [main(), road("side", [ORIGIN, [0, 45]], "Beta")];
  const curbOver = (driveways: Pt[][]) => {
    const ctx: RecipeContext = {
      frame,
      settings: {},
      materials: {},
      hash: () => 7,
      lowPower: false,
      groundHeight: flat,
      driveways,
    };
    const tris = ribbon
      .build(roads, spec, ctx)
      .pickables.filter((pk) => pk.surface === "curb")
      .flatMap((pk) => listTriangles((pk.mesh as THREE.Mesh).geometry.getAttribute("position").array));
    return topOver(tris, 7.35, 3.575);
  };
  const withDrive = curbOver([drive]);
  expect(withDrive).not.toBeNull();
  // The curb across the drive stays at its lip, not a round's full 15 cm.
  expect(withDrive!).toBeLessThan(0.05);
});

// A street built in squares: the ground is cut for the whole roads, each square draws the roads cut at its edge.
for (const [ground, base] of grounds)
  for (const offset of [-7, -1, 1, 7, 25]) {
    test(`a crossing ${offset} m from a square's edge, on ${ground} land: no bare hole between the two squares`, () => {
      const j = 40 + offset;
      const roads = [
        road(
          "h",
          [
            [-5, 20],
            [85, 20],
          ],
          "Alpha",
        ),
        road(
          "v",
          [
            [j, -5],
            [j, 45],
          ],
          "Beta",
        ),
      ];
      const made = squares(roads, base, 40);
      expect(bareArea(made.tris, [j - 10, j + 10], [10, 30])).toBe(0);
      // A round is made only where both streets lie in one square; every corner of the far one is, the edge's are not.
      expect(made.corners).toBe(Math.abs(offset) === 1 ? 2 : 4);
    });
  }

// Surveyed nodes a few cm off the line: the whole roads and the cut roads must keep the same nodes, or the hole and the drawing differ.
test("a surveyed street built in squares: no bare ground beside its hole, and every corner of the whole roads is made on the cut roads", () => {
  const xs = [-30, -18.396, -7.305, 12.861, 23.124, 40.143, 59.976, 73.404, 82.504, 95.486, 112];
  const off = [0, 0, -0.072, -0.07, 0, -0.056, -0.004, 0.06, 0.077, 0.04, 0];
  const plain = squares(
    [
      road(
        "main",
        xs.map((x, k) => [x, 20 + off[k]!] as Pt),
        "Alpha",
      ),
    ],
    flat,
    40,
  );
  expect(bareArea(plain.tris, [0.52, 79.5], [13.813, 26.2], 0.05)).toBe(0);
  const nodes: Pt[] = [
    [-30, 20],
    [-19.037, 20.011],
    [1.186, 19.967],
    [15.872, 20.043],
    [28.581, 20.056],
    [40.713, 20.007],
    [61.255, 20.042],
    [80.641, 19.958],
    [101.359, 19.973],
    [112, 20],
  ];
  const t = squares(
    [
      road("main", nodes, "Alpha"),
      road(
        "side",
        [
          [20.36, 20.5],
          [20.36, 37],
        ],
        "Beta",
        noCrown,
      ),
    ],
    flat,
    40,
  );
  expect(bareArea(t.tris, [14, 27], [14.5, 27], 0.05)).toBe(0);
  expect(t.corners).toBe(2);
});

/** The ground and road triangles of the merge base (before corners), drawn in the same scenes. */
const BEFORE_TRIANGLES = { "sloping cross": 2719, "sloping T": 2726 } as const;
test("a round corner adds 5% to the ground's and the roads' triangles on the sloping T, 7% on the sloping cross (counts from before corners)", () => {
  // Known: the Done-when asks 5% on the T and 7% on the cross; the last 2 points on the cross moved to CAD-3767.
  // The T meets it (4.9%); the cross, with four corners, is at 6.7%. Each corner is a fan of
  // road and a ring of ground cut round it (about 30 triangles, its arcs already at the fewest points: coarser steps
  // cost more). On flat land, with so few triangles, a corner is a larger share (the cross +22%). The part of the change
  // that is not a corner (the land rising across each curb) adds 2%.
  const count = (d: ReturnType<typeof drawn>) => d.ground.length + d.road.length;
  const cross = [
    main(),
    road(
      "side",
      [
        [0, 45],
        [0, -45],
      ],
      "Beta",
    ),
  ];
  const t = [
    main(),
    road(
      "side",
      [
        [0.5, 0.7],
        [4, 45],
      ],
      "Beta",
      noCrown,
    ),
  ];
  expect(count(drawn(cross, sloped))).toBeLessThanOrEqual(BEFORE_TRIANGLES["sloping cross"] * 1.07);
  expect(count(drawn(t, sloped))).toBeLessThanOrEqual(BEFORE_TRIANGLES["sloping T"] * 1.05);
  expect(count(drawn(cross, sloped, false))).toBeLessThanOrEqual(BEFORE_TRIANGLES["sloping cross"] * 1.03);
  expect(count(drawn(t, sloped, false))).toBeLessThanOrEqual(BEFORE_TRIANGLES["sloping T"] * 1.03);
});

// How many of the places where two sidewalks meet get a round, on an invented town as varied as a real one: streets cut
// into pieces at each junction and streets left whole, slight bends, driveways near corners, two widths of street, a
// slanted street, and a lane with no sidewalk. The count by reason is printed, so a change can be judged by what it moved.

/** A small deterministic generator (0 to 1), so the town is the same on every run. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** The invented varied town: its roads and driveways. */
function variedTown() {
  const rand = seeded(7);
  const roads: ChunkFeature[] = [];
  const driveways: Pt[][] = [];
  const xs = [0, 72, 141, 215, 283];
  const ys = [0, 58, 121, 179];
  const reach = 45;
  let n = 0;
  /**
   * A surveyed street is not a few long straight runs: a node every 8 to 22 m, each off the line by up to 5 cm, and a
   * junction's own node is there only some of the time (else the street runs on through it along a longer run).
   */
  const surveyed = (pts: Pt[]): Pt[] =>
    pts.flatMap((p, i) => {
      if (i === 0) return [p];
      const q = pts[i - 1]!;
      const [dx, dy] = [p[0] - q[0], p[1] - q[1]];
      const len = Math.hypot(dx, dy);
      const out: Pt[] = [];
      for (let d = 8 + rand() * 14; d < len - 4; d += 8 + rand() * 14) {
        const off = (rand() - 0.5) * 0.1;
        out.push([q[0] + (dx / len) * d - (dy / len) * off, q[1] + (dy / len) * d + (dx / len) * off]);
      }
      return [...out, ...(i === pts.length - 1 || rand() < 0.6 ? [p] : [])];
    });
  /** A street through `pts`, whole or cut into a piece for each block. */
  const street = (name: string, line: Pt[], cut: boolean, width: number, walk: number) => {
    const extra = {
      "road.surface_width_m": width,
      "road.sidewalk_left_m": walk,
      "road.sidewalk_right_m": walk,
    };
    const pieces = cut ? line.slice(1).map((p, i) => surveyed([line[i]!, p])) : [surveyed(line)];
    for (const piece of pieces) roads.push(road(`r${n++}`, piece, name, extra));
  };
  /** Adds a slight bend in the middle of each block of a line, as a real street has. */
  const bent = (pts: Pt[], across: "e" | "n", slight: boolean) =>
    pts.flatMap((p, i) => {
      if (!slight || i === 0) return [p];
      const q = pts[i - 1]!;
      const turn = (rand() - 0.5) * 2.4;
      const m: Pt = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      return [across === "e" ? ([m[0] + turn, m[1]] as Pt) : ([m[0], m[1] + turn] as Pt), p];
    });
  xs.forEach((x, i) => {
    const pts: Pt[] = [[x, ys[0]! - reach], ...ys.map((y): Pt => [x, y]), [x, ys.at(-1)! + reach]];
    street(`V${i}`, bent(pts, "e", i % 2 === 1), i % 3 !== 0, i % 2 ? 9 : 6, i % 2 ? 2.5 : 1.5);
  });
  ys.forEach((y, j) => {
    // The outermost horizontal streets are T's off the verticals: they run only between the first and last.
    const from = j === 0 ? xs[0]! : xs[0]! - reach;
    const to = j === 0 ? xs.at(-1)! : xs.at(-1)! + reach;
    const pts: Pt[] = [[from, y], ...xs.filter((x) => x > from && x < to).map((x): Pt => [x, y]), [to, y]];
    street(`H${j}`, bent(pts, "n", j % 2 === 0), j % 2 === 0, j % 2 ? 9 : 6, j % 2 ? 2.5 : 1.5);
  });
  // A street that leaves one block slanted (60 degrees) and ends on a street, and a lane with no sidewalk.
  street(
    "S",
    [
      [xs[1]!, ys[1]!],
      [xs[1]! + 26, ys[1]! + 45],
      [xs[2]!, ys[2]!],
    ],
    false,
    6,
    1.5,
  );
  roads.push(
    road(
      "lane",
      [
        [xs[3]! - 30, ys[2]!],
        [xs[3]!, ys[2]! - 35],
      ],
      "",
      { "road.sidewalk_left_m": 0, "road.sidewalk_right_m": 0, "road.surface_width_m": 4 },
    ),
  );
  // Driveways a few metres from some junctions, beside the street.
  for (const x of xs)
    for (const y of ys)
      if (rand() < 0.35) {
        const d = 6 + rand() * 6;
        const side = rand() < 0.5 ? 1 : -1;
        driveways.push([
          [x + side * 6, y + d],
          [x + side * 10, y + d],
          [x + side * 10, y + d + 3],
          [x + side * 6, y + d + 3],
        ]);
      }
  return { roads, driveways };
}

/** The reports of one run: the place two sidewalks meet at 45 to 135 degrees, with its radius or its reason. */
function cornerReports(corners: boolean | object = true) {
  const { roads, driveways } = variedTown();
  const reports: CornerReport[] = [];
  roadWays(roads, spec, frame, flat, CROWN_M, {
    driveways,
    report: (r) => reports.push(r),
    ...(corners === true ? {} : corners),
  });
  return reports.filter((r) => r.angle_deg >= 45);
}

test("at least 80% of the places two sidewalks meet at 45 to 135 degrees are rounded on the varied town, and the count by reason is printed", () => {
  const reports = cornerReports();
  const byReason: Record<string, number> = {};
  for (const r of reports) byReason[r.reason ?? "round"] = (byReason[r.reason ?? "round"] ?? 0) + 1;
  console.log(`corners by reason (${reports.length} places):`, JSON.stringify(byReason));
  const rounded = reports.filter((r) => r.radius !== null).length;
  expect(reports.length).toBeGreaterThan(30);
  expect(rounded / reports.length).toBeGreaterThanOrEqual(0.8);
});

test("the corner report names a round's radius, or the one reason a place stays square", () => {
  const reports: CornerReport[] = [];
  const bent = (len: number, turn: number) => [
    road("bend", [[-45, 0], ORIGIN, [len, 0], ray([len, 0], turn, 37)], "Alpha"),
    road("side", [ORIGIN, [0, 45]], "Beta"),
  ];
  // A bend 9 m past the junction leaves one of the T's two corners square; a gentle bend 80 m off leaves both round.
  roadWays(bent(9, 40), spec, frame, flat, CROWN_M, { report: (r) => reports.push(r) });
  expect(reports.map((r) => r.reason ?? "round").sort()).toEqual(["bend", "round"]);
  expect(reports.find((r) => r.reason === null)!.radius).toBeGreaterThan(2);
  expect(reports.every((r) => r.angle_deg > 80)).toBe(true);
  reports.length = 0;
  roadWays(bent(80, 8), spec, frame, flat, CROWN_M, { report: (r) => reports.push(r) });
  expect(reports.map((r) => r.reason)).toEqual([null, null]);
  // Two streets at 20 degrees are too slanted for a round; the report says so, with the angle.
  reports.length = 0;
  roadWays(
    [
      road(
        "one",
        [
          [-45, 0],
          [45, 0],
        ],
        "Alpha",
      ),
      road(
        "two",
        [
          [-45, -16.4],
          [45, 16.4],
        ],
        "Beta",
      ),
    ],
    spec,
    frame,
    flat,
    CROWN_M,
    { report: (r) => reports.push(r) },
  );
  expect(reports.length).toBeGreaterThan(0);
  expect(reports.every((r) => r.reason === "slant" && Math.abs(r.angle_deg - 20) < 0.1)).toBe(true);
});

test("a surveyed node on a straight street does not cut a round short, and a real bend keeps its nodes", () => {
  const line: [number, number][] = [
    [0, 0],
    [9, 0.04],
    [20, -0.03],
    [31, 0],
    [40, 0],
    [50, 12],
  ];
  // The nodes within 10 cm of a straight run go; the bend's node, and those beside the bend (the turn is not straight there), stay.
  expect(straighten(line)).toEqual([
    [0, 0],
    [31, 0],
    [40, 0],
    [50, 12],
  ]);
  // Short lines, and a line that turns at every node, are kept whole.
  expect(
    straighten([
      [0, 0],
      [5, 0],
    ]),
  ).toEqual([
    [0, 0],
    [5, 0],
  ]);
  const zig: [number, number][] = [
    [0, 0],
    [5, 3],
    [10, 0],
    [15, 3],
  ];
  expect(straighten(zig)).toEqual(zig);
});

// The corner's curb and sidewalk carry uv that follow the round, so block and slab joints cross squarely wherever the
// streets lie. Each triangle has two vertices on one arc (or one strip edge): their uv.x must differ by the distance
// between them (over the slab or block length the uv is counted in), not by their east distance.
test("on a crossing turned 30 degrees the curb's and sidewalk's uv grow with the length along them", () => {
  const turn = (e: number, n: number): Pt => [
    e * Math.cos(Math.PI / 6) - n * Math.sin(Math.PI / 6),
    e * Math.sin(Math.PI / 6) + n * Math.cos(Math.PI / 6),
  ];
  const roads = [
    road("a", [turn(-40, 0), turn(40, 0)], "First"),
    road("b", [turn(0, -40), turn(0, 40)], "Second"),
  ];
  const ways = roadWays(roads, spec, frame, flat, CROWN_M, { driveways: [] });
  const g = new Ground({ base: flat, ways: [...ways.values()] });
  const ctx: RecipeContext = {
    frame,
    settings: {},
    materials: {},
    hash: () => 7,
    lowPower: false,
    groundHeight: (e, n) => g.height(e, n),
    baseHeight: (e, n) => g.landHeight(e, n),
    scanHeight: flat,
    standHeight: (e, n) => g.standHeight(e, n),
    ways,
    driveways: [],
  };
  const unit = { curb: 1, sidewalk: 1.5 };
  const seen = { curb: 0, sidewalk: 0 };
  for (const pk of ribbon.build(roads, spec, ctx).pickables) {
    const surface = pk.surface as keyof typeof unit;
    if (!(surface in unit)) continue;
    const geo = (pk.mesh as THREE.Mesh).geometry;
    const [pos, uv] = [geo.getAttribute("position").array, geo.getAttribute("uv").array];
    for (let t = 0; t + 2 < pos.length / 3; t += 3) {
      // Only the corner's triangles: the crossing's middle, where no straight strip is left.
      if (Math.hypot(pos[t * 3]!, pos[t * 3 + 2]!) > 14) continue;
      const tri = [0, 1, 2].map((j) => t + j);
      if (tri.every((v) => uv[v * 2] === 0 && uv[v * 2 + 1] === 0)) continue;
      let best = 0;
      for (const [a, b] of [
        [0, 1],
        [1, 2],
        [2, 0],
      ] as const) {
        const [p, q] = [tri[a]!, tri[b]!];
        const flatLen = Math.hypot(pos[p * 3]! - pos[q * 3]!, pos[p * 3 + 2]! - pos[q * 3 + 2]!);
        if (flatLen < 0.05) continue;
        best = Math.max(best, Math.abs(uv[p * 2]! - uv[q * 2]!) / (flatLen / unit[surface]));
      }
      expect(best).toBeGreaterThan(0.999);
      seen[surface]++;
    }
  }
  expect(seen.curb).toBeGreaterThan(0);
  expect(seen.sidewalk).toBeGreaterThan(0);
});

// A curb's upright faces take their grain from the way along and the height, so a block's joint runs on from the top
// down the face: on a straight road their uv.x rises from 0 to the road's length (a face that carried 0 would streak).
test("on a straight road the curb's upright faces carry the metres along the way in their uv, 0 up to the road's length", () => {
  const roads = [
    road(
      "a",
      [
        [-30, 0],
        [30, 0],
      ],
      "First",
    ),
  ];
  const ways = roadWays(roads, spec, frame, flat, CROWN_M, { driveways: [] });
  const g = new Ground({ base: flat, ways: [...ways.values()] });
  const ctx: RecipeContext = {
    frame,
    settings: {},
    materials: {},
    hash: () => 7,
    lowPower: false,
    groundHeight: (e, n) => g.height(e, n),
    baseHeight: (e, n) => g.landHeight(e, n),
    scanHeight: flat,
    standHeight: (e, n) => g.standHeight(e, n),
    ways,
    driveways: [],
  };
  let [lo, hi, faces] = [Infinity, -Infinity, 0];
  for (const pk of ribbon.build(roads, spec, ctx).pickables) {
    if (pk.surface !== "curb") continue;
    const geo = (pk.mesh as THREE.Mesh).geometry;
    const [pos, uv] = [geo.getAttribute("position").array, geo.getAttribute("uv").array];
    for (let t = 0; t + 2 < pos.length / 3; t += 3) {
      // Upright: the three corners have no spread across the way (north) that a flat top would have beyond its width,
      // and the face is taller than it is thick: its normal is level.
      const [a, b, c] = [0, 1, 2].map((j) => (t + j) * 3);
      const e1 = [pos[b!]! - pos[a!]!, pos[b! + 1]! - pos[a! + 1]!, pos[b! + 2]! - pos[a! + 2]!] as const;
      const e2 = [pos[c!]! - pos[a!]!, pos[c! + 1]! - pos[a! + 1]!, pos[c! + 2]! - pos[a! + 2]!] as const;
      const ny = e1[2] * e2[0] - e1[0] * e2[2];
      const len = Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], ny, e1[0] * e2[1] - e1[1] * e2[0]);
      if (len < 1e-9 || Math.abs(ny) / len > 0.1) continue;
      faces++;
      for (let j = 0; j < 3; j++) {
        lo = Math.min(lo, uv[(t + j) * 2]!);
        hi = Math.max(hi, uv[(t + j) * 2]!);
      }
    }
  }
  expect(faces).toBeGreaterThan(0);
  expect(lo).toBeCloseTo(0, 1);
  expect(hi).toBeCloseTo(60, 0);
});
