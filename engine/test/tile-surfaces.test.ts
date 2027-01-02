// What a streamed tile draws, at all three levels, on an invented slope: buildings stand on the land with their recorded
// colours, roads lie on it, a tree is a trunk and a crown and never a building, and the land is there under them all.
import { expect, test } from "bun:test";
import { ChunkGround, decodeBinary, packLook, unpackLook } from "@opentown/contracts";
import * as THREE from "three";
import {
  compilePyramid,
  landOf,
  numericIds,
  type PyramidBlob,
  type PyramidFeature,
} from "../../core/src/publish/lod";
import { ROOF_LAYER } from "../src/render/atlas";
import { TownLand } from "../src/streaming/land";
import { PLAIN_LAYER, surfaceKindOf, trianglesOf } from "../src/streaming/tile-triangles";
import { tileMeshOf, VersionTable } from "../src/streaming/tiles";

/** A slope that falls to the east and rises to the north, so a house's first corner is not its lowest. */
const ground = (e: number, n: number) => 40 - 0.05 * e + 0.1 * n;

const ring = (e: number, n: number): [number, number][] => [
  [e, n],
  [e + 12, n],
  [e + 12, n + 10],
  [e, n + 10],
];

const RED = packLook({
  roof: "gable",
  ridge_deg: 90,
  wall: [200, 60, 50],
  roofColor: [96, 96, 64],
  guessed: false,
});
const BLUE = packLook({
  roof: "hip",
  ridge_deg: 0,
  wall: [60, 90, 200],
  roofColor: [150, 70, 40],
  guessed: false,
});

const features: PyramidFeature[] = [
  {
    id: "red",
    cls: "building",
    facade: { floors: 2, ...RED },
    states: [{ born_seq: 0, parts: [ring(10, 10)], z: ground(10, 10), top: ground(10, 10) + 7 }],
  },
  {
    id: "blue",
    cls: "building",
    facade: { floors: 2, ...BLUE },
    states: [{ born_seq: 0, parts: [ring(40, 10)], z: ground(40, 10), top: ground(40, 10) + 7 }],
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
            [0, 60],
            [150, 60],
          ],
        ],
        z: ground(0, 60),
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
            90 + 3 * Math.cos((k * Math.PI) / 4),
            30 + 3 * Math.sin((k * Math.PI) / 4),
          ]),
        ],
        z: ground(90, 30),
        top: ground(90, 30) + 10,
      },
    ],
  },
];
const ids = numericIds(features.map((f) => f.id));
const idOf = (n: number) => [...ids].find(([, v]) => v === n)![0];
const blobs = compilePyramid({
  features,
  groundAt: ground,
  land: { originH: 20 },
  ids,
  epochStarts: [],
});

const land = new TownLand(new THREE.MeshBasicMaterial());
for (const b of blobs.filter((x) => x.role === "land"))
  land.add(b.superchunk_id, JSON.parse(new TextDecoder().decode(b.bytes)));

const LEVELS = ["lod0", "lod1", "lod2"] as const;
const of = (role: (typeof LEVELS)[number]) => blobs.filter((b) => b.role === role);

interface Drawn {
  mesh: THREE.Mesh;
  versions: VersionTable;
  /** A part's triangles, by feature name. */
  parts: Map<string, { first: number; count: number }[]>;
}

function draw(b: PyramidBlob): Drawn {
  const versions = new VersionTable();
  const mesh = tileMeshOf(b.bytes, {
    material: new THREE.MeshBasicMaterial(),
    versions,
    landAt: (e, n) => (land.height(e, n) ?? 0) + 20,
  });
  const parts = new Map<string, { first: number; count: number }[]>();
  for (const p of mesh.userData.town.parts as { entity_id: number; first: number; count: number }[]) {
    const name = idOf(p.entity_id);
    parts.set(name, [...(parts.get(name) ?? []), p]);
  }
  return { mesh, versions, parts };
}

/** Every vertex of a part in the tile's own east, north, up, with its layer and colour. */
function vertices(d: Drawn, name: string) {
  const pos = d.mesh.geometry.getAttribute("position");
  const layer = d.mesh.geometry.getAttribute("aLayer");
  const version = d.mesh.geometry.getAttribute("aVersionIdx");
  const out: { e: number; n: number; z: number; layer: number; tint: number[] }[] = [];
  for (const p of d.parts.get(name) ?? [])
    for (let v = p.first * 3; v < (p.first + p.count) * 3; v++)
      out.push({
        e: pos.getX(v) + d.mesh.position.x,
        n: pos.getY(v) + d.mesh.position.y,
        z: pos.getZ(v) + d.mesh.position.z,
        layer: layer.getX(v),
        tint: d.versions.rows[version.getX(v)]!.tint,
      });
  return out;
}

const within = (a: number[], b: number[], by: number) => a.every((x, i) => Math.abs(x - b[i]!) <= by);

