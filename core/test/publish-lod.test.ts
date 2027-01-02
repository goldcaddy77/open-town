// The town LOD pyramid: the tile index, one street-detail file per chunk, neighbourhood and overview files per
// superchunk, history pools, past sidecars and the lazy provenance file. The pure tests need no database; the
// Testville release at the end needs OPENTOWN_TEST_DATABASE_URL and runs in the pull request's check.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CHUNK_CM,
  ChunkGround,
  type Cm,
  FLAG_CANOPY,
  FLAG_GRADE_SEPARATED,
  FLAG_ROAD,
  FLAG_WATER,
  LIVE_SEQ,
  nodesOf,
  PyramidManifest,
  packCellId,
  packLook,
  packNodes,
  ReleaseManifest,
  sampleNodes,
  snapCm,
  squareIdOfChunkId,
  superchunkIdOfChunkId,
  unpackCellId,
  unpackLook,
} from "@opentown/contracts";
import { freshDatabase, type TestDb } from "../../tests/support/db";
import { decodeBinary, encodeBinary, equalAreaObb, parseInspect, ringAreaCm2 } from "../src/binary";
import { groundSampler, publishTown, roadWidthCm } from "../src/publish";
import { capStates, epochSegments, epochStartsOf, statesForLod } from "../src/publish/history";
import {
  compilePyramid,
  guardedBox,
  lod2Footprints,
  MIN_BOX_SIDE_M,
  numericIds,
  type PyramidBlob,
  type PyramidFeature,
  roughFileSize,
  simplifySharedEdges,
} from "../src/publish/lod";
import { blobUri, planPyramid } from "../src/publish/manifest";
import { carve, densify, drapeLine, gradeSeparated, profileZ, roadElevation } from "../src/publish/roads";
import { buildTileset, firstViewFiles, tileLinks, validateTileset } from "../src/publish/tileset";
import { resolveTown } from "../src/resolve";
import { localStore } from "../src/store";
import { syncPacks } from "../src/sync";

const cm = (pts: [number, number][]): Cm[] => pts.map(([e, n]) => [snapCm(e), snapCm(n)]);
const pip = (p: [number, number], ring: Cm[]) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

// Three rowhouses 8 m wide and 14 deep: shared walls with a vertex every few metres, one house with a small jog on the street side.
const row = (i: number): Cm[] =>
  cm([
    [i * 8, 0],
    [i * 8 + 4, 0.1],
    [i * 8 + 8, 0],
    [i * 8 + 8, 5],
    [i * 8 + 8, 10],
    [i * 8 + 8, 14],
    [i * 8 + 4, 14.2],
    [i * 8, 14],
    [i * 8, 10],
    [i * 8, 5],
  ]);

test("simplifying rowhouses together keeps their shared walls identical, with no overlap and no growth outward", () => {
  const rings = [row(0), row(1), row(2)];
  const out = simplifySharedEdges(rings, 0.5);
  expect(out.every((r, i) => r.length < rings[i]!.length)).toBe(true);
  // The wall two houses share is the same chain of points for both.
  const wall = (a: Cm[], b: Cm[]) => {
    const key = (p: Cm) => `${p[0]},${p[1]}`;
    const shared = a.filter((p) => b.some((q) => key(q) === key(p)) && p[0] === snapCm(8));
    return shared.map(key).sort();
  };
  expect(wall(out[0]!, out[1]!)).toEqual(wall(out[1]!, out[0]!));
  expect(wall(out[0]!, out[1]!).length).toBeGreaterThanOrEqual(2);
  // No point of the ground lies in two houses, and none lies in a simplified house but outside its original.
  let both = 0;
  let pushed = 0;
  for (let e = -100; e < 2500; e += 7) {
    for (let n = -100; n < 1600; n += 7) {
      const inNew = out.filter((r) => pip([e, n], r)).length;
      if (inNew > 1) both++;
      out.forEach((r, i) => {
        if (pip([e, n], r) && !pip([e, n], rings[i]!)) pushed++;
      });
    }
  }
  expect(both).toBe(0);
  expect(pushed).toBe(0);
  // The footprints never lose more than the tolerance along their exposed walls.
  for (const [i, r] of rings.entries()) expect(ringAreaCm2(out[i]!)).toBeGreaterThan(ringAreaCm2(r) * 0.97);
});

test("a ring that touches nothing is simplified inward only and keeps at least three points", () => {
  const sliver = cm([
    [0, 0],
    [10, 0.05],
    [20, 0],
    [20, 0.1],
    [0, 0.1],
  ]);
  expect(simplifySharedEdges([sliver], 0.5)[0]!.length).toBeGreaterThanOrEqual(3);
  const bump = cm([
    [0, 0],
    [10, 0],
    [10, 10],
    [5, 10.3],
    [0, 10],
  ]);
  const [r] = simplifySharedEdges([bump], 0.5);
  // The bump on the top wall points outward, so it goes; a hollow would stay.
  expect(r!.length).toBe(4);
  const hollow = cm([
    [0, 0],
    [10, 0],
    [10, 10],
    [5, 9.7],
    [0, 10],
  ]);
  expect(simplifySharedEdges([hollow], 0.5)[0]!.length).toBe(5);
});

const ell = cm([
  [0, 0],
  [20, 0],
  [20, 6],
  [6, 6],
  [6, 18],
  [0, 18],
]);

test("equal-area boxes keep the footprint's area on an L-shaped building", () => {
  const o = equalAreaObb(ell);
  expect((4 * o.hw_cm * o.hh_cm) / ringAreaCm2(ell)).toBeCloseTo(1, 6);
  const box = guardedBox(ell);
  expect(box.length).toBe(4);
  expect(ringAreaCm2(box) / ringAreaCm2(ell)).toBeCloseTo(1, 2);
});

