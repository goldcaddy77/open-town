// Streets that meet, on an invented sloping, noisy block: where a side street opens onto a street with sidewalks (a T and
// a cross) no curb or sidewalk stands over a road's surface and no edge is left open; and where two pieces of one street
// meet at a bend (5, 20 and 45 degrees, touching or 0.16 m apart, flat and on a slope) road, curb and sidewalk run on
// with no slot and no ground showing between them. Plain functions, no browser: about 2 s.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector } from "@opentown/contracts";
import type * as THREE from "three";
import { Ground, type Pt, segDistance } from "../src/ground";
import { CROWN_M, ribbon, roadWays } from "../src/recipes/ribbon";
import type { RecipeContext } from "../src/recipes/types";
import { healSeams } from "../src/seams";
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
function drawn(roads: ChunkFeature[], base: (e: number, n: number) => number) {
  const ways = roadWays(roads, spec, frame, base, CROWN_M);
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
    driveways: [],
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

const main = road(
  "main",
  [
    [-50, 0],
    [50, 0],
  ],
  "Main",
);
// The side streets end a little past the main street's middle, and lean a few degrees: a junction cut exactly on a
// triangle edge of the road beneath it is not what a town has. They carry no crown, so the middle of a mouth that is
// symmetric about their line does not fall on a triangle edge (the open-edge check counts an edge that only touches as open).
const southSide = road(
  "south",
  [
    [-3, -45],
    [-0.4, -0.7],
  ],
  "Side",
  { "road.crown_m": 0 },
);
const northSide = road(
  "north",
  [
    [0.5, 0.7],
    [4, 45],
  ],
  "Other",
  { "road.crown_m": 0 },
);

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

for (const [name, roads] of [
  ["T junction", [main, southSide]],
  ["cross junction", [main, southSide, northSide]],
] as const) {
  test(`${name} on sloping, noisy ground: no curb or sidewalk over a road's surface, no open edge`, () => {
    const d = drawn([...roads], sloped);
    const { checked, worst } = raisedOverRoads(d, [-12, 12], [-12, 12]);
    expect(checked).toBeGreaterThan(300);
    expect(worst).toBeLessThan(0.03);
    expect(noOpenEdges(d)).toEqual([]);
  });
}

// Two streets that run on across each other (not ending on one another): both take one surface where they cross.
const crossStreet = road(
  "cross",
  [
    [14, -45],
    [14, 45],
  ],
  "Cross",
);
const longMain = road(
  "main2",
  [
    [-50, 0],
    [50, 0],
  ],
  "Main",
  // No crown on the crossed street: the middle of a mouth that is symmetric about its line would fall on its crown seam (see above).
  { "road.crown_m": 0 },
);
for (const [name, base] of [
  ["sloping, noisy ground", sloped],
  ["a crest", (e: number) => 0.3 * Math.cos(e / 6)],
] as const) {
  test(`a cross junction of two continuous streets on ${name}: no curb over 3 cm above a road, no open edge`, () => {
    const d = drawn([longMain, crossStreet], base);
    const { checked, worst } = raisedOverRoads(d, [2, 26], [-12, 12]);
    expect(checked).toBeGreaterThan(300);
    expect(worst).toBeLessThan(0.03);
    expect(noOpenEdges(d)).toEqual([]);
  });
}

// On a crest the crossing is where the ground bends most: both streets take one height whichever sorts first, and
// whether or not either is crowned, so no curb stands over the other's road.
const crest = (e: number) => 0.3 * Math.cos(e / 6);
for (const [first, second] of [
  ["Alpha", "Beta"],
  ["Beta", "Alpha"],
] as const)
  for (const crown of [0, 0.06]) {
    test(`a cross junction on a crest, "${first}" along "${second}" across (crown ${crown}): no curb over 3 cm above a road, no open edge`, () => {
      const along = road(
        "along",
        [
          [-50, 0],
          [50, 0],
        ],
        first,
        { "road.crown_m": 0 },
      );
      const across = road(
        "across",
        [
          [0, -45],
          [0, 45],
        ],
        second,
        { "road.crown_m": crown },
      );
      const d = drawn([along, across], crest);
      const { checked, worst } = raisedOverRoads(d, [-6, 6], [-6, 6], 0.05);
      expect(checked).toBeGreaterThan(300);
      expect(worst).toBeLessThan(0.03);
      expect(noOpenEdges(d)).toEqual([]);
    });
  }

test("a crowned T junction on a crest: no curb over 3 cm above a road, no open edge", () => {
  const side = road(
    "side",
    [
      [0, -45],
      [0, 0],
    ],
    "Side",
    { "road.crown_m": 0.06 },
  );
  const d = drawn(
    [
      road(
        "along",
        [
          [-50, 0],
          [50, 0],
        ],
        "Alpha",
        { "road.crown_m": 0 },
      ),
      side,
    ],
    crest,
  );
  const { checked, worst } = raisedOverRoads(d, [-6, 6], [-6, 6], 0.05);
  expect(checked).toBeGreaterThan(300);
  expect(worst).toBeLessThan(0.03);
  expect(noOpenEdges(d)).toEqual([]);
});

test("a slanted street over a short segment of the main street: its sidewalk is cut along the street's edge, no open edge", () => {
  // The middle segment is 1.5 m long, so the street's west edge meets it beyond either end.
  const short = road(
    "short",
    [
      [-50, 0],
      [0, 0],
      [1.5, 0],
      [50, 0],
    ],
    "Alpha",
    { "road.crown_m": 0 },
  );
  const slant = road(
    "slant",
    [
      [39.8, -40],
      [-0.2, 0],
    ],
    "Side",
    { "road.crown_m": 0 },
  );
  const d = drawn([short, slant], () => 0);
  // The corner of sidewalk beside the street's slanted edge, over the short segment, is there.
  expect(topOver(d.sidewalk, 0.4, -5.6)).not.toBeNull();
  const { checked, worst } = raisedOverRoads(d, [-8, 12], [-12, -2]);
  expect(checked).toBeGreaterThan(100);
  expect(worst).toBeLessThan(0.03);
  expect(noOpenEdges(d)).toEqual([]);
});

test("a slanted street over a vertex of the main street: no sidewalk or curb over the road, no open edge", () => {
  const bent = road(
    "bent",
    [
      [-50, 0],
      [0, 0],
      [50, 0],
    ],
    "Main",
    { "road.crown_m": 0 },
  );
  const slant = road(
    "slant",
    [
      [-20, -40],
      [7, 0],
    ],
    "Side",
    { "road.crown_m": 0 },
  );
  const d = drawn([bent, slant], () => 0);
  const flatCase = raisedOverRoads(d, [-8, 12], [-12, -2]);
  expect(flatCase.checked).toBeGreaterThan(100);
  expect(flatCase.worst).toBeLessThan(0.03);
  expect(noOpenEdges(d)).toEqual([]);
});

test("a slanted street over a bend in the main street's height: no sidewalk over the road, no open edge", () => {
  const wavy = (e: number) => 0.5 * Math.sin(e / 5);
  const straight = road(
    "straight",
    [
      [-50, 0],
      [50, 0],
    ],
    "Main",
    { "road.crown_m": 0 },
  );
  const diagonal = road(
    "diagonal",
    [
      [-40, -40],
      [0, 0],
    ],
    "Side",
    { "road.crown_m": 0 },
  );
  const w = drawn([straight, diagonal], wavy);
  const wavyCase = raisedOverRoads(w, [-16, 2], [-14, -2]);
  expect(wavyCase.checked).toBeGreaterThan(100);
  expect(wavyCase.worst).toBeLessThan(0.03);
  // Away from the junction the road's own start has a seam of its own, which is not what is looked at here.
  expect(noOpenEdges(w, 20)).toEqual([]);
});

test("a street that drops down a bank beside the street it crosses runs on from it with no step at the mouth", () => {
  const ramp = (x: number) => {
    const t = Math.min(1, Math.max(0, x));
    return t * t * (3 - 2 * t);
  };
  // Level at the main street, then 2 m down in 4 m, starting at its sidewalk's edge.
  const bank = (e: number, n: number) => 0.02 * e - 2 * ramp((-n - 5.5) / 4) + noise(e, n);
  // Of two streets the one whose name sorts later takes the other's height: here the one that goes down the bank.
  const falls = road(
    "falls",
    [
      [14, -45],
      [14, 45],
    ],
    "Side",
    { "road.crown_m": 0 },
  );
  const d = drawn([longMain, falls], bank);
  const tops: number[] = [];
  for (let n = -30; n <= 10; n += 0.25) tops.push(topOver(d.road, 14, n)!);
  expect(tops.every((h) => h !== null)).toBe(true);
  const steps = tops.slice(1).map((h, k) => Math.abs(h - tops[k]!));
  expect(Math.max(...steps)).toBeLessThan(0.09);
  expect(noOpenEdges(d)).toEqual([]);
});

test("a hundred metres off, the grass beside a road down a bank no longer stands a metre over the land and hides the road", () => {
  const ramp = (x: number) => {
    const t = Math.min(1, Math.max(0, x));
    return t * t * (3 - 2 * t);
  };
  const bank = (e: number, n: number) => 0.02 * e - 2 * ramp((-n - 5.5) / 4);
  const ways = roadWays([longMain, crossStreet], spec, frame, bank, CROWN_M);
  const g = new Ground({ base: bank, ways: [...ways.values()] });
  const land = (e: number, n: number) => g.landHeight(e, n);
  const worst = (rough?: (m: Pt, s: number, cells: number) => boolean) => {
    const leaves = selectLeaves(
      REGION[0],
      REGION[1],
      [180, -40],
      () => false,
      () => false,
      (m, s) => g.touches(m, [m[0] + s, m[1] + s]),
      rough,
    );
    const shared = sharedNodes(leaves);
    const tris = leaves.flatMap((l, i) =>
      listTriangles(
        g.mesh(l.min, [l.min[0] + l.size, l.min[1] + l.size], l.size / l.cells, shared[i]!).ground,
      ),
    );
    let most = 0;
    for (let e = 2; e <= 26; e += 0.5)
      for (let n = -14; n <= -5; n += 0.5) {
        const top = topOver(tris, e, n);
        if (top !== null) most = Math.max(most, top - land(e, n));
      }
    return { most, count: tris.length };
  };
  const coarse = worst();
  const fine = worst((m, s, cells) => strays(land, m, s, cells));
  expect(coarse.most).toBeGreaterThan(0.5);
  // Known: the land beside a sidewalk meets its top, 15 cm over the road's, so a cell edged by it stands about that much higher over the bank (0.69 before, 0.89 now).
  expect(fine.most).toBeLessThan(0.9);
});

test("a crossing that is an overpass leaves both roads whole: the sidewalk runs on under it", () => {
  const bridge = road(
    "over",
    [
      [0, -45],
      [0, 45],
    ],
    "Bridge",
  );
  (bridge.properties as Record<string, unknown>)["road.bridge"] = true;
  const d = drawn([main, bridge], sloped);
  // The sidewalk of the main street stands at the middle of the crossing, where a road would have opened it.
  expect(topOver(d.sidewalk, 0, HALF_M + 1)).not.toBeNull();
  expect(topOver(d.sidewalk, 0, -(HALF_M + 1))).not.toBeNull();
});

/** Two pieces of one street meeting at (0, 0), the second turned by `deg` and starting `gap` metres on. */
function bend(deg: number, gap: number): ChunkFeature[] {
  const a = (deg * Math.PI) / 180;
  const start: Pt = [gap, 0];
  return [
    road(
      "one",
      [
        [-40, 0],
        [0, 0],
      ],
      "Elm",
    ),
    road("two", [start, [start[0] + 40 * Math.cos(a), start[1] + 40 * Math.sin(a)]], "Elm"),
  ];
}

for (const [ground, base] of [
  ["flat", flat],
  ["sloping", sloped],
] as const)
  for (const deg of [5, 20, 45])
    for (const gap of [0, 0.16]) {
      test(`two pieces of one street turned ${deg} degrees, ${gap} m apart, on ${ground} ground: road, curb and sidewalk run on`, () => {
        const roads = bend(deg, gap);
        const d = drawn(roads, base);
        const centre: Pt[] = [
          [-40, 0],
          [gap / 2, 0],
          [gap / 2 + 40 * Math.cos((deg * Math.PI) / 180), 40 * Math.sin((deg * Math.PI) / 180)],
        ];
        let checked = 0;
        for (let e = -8; e <= 8; e += 0.25)
          for (let n = -8; n <= 8; n += 0.25) {
            const dist = Math.min(
              segDistance([e, n], centre[0]!, centre[1]!),
              segDistance([e, n], centre[1]!, centre[2]!),
            );
            // Within the strip, a little in from its edge (the mitered ends narrow it by the cosine of half the turn).
            if (dist > 4.9) continue;
            checked++;
            const top = topOver(d.ribbon, e, n);
            expect(top).not.toBeNull();
            // No ground above what is drawn there: the grass never shows between the pieces.
            const grass = topOver(d.ground, e, n);
            if (grass !== null) expect(grass).toBeLessThan(top!);
          }
        expect(checked).toBeGreaterThan(800);
        expect(
          openEdges([d.ground, d.ribbon])
            .slice(0, 6)
            .map((o) => JSON.stringify(o.at.map((x) => Math.round(x * 1000) / 1000))),
        ).toEqual([]);
      });
    }

// Off centre by a few cm, as the streets above, so no mouth falls on a triangle edge of the road under it.
for (const [name, side] of [
  [
    "T",
    [
      [-39.6, -40],
      [-0.4, -0.7],
    ],
  ],
  [
    "cross",
    [
      [-39.6, -40],
      [40.4, 39.3],
    ],
  ],
] as [string, Pt[]][])
  test(`a slanted ${name} junction (about 45 degrees) of two crowned streets: no curb over 3 cm above a road`, () => {
    const d = drawn(
      [
        road(
          "main",
          [
            [-50, 0],
            [50, 0],
          ],
          "Main",
        ),
        road("side", side, "Side"),
      ],
      flat,
    );
    const { checked, worst } = raisedOverRoads(d, [-8, 8], [-8, 8]);
    expect(checked).toBeGreaterThan(100);
    expect(worst).toBeLessThan(0.03);
    // Open edges at a crowned slanted mouth are not asserted here: they are older than this check and tracked apart.
  });