for (const level of LEVELS) {
  test(`at ${level} a building stands on the land, a road lies on it, and each building keeps its own colour`, () => {
    const tiles = of(level).map(draw);
    expect(tiles.length).toBeGreaterThan(0);
    // The land is under the tile: its file is published and its height is there to stand on.
    for (const b of of(level))
      expect(
        land.height(
          decodeBinary(b.bytes).header.origin_enu_f64[0],
          decodeBinary(b.bytes).header.origin_enu_f64[1],
        ),
      ).not.toBeNull();
    const both = (name: string) => tiles.flatMap((t) => vertices(t, name));
    for (const [name, at] of [
      ["red", ring(10, 10)],
      ["blue", ring(40, 10)],
    ] as const) {
      const v = both(name);
      expect(v.length).toBeGreaterThan(0);
      const lowest = Math.min(...v.map((p) => p.z));
      // Its lowest point is no more than half a metre above the land under it, at every point that low.
      for (const p of v.filter((q) => q.z - lowest < 0.01))
        expect(p.z - (land.height(p.e, p.n)! + 20)).toBeLessThanOrEqual(0.5);
      // And it reaches down to the lowest ground under its outline, so on the slope no wall stops in the air.
      expect(lowest).toBeLessThanOrEqual(Math.min(...at.map(([e, n]) => ground(e, n))) + 1e-6);
    }
    // The recorded colours reach the picture: walls and roofs differ between the two, and are what was recorded.
    const colourOf = (name: string, roof: boolean) =>
      both(name).find((p) => (p.layer === ROOF_LAYER) === roof)!.tint;
    expect(colourOf("red", false)).not.toEqual(colourOf("blue", false));
    expect(colourOf("red", true)).not.toEqual(colourOf("blue", true));
    // Each is the colour the file holds for it (a wall in 5-6-5 bits, a roof in 3-3-2).
    expect(within(colourOf("red", false), [...unpackLook(RED).wall, 255], 0)).toBe(true);
    expect(within(colourOf("blue", false), [...unpackLook(BLUE).wall, 255], 0)).toBe(true);
    expect(within(colourOf("red", true), [...unpackLook(RED).roofColor, 255], 0)).toBe(true);
    expect(within(colourOf("red", false), [200, 60, 50, 255], 8)).toBe(true);
    // A roof is a roof layer and a wall is not.
    expect(both("red").some((p) => p.layer === ROOF_LAYER)).toBe(true);
    expect(both("red").some((p) => p.layer === PLAIN_LAYER)).toBe(true);
    // The road: a strip of the recorded width laid just above the land under it.
    const road = both("road");
    expect(road.length).toBeGreaterThan(0);
    for (const p of road) {
      const above = p.z - (land.height(p.e, p.n)! + 20);
      expect(above).toBeGreaterThan(0.1);
      expect(above).toBeLessThan(0.2);
    }
    const width = Math.max(...road.map((p) => p.n)) - Math.min(...road.map((p) => p.n));
    expect(width).toBeGreaterThan(6.9);
    expect(width).toBeLessThan(7.1);
  });
}

for (const level of LEVELS) {
  test(`at ${level} a tree is one picture of its crown on the ground, never a building or a lump`, () => {
    const all = of(level).map((b) => trianglesOf(decodeBinary(b.bytes)));
    const trees = all.flatMap((t) => t.trees);
    expect(trees.length).toBe(1);
    const t = trees[0]!;
    const tile = of(level).map((b) => decodeBinary(b.bytes).header.origin_enu_f64);
    const holder = all.findIndex((x) => x.trees.length > 0);
    const [ox, oy, oz] = tile[holder]!;
    // Where the trunk meets the land, ten metres of tree, and a crown as wide as its 3 m outline is.
    expect([t.at[0] + ox, t.at[1] + oy].map((v) => Math.round(v))).toEqual([90, 30]);
    expect(Math.abs(t.at[2] + oz - ground(90, 30))).toBeLessThan(0.1);
    expect(t.heightM).toBeCloseTo(10, 1);
    expect(t.spreadM).toBeGreaterThan(4.5);
    expect(t.spreadM).toBeLessThan(6.5);
    // No triangle of the tile is the tree's: the crown is drawn by the picture, so no wall, roof or ring holds its id.
    const tree = all[holder]!;
    const part = tree.parts.find((_, k) => tree.kinds[k] === "tree")!;
    expect(part.count).toBe(0);
  });
}

test("a line that is not a road is not drawn, and each kind of record is told apart by its flags", () => {
  const kinds = of("lod0").flatMap((b) => {
    const blob = decodeBinary(b.bytes);
    return blob.features.map((f) => surfaceKindOf(f));
  });
  expect(new Set(kinds)).toEqual(new Set(["building", "road", "tree"]));
  const lines = [
    { kind: "line" as const, facade: { floors: 0, window_cols: 0, window_rows: 0, flags: 0, uv_cm: 100 } },
  ];
  expect(surfaceKindOf(lines[0]!)).toBe("line");
  const tile = decodeBinary(of("lod0")[0]!.bytes);
  tile.features = tile.features.map((f) => ({
    ...f,
    kind: "line" as const,
    facade: { ...f.facade, flags: 0 },
  }));
  expect(trianglesOf(tile).parts).toHaveLength(0);
});

test("the land file reads back as the ground it was made from, in the ground file's own format", () => {
  const sc = of("lod0")[0]!.superchunk_id;
  const file = ChunkGround.parse(
    JSON.parse(
      new TextDecoder().decode(blobs.find((b) => b.role === "land" && b.superchunk_id === sc)!.bytes),
    ),
  );
  expect(file).toEqual(landOf(sc, ground, { originH: 20 }));
  expect(file.cols).toBe(41);
});