test("a small shed stays a clean box, and no box is a sliver", () => {
  const shed = cm([
    [0, 0],
    [3, 0],
    [3, 2.4],
    [0, 2.4],
  ]);
  const thin = cm([
    [0, 0],
    [12, 0],
    [12, 0.4],
    [0, 0.4],
  ]);
  const [a, b, big] = lod2Footprints([shed, thin, ell.map(([x, y]) => [x + 5000, y] as Cm)]);
  expect(a!.length).toBe(4);
  expect(ringAreaCm2(a!) / ringAreaCm2(shed)).toBeCloseTo(1, 1);
  const sides = (r: Cm[]) => [
    Math.hypot(r[1]![0] - r[0]![0], r[1]![1] - r[0]![1]),
    Math.hypot(r[2]![0] - r[1]![0], r[2]![1] - r[1]![1]),
  ];
  expect(Math.min(...sides(b!))).toBeGreaterThanOrEqual(MIN_BOX_SIDE_M * 100 - 2);
  expect(ringAreaCm2(b!) / ringAreaCm2(thin)).toBeCloseTo(1, 1);
  expect(big!.length).toBe(6);
});

test("a square shed under 4 m2, a sliver under 200 cm2 and an outline that rounds to nothing all get a safe box", () => {
  const side = (r: Cm[]) => [
    Math.hypot(r[1]![0] - r[0]![0], r[1]![1] - r[0]![1]),
    Math.hypot(r[2]![0] - r[1]![0], r[2]![1] - r[1]![1]),
  ];
  const centre = (r: Cm[]) => [
    r.reduce((n, p) => n + p[0], 0) / r.length,
    r.reduce((n, p) => n + p[1], 0) / r.length,
  ];
  const cases: { name: string; ring: Cm[]; at: [number, number] }[] = [
    {
      name: "square shed",
      ring: cm([
        [0, 0],
        [1.5, 0],
        [1.5, 1.5],
        [0, 1.5],
      ]),
      at: [75, 75],
    },
    {
      // 1 m by 1 cm: 100 cm2, narrow as a sliver.
      name: "sliver",
      ring: cm([
        [0, 0],
        [1, 0],
        [1, 0.01],
        [0, 0.01],
      ]),
      at: [50, 0.5],
    },
    {
      name: "rounds to nothing",
      ring: [
        [500, 500],
        [500, 500],
        [500, 500],
      ],
      at: [500, 500],
    },
  ];
  for (const { name, ring, at } of cases) {
    const box = guardedBox(ring);
    expect(box.length, name).toBe(4);
    for (const x of side(box)) expect(x, name).toBeGreaterThanOrEqual(MIN_BOX_SIDE_M * 100 - 1);
    // The encoder takes the box at LOD 2 as the overview does, and does not throw.
    expect(() => equalAreaObb(box), name).not.toThrow();
    expect(
      () =>
        encodeBinary({
          lod: 2,
          origin: [0, 0, 0],
          chunk_id: 0,
          features: [{ entity_id: 1, kind: "polygon", points: box.map(([x, y]) => [x / 100, y / 100]) }],
          obbs: true,
          presimplified: true,
        }),
      name,
    ).not.toThrow();
    // The box stays where the shed stood.
    const [cx, cy] = centre(box);
    expect(Math.abs(cx! - at[0]), name).toBeLessThanOrEqual(1);
    expect(Math.abs(cy! - at[1]), name).toBeLessThanOrEqual(1);
  }
  // Nothing to box is an error, never NaN coordinates.
  expect(() => guardedBox([])).toThrow();
});

// ---------------------------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------------------------

test("epoch segments keep one state per epoch and a cap keeps the newest, reaching back over the rest", () => {
  const states = [
    { born_seq: 1, died_seq: 5, n: "a" },
    { born_seq: 5, died_seq: 8, n: "b" },
    { born_seq: 8, died_seq: 20, n: "c" },
    { born_seq: 20, n: "d" },
  ];
  const seg = epochSegments(states, [1, 10]);
  expect(seg.map((s) => [s.born_seq, s.died_seq ?? LIVE_SEQ, (s as { n: string }).n])).toEqual([
    [1, 10, "c"],
    [10, LIVE_SEQ, "d"],
  ]);
  const capped = capStates(states, 2);
  expect(capped.map((s) => s.born_seq)).toEqual([1, 20]);
  expect(statesForLod(0, states, [1, 10])).toHaveLength(4);
  expect(statesForLod(2, states, [1, 10]).length).toBeLessThanOrEqual(2);
  expect(
    epochStartsOf([
      { seq: 3, era_level: 1 },
      { seq: 4, era_level: 1 },
      { seq: 9, era_level: 2 },
    ]),
  ).toEqual([3, 9]);
});

// ---------------------------------------------------------------------------------------------
// Roads
// ---------------------------------------------------------------------------------------------

test("a carved road never climbs steeper than its grade, and a bridge runs straight between its ends", () => {
  const line: [number, number][] = [
    [0, 0],
    [200, 0],
  ];
  const hill = (e: number) => 30 * Math.exp(-(((e - 100) / 15) ** 2));
  const dense = densify(line, (e) => hill(e));
  const carved = carve(dense);
  for (let i = 1; i < carved.length; i++)
    expect(Math.abs(carved[i]!.z - carved[i - 1]!.z)).toBeLessThanOrEqual(
      0.12 * (carved[i]!.s - carved[i - 1]!.s) + 1e-9,
    );
  expect(carved[0]!.z).toBeCloseTo(hill(0), 6);
  const deck = gradeSeparated(dense);
  expect(deck[100 > deck.length ? 0 : Math.floor(deck.length / 2)]!.z).toBeCloseTo(
    (deck[0]!.z + deck[deck.length - 1]!.z) / 2,
    1,
  );
  const at = profileZ(carved);
  expect(at(0, 5)).toBeCloseTo(carved[0]!.z, 6);
  expect(roadElevation(line, (e) => hill(e), true)(100, 0)).toBeCloseTo(0, 6);
});

test("a draped road is one part where it is flat and several where it climbs, sharing their ends", () => {
  const flat = drapeLine(
    [
      [0, 0],
      [20000, 0],
    ],
    () => 10,
    0.1,
  );
  expect(flat).toHaveLength(1);
  const slope = drapeLine(
    [
      [0, 0],
      [20000, 0],
    ],
    (e) => e * 0.05,
    0.25,
  );
  expect(slope.length).toBeGreaterThan(1);
  for (const [i, p] of slope.slice(1).entries())
    expect(p.points_cm[0]).toEqual(slope[i]!.points_cm[slope[i]!.points_cm.length - 1]!);
});

// ---------------------------------------------------------------------------------------------
// The compile
// ---------------------------------------------------------------------------------------------

const MARK = "PROV-MARK-7f3a";
const ids = (...k: string[]) => numericIds(k);
const house = (
  id: string,
  e: number,
  n: number,
  w: number,
  d: number,
  extra: Partial<PyramidFeature> = {},
): PyramidFeature => ({
  id,
  cls: "building",
  p: JSON.stringify({ _geometry: [MARK, id] }),
  states: [
    {
      born_seq: 3,
      parts: [
        [
          [e, n],
          [e + w, n],
          [e + w, n + d],
          [e, n + d],
        ],
      ],
      z: 20,
      top: 27,
    },
  ],
  ...extra,
});

function town(): { features: PyramidFeature[]; keys: string[] } {
  const features: PyramidFeature[] = [
    // Two superchunks apart: 0..800 and 800..1600 east.
    house("h-1", 30, 30, 12, 10),
    house("h-2", 42, 30, 12, 10),
    // Its walls cross the 200 m border between chunks 0 and 1 while its box's centre is in chunk 0.
    house("h-cross", 180, 50, 30, 12),
    // A building rebuilt at event 9 on the same lot: a history of two outlines.
    house("h-rebuilt", 430, 100, 10, 10, {
      states: [
        {
          born_seq: 3,
          died_seq: 9,
          parts: [
            [
              [430, 100],
              [440, 100],
              [440, 110],
              [430, 110],
            ],
          ],
          z: 20,
          top: 25,
        },
        {
          born_seq: 9,
          parts: [
            [
              [430, 100],
              [442, 100],
              [442, 112],
              [430, 112],
            ],
          ],
          z: 20,
          top: 28,
        },
      ],
    }),
    house("h-far", 1000, 40, 10, 8),
    {
      id: "tree-1",
      cls: "canopy",
      p: JSON.stringify({ _geometry: [MARK] }),
      states: [
        {
          born_seq: 0,
          parts: [
            [
              [60, 80],
              [64, 80],
              [64, 84],
              [60, 84],
            ],
          ],
          z: 20,
          top: 30,
        },
      ],
    },
    {
      id: "road-1",
      cls: "road",
      p: JSON.stringify({ _geometry: [MARK] }),
      states: [
        {
          born_seq: 0,
          parts: [
            [
              [-20, 10],
              [150, 10],
              [260, 10],
              [900, 10],
            ],
          ],
          z: 20,
        },
      ],
    },
    {
      id: "bridge-1",
      cls: "road",
      p: JSON.stringify({ _geometry: [MARK] }),
      grade_separated: true,
      states: [
        {
          born_seq: 0,
          parts: [
            [
              [300, 300],
              [330, 300],
            ],
          ],
          z: 20,
        },
      ],
    },
    {
      id: "fence-1",
      cls: "line",
      p: JSON.stringify({ _geometry: [MARK] }),
      states: [
        {
          born_seq: 0,
          parts: [
            [
              [0, 20],
              [60, 20],
            ],
          ],
          z: 20,
        },
      ],
    },
  ];
  return { features, keys: [...features.map((f) => f.id), "old-1", "old-2"] };
}

function compile() {
  const { features, keys } = town();
  const idm = numericIds(keys);
  const blobs = compilePyramid({
    features,
    groundAt: (e) => 20 + e * 0.002,
    ids: idm,
    epochStarts: [1, 9],
    past: [
      {
        id: "old-1",
        superchunk_id: superchunkIdOfChunkId(0x7fff7fff),
        valid_from: [0, LIVE_SEQ],
        valid_to: [1931, 1931],
      },
    ],
    lineage: [{ from: "old-1", to: "old-2", kind: 1 }],
  });
  return { blobs, idm, features };
}

const of = (blobs: PyramidBlob[], role: PyramidBlob["role"]) => blobs.filter((b) => b.role === role);
const dec = (b: PyramidBlob) => decodeBinary(b.bytes);

test("the compile is deterministic and emits LOD 0 per chunk, LOD 1 and LOD 2 per superchunk", () => {
  const a = compile().blobs;
  const b = compile().blobs;
  expect(a.map((x) => Buffer.from(x.bytes).toString("hex"))).toEqual(
    b.map((x) => Buffer.from(x.bytes).toString("hex")),
  );
  const chunks = of(a, "lod0").map((x) => x.chunk_id);
  expect(new Set(chunks).size).toBe(chunks.length);
  expect(chunks.length).toBeGreaterThanOrEqual(4);
  // A superchunk with buildings has one neighbourhood file and one overview; one with only a fence has neither.
  for (const sc of new Set(
    of(a, "lod0")
      .filter((x) => x.entities.some((e) => e.startsWith("h-")))
      .map((x) => x.superchunk_id),
  )) {
    const squares = of(a, "lod1").filter((x) => x.superchunk_id === sc);
    // One neighbourhood file per 400 m square, at most four to a superchunk, each named by its south-west chunk.
    expect(squares.length).toBeGreaterThanOrEqual(1);
    expect(squares.length).toBeLessThanOrEqual(4);
    for (const q of squares) expect(squareIdOfChunkId(q.chunk_id)).toBe(q.chunk_id);
    expect(of(a, "lod2").filter((x) => x.superchunk_id === sc)).toHaveLength(1);
  }
  expect(of(a, "lod0").every((x) => dec(x).header.lod === 0)).toBe(true);
  expect(of(a, "lod1").every((x) => dec(x).header.lod === 1)).toBe(true);
  expect(of(a, "lod2").every((x) => dec(x).header.lod === 2)).toBe(true);
  // A small edit to one building changes only its own superchunk's files.
  const edited = town();
  edited.features.find((f) => f.id === "h-far")!.states[0]!.parts = [
    [
      [1000, 40],
      [1011, 40],
      [1011, 48],
      [1000, 48],
    ],
  ];
  const c = compilePyramid({
    features: edited.features,
    groundAt: (e) => 20 + e * 0.002,
    ids: numericIds(edited.keys),
    epochStarts: [1, 9],
  });
  const hex = (x: PyramidBlob) => Buffer.from(x.bytes).toString("hex");
  const farSc = superchunkIdOfChunkId(of(a, "lod0").find((x) => x.entities.includes("h-far"))!.chunk_id);
  const changed = c.filter(
    (x) => !a.some((y) => y.role === x.role && y.chunk_id === x.chunk_id && hex(y) === hex(x)),
  );
  expect(changed.length).toBeGreaterThan(0);
  expect(changed.every((x) => x.superchunk_id === farSc)).toBe(true);
  expect(of(a, "lod2").find((x) => x.superchunk_id === farSc)!.bytes.length).toBeLessThan(15000);
});

test("a river longer than a superchunk compiles at every level, cut to the chunks it crosses", () => {
  const blobs = compilePyramid({
    features: [
      {
        id: "river",
        cls: "water",
        states: [
          {
            born_seq: 0,
            parts: [
              [
                [0, 0],
                [3500, 0],
                [3500, 50],
                [0, 50],
              ],
            ],
            z: 10,
          },
        ],
      },
    ],
    groundAt: () => 10,
    ids: numericIds(["river"]),
    epochStarts: [],
  });
  expect(of(blobs, "lod2").length).toBeGreaterThan(1);
  expect(of(blobs, "lod0").length).toBe(18);
});

test("history pools are uint32 intervals at all three LODs, and the rebuilt building keeps both outlines", () => {
  const { blobs, idm } = compile();
  for (const role of ["lod0", "lod1", "lod2"] as const) {
    for (const b of of(blobs, role)) {
      const d = dec(b);
      expect(d.versions.length).toBeGreaterThan(0);
      for (const v of d.versions) {
        expect(v.born_seq).toBeGreaterThanOrEqual(0);
        expect(v.born_seq).toBeLessThan(v.died_seq);
        expect(v.died_seq).toBeLessThanOrEqual(LIVE_SEQ);
        expect(v.geom_idx).toBeLessThan(d.features.length);
      }
    }
  }
  const rebuilt = idm.get("h-rebuilt")!;
  const at0 = of(blobs, "lod0").flatMap((b) => dec(b).features.filter((f) => f.entity_id === rebuilt));
  expect(at0).toHaveLength(2);
  const v0 = of(blobs, "lod0").flatMap((b) => {
    const d = dec(b);
    return d.versions.filter((v) => d.features[v.geom_idx]!.entity_id === rebuilt);
  });
  expect(v0.map((v) => [v.born_seq, v.died_seq])).toEqual([
    [3, 9],
    [9, LIVE_SEQ],
  ]);
  const v2 = of(blobs, "lod2").flatMap((b) => {
    const d = dec(b);
    return d.versions.filter((v) => d.features[v.geom_idx]!.entity_id === rebuilt);
  });
  expect(v2.length).toBeLessThanOrEqual(2);
  expect(v2[v2.length - 1]!.died_seq).toBe(LIVE_SEQ);
  // LOD 2 carries an equal-area box per footprint; LOD 1 carries the tree canopy with its flag.
  expect(
    of(blobs, "lod2").every(
      (b) => dec(b).obbs.length === dec(b).features.filter((f) => f.kind === "polygon").length,
    ),
  ).toBe(true);
  expect(
    of(blobs, "lod1").some((b) => dec(b).features.some((f) => (f.facade.flags & FLAG_CANOPY) !== 0)),
  ).toBe(true);
});

test("Clock 2 past sidecars hold the old incarnations and who replaced them", () => {
  const { blobs, idm } = compile();
  const [past] = of(blobs, "past");
  const d = dec(past!);
  expect(d.features).toHaveLength(0);
  expect(d.past).toEqual([
    {
      entity_id: idm.get("old-1")!,
      valid_from_min: 0,
      valid_from_max: LIVE_SEQ,
      valid_to_min: 1931,
      valid_to_max: 1931,
    },
  ]);
  expect(d.lineage).toEqual([{ from_entity: idm.get("old-1")!, to_entity: idm.get("old-2")!, kind: 1 }]);
});

test("provenance lives only in the lazy inspect file, never in a binary chunk", () => {
  const { blobs, idm } = compile();
  for (const b of blobs.filter((x) => x.role !== "inspect"))
    expect(Buffer.from(b.bytes).includes(MARK)).toBe(false);
  const inspects = of(blobs, "inspect");
  expect(inspects.length).toBeGreaterThan(0);
  const all = inspects.flatMap((i) => parseInspect(new TextDecoder().decode(i.bytes)).entries);
  expect(all.every((e) => e._p.includes(MARK))).toBe(true);
  expect(all.some((e) => e.entity_id === idm.get("h-1") && e._id === "h-1")).toBe(true);
});

test("a road spanning 200 m chunks is cut on the border with the same vertex on both sides, and bridges and slopes are flagged and draped", () => {
  const { blobs, idm } = compile();
  const road = idm.get("road-1")!;
  const pieces = of(blobs, "lod0").flatMap((b) =>
    dec(b)
      .features.filter((f) => f.entity_id === road)
      .map((f) => ({ b, f })),
  );
  const border = CHUNK_CM; // x = 200 m
  const left = pieces.filter(
    (p) => p.f.points_cm.some(([x]) => x === border) && p.f.points_cm.every(([x]) => x <= border),
  );
  const right = pieces.filter(
    (p) => p.f.points_cm.some(([x]) => x === border) && p.f.points_cm.every(([x]) => x >= border),
  );
  expect(left.length).toBeGreaterThan(0);
  expect(right.length).toBeGreaterThan(0);
  const edgeAt = (list: typeof pieces) => list.flatMap((p) => p.f.points_cm.filter(([x]) => x === border));
  expect(edgeAt(left)[edgeAt(left).length - 1]).toEqual(edgeAt(right)[0]!);
  // Every part number is unique within its chunk.
  for (const b of of(blobs, "lod0")) {
    const keys = dec(b)
      .features.filter((f) => f.entity_id === road)
      .map((f) => f.part_idx);
    expect(new Set(keys).size).toBe(keys.length);
  }
  // The road climbs 0.2 m per 100 m of the test ground, so it is draped in more than one part somewhere.
  expect(pieces.length).toBeGreaterThan(4);
  const bridge = idm.get("bridge-1")!;
  const deck = of(blobs, "lod2").flatMap((b) => dec(b).features.filter((f) => f.entity_id === bridge));
  expect(deck.length).toBeGreaterThan(0);
  expect(deck.every((f) => (f.facade.flags & FLAG_GRADE_SEPARATED) !== 0)).toBe(true);
});

test("a building whose walls cross a chunk edge is on the collision list of every chunk its box reaches", () => {
  const { blobs, idm } = compile();
  const id = idm.get("h-cross")!;
  const holders = of(blobs, "lod0").filter((b) => dec(b).features.some((f) => f.entity_id === id));
  expect(holders.length).toBe(2);
  const owners = holders.map((b) => dec(b).features.find((f) => f.entity_id === id)!.chunk_id);
  expect(new Set(owners).size).toBe(1);
  const [own, foreign] = [
    holders.find((b) => b.chunk_id === owners[0]),
    holders.find((b) => b.chunk_id !== owners[0]),
  ];
  expect(own).toBeDefined();
  expect(foreign).toBeDefined();
  // Its centre is in one chunk; the other chunk still knows the wall that reaches into it.
  const [cx] = unpackCellId(owners[0]!);
  expect(cx).toBe(0);
  expect(unpackCellId(foreign!.chunk_id)[0]).toBe(1);
});

test("the tile index links every file, its errors shrink from parent to child, and each tile has a real box", () => {
  const { blobs } = compile();
  const refs = new Map(
    blobs.map((b, i) => [
      b,
      {
        url: `blobs/${String(i).padStart(64, "0")}.bin`,
        sha256: String(i).padStart(64, "0"),
        bytes: b.bytes.length,
      },
    ]),
  );
  const plan = planPyramid(blobs, refs);
  const known = new Set([...refs.values()].map(blobUri));
  expect(validateTileset(plan.tileset, (u) => known.has(u))).toEqual([]);
  const links = tileLinks(plan.tileset);
  expect(links.length).toBe(of(blobs, "lod0").length + of(blobs, "lod1").length + of(blobs, "lod2").length);
  expect(new Set(links).size).toBe(links.length);
  for (const sc of plan.tileset.root.children!) {
    expect(sc.geometricError).toBeLessThan(plan.tileset.root.geometricError);
    for (const mid of sc.children ?? []) {
      expect(mid.geometricError).toBeLessThan(sc.geometricError);
      for (const leaf of mid.children ?? []) expect(leaf.geometricError).toBeLessThan(mid.geometricError);
    }
  }
  // The levels step 800 m, 400 m, 200 m: each chunk hangs under the 400 m square that holds it.
  const squareTiles = plan.tileset.root.children!.flatMap((sc) =>
    (sc.children ?? []).filter((t) => t.extras?.lod === 1),
  );
  expect(squareTiles.length).toBe(of(blobs, "lod1").length);
  for (const q of squareTiles)
    for (const leaf of q.children ?? [])
      expect(squareIdOfChunkId(leaf.extras!.chunk_id as number)).toBe(q.extras!.square_id as number);
  // Heights are real: a tile over buildings reaches their roofs.
  expect(
    Math.max(...plan.tileset.root.children!.map((t) => t.boundingVolume.box[2]! + t.boundingVolume.box[11]!)),
  ).toBeGreaterThanOrEqual(27);
  // Broken indexes are found.
  const broken = structuredClone(plan.tileset);
  broken.root.children![0]!.geometricError = 9999;
  broken.root.children![0]!.content = { uri: "missing.bin" };
  expect(validateTileset(broken, (u) => known.has(u)).length).toBeGreaterThanOrEqual(2);
  expect(validateTileset(buildTileset([]), () => true)).toEqual([]);
  // The first street view: the index, the start superchunk's overview, the squares and chunks near the camera.
  const files = firstViewFiles({ uri: "tileset.json" }, plan.tiles, [40, 40]);
  expect(files[0]).toBe("tileset.json");
  expect(files.length).toBeGreaterThanOrEqual(4);
  expect(files.length).toBeLessThanOrEqual(3 + 4);
});

test("a square's box holds its whole ground, not only the houses in it: a walker beside them keeps the lawn", () => {
  // One house in the north-east corner of the square 2 east, 1 north (400 to 600 m, 200 to 400 m).
  const id = packCellId(2, 1);
  const house = { uri: "h.bin", bounds: [560, 370, 575, 382] as [number, number, number, number] };
  const sc = {
    id: packCellId(0, 0),
    bounds: [0, 0, 800, 800] as [number, number, number, number],
    z: [3, 30] as [number, number],
    lod2: null,
    lod1: [{ ...house, id: squareIdOfChunkId(id), z: [20, 29] as [number, number] }],
    chunks: [{ ...house, id, z: [20, 29] as [number, number] }],
  };
  const ts = buildTileset([sc]);
  const leaf = ts.root.children![0]!.children![0]!.children![0]!;
  const b = leaf.boundingVolume.box;
  expect([b[0]! - b[3]!, b[1]! - b[7]!, b[0]! + b[3]!, b[1]! + b[7]!]).toEqual([385, 185, 615, 415]);
  // The whole ground and 15 m round it, as a road along the line between two squares is drawn by one of them.
  // Down to the lowest thing nearby, up to the roof.
  expect([b[2]! - b[11]!, b[2]! + b[11]!]).toEqual([3, 29]);
  // Every parent still holds it, and what the first street view fetches is told by the houses, as before.
  expect(validateTileset(ts, () => true)).toEqual([]);
  expect(firstViewFiles({ uri: "t.json" }, [sc], [100, 100])).not.toContain("h.bin");
});

test("the rough file holds roofs, colors, land and water, marks a guessed color, and prints its size", () => {
  const known = packLook({
    roof: "hip",
    ridge_deg: 90,
    wall: [0xd8, 0xc7, 0xa3],
    roofColor: [0x4d, 0x4f, 0x55],
    guessed: false,
  });
  const guess = packLook({
    roof: "gable",
    ridge_deg: 45,
    wall: [0xe9, 0xe4, 0xd8],
    roofColor: [0x3f, 0x41, 0x46],
    guessed: true,
  });
  const square = (e: number, n: number): [number, number][] => [
    [e, n],
    [e + 12, n],
    [e + 12, n + 10],
    [e, n + 10],
  ];
  const features: PyramidFeature[] = [
    {
      id: "b-known",
      cls: "building",
      states: [{ born_seq: 0, parts: [square(10, 10)], z: 20, top: 26 }],
      facade: known,
    },
    {
      id: "b-guess",
      cls: "building",
      states: [{ born_seq: 0, parts: [square(60, 10)], z: 20, top: 26 }],
      facade: guess,
    },
    {
      id: "pond",
      cls: "water",
      states: [
        {
          born_seq: 0,
          parts: [
            [
              [100, 100],
              [160, 100],
              [160, 150],
              [100, 150],
            ],
          ],
          z: 18,
        },
      ],
    },
    {
      id: "road",
      cls: "road",
      states: [
        {
          born_seq: 0,
          parts: [
            [
              [0, 40],
              [300, 40],
              [600, 40],
            ],
          ],
          z: 20,
        },
      ],
    },
  ];
  const blobs = compilePyramid({
    features,
    groundAt: (e) => 20 + e * 0.05,
    ids: numericIds(features.map((f) => f.id)),
    epochStarts: [],
  });
  const rough = blobs.filter((b) => b.role === "lod2");
  expect(rough.length).toBeGreaterThan(0);
  const recs = rough.flatMap((b) => decodeBinary(b.bytes).features);
  const idOf = (id: string) => numericIds(features.map((f) => f.id)).get(id)!;
  const of1 = (id: string) => recs.filter((r) => r.entity_id === idOf(id));
  // Roofs and colors, as the maker wrote them.
  const k = unpackLook(of1("b-known")[0]!.facade);
  expect(k.roof).toBe("hip");
  expect(k.guessed).toBe(false);
  expect(Math.abs(k.ridge_deg - 90)).toBeLessThan(1);
  for (const [got, want] of [
    [k.wall, [0xd8, 0xc7, 0xa3]],
    [k.roofColor, [0x4d, 0x4f, 0x55]],
  ] as const)
    for (const i of [0, 1, 2]) expect(Math.abs(got[i]! - want[i]!)).toBeLessThanOrEqual(36);
  // A color nobody knows is marked as a guess.
  const g = unpackLook(of1("b-guess")[0]!.facade);
  expect(g.guessed).toBe(true);
  expect(g.roof).toBe("gable");
  // Water is flagged, and is not a building.
  expect(of1("pond").length).toBeGreaterThan(0);
  expect(of1("pond").every((r) => (r.facade.flags & FLAG_WATER) !== 0)).toBe(true);
  expect(of1("b-known").every((r) => (r.facade.flags & FLAG_WATER) === 0)).toBe(true);
  // Land: the road follows the hill, so its parts stand at several heights.
  expect(new Set(of1("road").map((r) => r.base_z_offset_cm)).size).toBeGreaterThan(2);
  // Its size is printed from the compressed files.
  const size = roughFileSize(blobs);
  expect(size.files).toBe(rough.length);
  expect(size.gzipBytes).toBeGreaterThan(0);
  expect(size.gzipBytes).toBeLessThan(size.bytes);
});

test("on a slope a wall reaches the lowest ground under its outline at every level, a road keeps its width and a tree its height, and each superchunk has its land", () => {
  const ground = (e: number, n: number) => 40 - 0.2 * e + 0.1 * n;
  const ring = (e: number, n: number): [number, number][] => [
    [e, n],
    [e + 12, n],
    [e + 12, n + 10],
    [e, n + 10],
  ];
  const features: PyramidFeature[] = [
    {
      id: "b-slope",
      cls: "building",
      states: [{ born_seq: 0, parts: [ring(10, 10)], z: ground(10, 10), top: ground(10, 10) + 6 }],
      facade: { floors: 2 },
    },
    {
      id: "road",
      cls: "road",
      facade: { uv_cm: 700 },
      states: [
        {
          born_seq: 0,
          parts: [
            [
              [0, 40],
              [300, 40],
            ],
          ],
          z: 20,
        },
      ],
    },
    {
      id: "tree",
      cls: "canopy",
      states: [
        {
          born_seq: 0,
          parts: [
            Array.from({ length: 8 }, (_, k): [number, number] => [
              86 + 3 * Math.cos((k * Math.PI) / 4),
              16 + 3 * Math.sin((k * Math.PI) / 4),
            ]),
          ],
          z: ground(86, 16),
          top: ground(86, 16) + 11,
        },
      ],
    },
  ];
  const blobs = compilePyramid({
    features,
    groundAt: ground,
    land: { originH: 20 },
    ids: numericIds(features.map((f) => f.id)),
    epochStarts: [],
  });
  const ids = numericIds(features.map((f) => f.id));
  for (const role of ["lod0", "lod1", "lod2"] as const) {
    const recs = of(blobs, role).flatMap((b) => {
      const d = dec(b);
      return d.features.map((f) => ({ f, z: d.header.origin_enu_f64[2] + f.base_z_offset_cm / 100 }));
    });
    // The wall reaches the lowest ground under the outline (and a little past it): never stops above it.
    const house = recs.find((r) => r.f.entity_id === ids.get("b-slope"))!;
    const lowest = Math.min(...house.f.points_cm.map(([x, y]) => ground(x / 100, y / 100)));
    const bottom = house.z - house.f.skirt_cm / 100;
    expect(bottom).toBeLessThanOrEqual(lowest + 1e-6);
    expect(bottom).toBeGreaterThan(lowest - 0.6);
    // A road is a road with its width; a tree carries its height at every level that draws it.
    {
      const road = recs.find((r) => r.f.entity_id === ids.get("road"))!;
      expect(road.f.facade.flags & FLAG_ROAD).toBe(FLAG_ROAD);
      expect(road.f.facade.uv_cm).toBe(700);
    }
    const tree = recs.find((r) => r.f.entity_id === ids.get("tree"))!;
    expect(tree.f.facade.flags & FLAG_CANOPY).toBe(FLAG_CANOPY);
    expect(tree.f.facade.floors).toBe(11);
    // The rough town's tree is a simple crown: four corners, not eight.
    expect(tree.f.points_cm).toHaveLength(role === "lod2" ? 4 : 8);
  }
  // One land file per superchunk, in the ground file's own format, on a coarse grid that follows the slope.
  const lands = of(blobs, "land");
  expect(lands.map((l) => l.superchunk_id).sort()).toEqual(
    [...new Set(of(blobs, "lod0").map((b) => b.superchunk_id))].sort(),
  );
  for (const l of lands) {
    const g = nodesOf(ChunkGround.parse(JSON.parse(new TextDecoder().decode(l.bytes))));
    for (const [e, n] of [
      [g.e0 + 40, g.n0 + 60],
      [g.e0 + 400, g.n0 + 700],
    ] as const)
      expect(Math.abs(sampleNodes(g, e, n) - (ground(e, n) - 20))).toBeLessThan(0.06);
  }
  // A release with no ground has no land files.
  expect(
    of(
      compilePyramid({
        features,
        groundAt: () => 20,
        ids: numericIds(features.map((f) => f.id)),
        epochStarts: [],
      }),
      "land",
    ),
  ).toHaveLength(0);
});

test("a road's width is the record's own, else the layer's default, else 7 m", () => {
  expect(roadWidthCm({ "road.surface_width_m": 9.5 }, null)).toBe(950);
  expect(roadWidthCm({}, { default_width_m: 6 })).toBe(600);
  expect(roadWidthCm({ "road.surface_width_m": 0 }, null)).toBe(700);
  expect(roadWidthCm({ w: 5 }, { width: "w" })).toBe(500);
});

test("numeric ids are stable when others are added, never 0, and never collide", () => {
  const a = ids("a", "b", "c");
  const b = ids("a", "b", "c", "d", "e");
  for (const k of ["a", "b", "c"]) expect(b.get(k)).toBe(a.get(k));
  expect(new Set(b.values()).size).toBe(5);
  expect([...b.values()].every((v) => v > 0 && v <= 0xffffffff)).toBe(true);
});

// ---------------------------------------------------------------------------------------------
// Testville
// ---------------------------------------------------------------------------------------------

const ROOT = join(import.meta.dir, "../..");
const PACKS = [join(ROOT, "packs/core"), join(ROOT, "packs/house-keys"), join(ROOT, "tests/fixtures/packs")];
const TOWN = "zz-qq-testville";
const hasDb = Boolean(process.env.OPENTOWN_TEST_DATABASE_URL);
let db: TestDb;
let out: string;

beforeAll(async () => {
  if (!hasDb) return;
  db = await freshDatabase("publish-lod");
  out = mkdtempSync(join(tmpdir(), "opentown-lod-"));
  await syncPacks(db.sql, PACKS);
  await resolveTown(db.sql, TOWN);
});
afterAll(async () => {
  await db?.drop();
  if (out) rmSync(out, { recursive: true, force: true });
});

test.skipIf(!hasDb)(
  "publishing Testville writes a tile index whose links resolve, all three LODs, and fills artifact_entities",
  async () => {
    const log: string[] = [];
    await publishTown(db.sql, TOWN, localStore(out), (m) => log.push(m));
    const live = JSON.parse(readFileSync(join(out, "data/testville/live.json"), "utf8"));
    const read = (u: string) => readFileSync(join(out, "data", u));
    const m = ReleaseManifest.parse(JSON.parse(read(live.manifest.url).toString()));
    expect(m.pyramid).toBeDefined();
    const pm = PyramidManifest.parse(JSON.parse(read(m.pyramid!.url).toString()));
    expect(pm.high_water_seq).toBe(live.high_water_seq);
    expect(pm.format_version).toBe(1);
    expect(pm.superchunks.length).toBeGreaterThan(0);
    const tileset = JSON.parse(read(pm.tileset.url).toString());
    const dir = (u: string) => join(out, "data", pm.tileset.url.replace(/[^/]+$/, ""), u);
    expect(validateTileset(tileset, (u) => existsSync(dir(u)))).toEqual([]);
    expect(tileLinks(tileset).length).toBeGreaterThan(0);
    // One LOD 0 file per chunk, and a LOD 1 file per 400 m square and a LOD 2 file per superchunk that has buildings.
    const lod0 = pm.superchunks.flatMap((s) => s.chunks);
    expect(new Set(lod0.map((c) => c.id)).size).toBe(lod0.length);
    for (const c of lod0) expect(decodeBinary(read(c.lod0.url)).header.lod).toBe(0);
    for (const s of pm.superchunks) {
      for (const q of s.lod1) expect(decodeBinary(read(q.lod1.url)).header.lod).toBe(1);
      if (s.lod2) expect(decodeBinary(read(s.lod2.url)).header.lod).toBe(2);
      if (s.inspect) parseInspect(read(s.inspect.url).toString());
    }
    expect(pm.superchunks.some((s) => s.lod1.length) && pm.superchunks.some((s) => s.lod2)).toBe(true);
    expect(pm.first_view.files).toBeGreaterThanOrEqual(2);
    expect(log.some((l) => l.includes("the first street view fetches"))).toBe(true);
    // Every blob the pyramid names is indexed by the entities it holds, for all three LODs.
    const rows = await db.sql<{ artifact_kind: string; n: number }[]>`
    SELECT artifact_kind, count(DISTINCT blob_hash)::int AS n FROM artifact_entities GROUP BY artifact_kind`;
    const kinds = new Map(rows.map((r) => [r.artifact_kind, r.n]));
    expect(kinds.get("live") ?? 0).toBeGreaterThanOrEqual(lod0.length);
    expect(kinds.get("overview") ?? 0).toBeGreaterThan(0);
    expect(kinds.get("inspect") ?? 0).toBeGreaterThan(0);
    // Each file the pyramid manifest names, at every LOD and the inspect file, is indexed by its hash.
    const named = pm.superchunks.flatMap((s) => [
      ...s.chunks.map((c) => c.lod0.sha256),
      ...s.lod1.map((q) => q.lod1.sha256),
      ...[s.lod2, s.inspect].flatMap((r) => (r ? [r.sha256] : [])),
    ]);
    const indexed = new Set(
      (await db.sql<{ blob_hash: string }[]>`SELECT DISTINCT blob_hash FROM artifact_entities`).map(
        (r) => r.blob_hash,
      ),
    );
    expect(named.filter((h) => !indexed.has(h))).toEqual([]);
    // Binary chunks carry no provenance strings.
    for (const c of lod0) expect(read(c.lod0.url).includes("_geometry")).toBe(false);
  },
);

test("the ground a coarse land is sampled from carries the nearest chunk's edge past the town, never a cliff to the datum", () => {
  // One 200 m chunk, flat at 30 m over a datum of 100 m, on a 10 m grid.
  const flat = ChunkGround.parse({
    v: 1,
    id: "0_0",
    e0: 0,
    n0: 0,
    cell_m: 10,
    cols: 21,
    rows: 21,
    unit_m: 0.01,
    data: packNodes(new Int16Array(21 * 21).fill(3000), 21, 21),
  });
  const at = groundSampler({ chunks: new Map([["0_0", flat]]) } as never, 200, 100);
  expect(at(100, 100)).toBeCloseTo(130, 3);
  // The next chunk east has no file, and neither has the one far south-west: both carry the edge, not 100.
  expect(at(200, 100)).toBeCloseTo(130, 3);
  expect(at(350, 100)).toBeCloseTo(130, 3);
  expect(at(-500, -500)).toBeCloseTo(130, 3);
  // No ground at all: the datum.
  expect(groundSampler(null, 200, 100)(5, 5)).toBe(100);
});
