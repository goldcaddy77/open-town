// The street of a near square: built from the square's own files and the ground round it by the recipes a small area
// uses, roads cut at the square's edge, and drawn for only the nearest nine squares, one build at a time, each swapped
// in whole so the square is never empty.
import { describe, expect, test } from "bun:test";
import {
  type ChunkFeature,
  type ChunkIndex,
  type HouseModel,
  packNodes,
  projector,
  type ReleaseManifest,
  readModelClaim,
} from "@opentown/contracts";
import * as THREE from "three";
import { glbOf } from "../../tests/support/glb";
import { Ground } from "../src/ground";
import { heightfield } from "../src/heightfield";
import { modelPoint } from "../src/house/model";
import { recipes } from "../src/recipes";
import { fnv } from "../src/recipes/hash";
import { paintMaterial } from "../src/recipes/line";
import { CROWN_M, roadWays, roadWaysSteps } from "../src/recipes/ribbon";
import { leafMask, nearModel } from "../src/recipes/tree-near";
import { distanceToCell, MAX_STREETS, NearStreets } from "../src/streaming/near";
import {
  buildStreet,
  clipFeature,
  clipLine,
  ROAD_PAIRS_STEP_MAX,
  STEP_LIMITS,
  STEP_UNITS_MAX,
  STREET_GROUND_STEP_LOW_M,
  STREET_GROUND_STEP_M,
  type StreetFiles,
  type StreetLook,
  type StreetStep,
  streetFileUrls,
} from "../src/streaming/street";
import type { StreetSite } from "../src/streaming/tiles";
import { surfaceMaterial } from "../src/surface";

const frame = projector({ lon: 12, lat: 48, h_m: 0 });
const at = (e: number, n: number) => frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const slope = (e: number, n: number) => 3 - 0.02 * e + 0.03 * n;

const feature = (
  id: string,
  geometry: ChunkFeature["geometry"],
  props: Record<string, unknown>,
): ChunkFeature =>
  ({ type: "Feature", geometry, properties: { _id: id, _p: {}, ...props } }) as unknown as ChunkFeature;

const rect = (e0: number, n0: number, w: number, h: number): ChunkFeature["geometry"] => ({
  type: "Polygon",
  coordinates: [[at(e0, n0), at(e0 + w, n0), at(e0 + w, n0 + h), at(e0, n0 + h), at(e0, n0)]],
});

const manifest = {
  chunk_size_m: 200,
  frame: { origin: { lon: 12, lat: 48, h_m: 0 } },
  settings: {},
  layers: [
    {
      key: "buildings",
      title: "B",
      entity_kind: "building",
      geometry: "polygon",
      render: { recipe: "building" },
      inspect: null,
    },
    {
      key: "roads",
      title: "R",
      entity_kind: "road",
      geometry: "line",
      render: { recipe: "ribbon", default_width_m: 7 },
      inspect: null,
    },
    {
      key: "trees",
      title: "T",
      entity_kind: "tree",
      geometry: "point",
      render: { recipe: "tree" },
      inspect: null,
    },
  ],
} as unknown as ReleaseManifest;

/** The square at cell 0_0 holds a house, a tree and a road that runs on out of it to the east. */
const house = feature("h1", rect(40, 40, 12, 10), {
  _kind: "building",
  "height.base_elevation_m": slope(40, 40),
  "height.eave_elevation_m": slope(40, 40) + 5,
  "height.top_elevation_m": slope(40, 40) + 8,
  "roof.form": "gable",
});
const tree = feature(
  "t1",
  { type: "Point", coordinates: at(120, 120) },
  { "tree.species": "Maple", "tree.height_m": 9, "tree.crown_spread_m": 6, "tree.standing": true },
);
const road = (id: string, a: [number, number], b: [number, number]) =>
  feature(id, { type: "LineString", coordinates: [at(...a), at(...b)] }, { "road.surface_width_m": 7 });

const url = (name: string) => `blobs/${name}.json`;
const ref = (name: string, count = 1) => ({ url: url(name), sha256: "0".repeat(64), bytes: 1, count });

function groundFile(i: number, j: number) {
  const cols = 21;
  const v = new Int16Array(cols * cols);
  for (let b = 0; b < cols; b++)
    for (let a = 0; a < cols; a++)
      v[b * cols + a] = Math.round(slope(i * 200 + a * 10, j * 200 + b * 10) / 0.01);
  return {
    v: 1,
    id: `${i}_${j}`,
    e0: i * 200,
    n0: j * 200,
    cell_m: 10,
    cols,
    rows: cols,
    unit_m: 0.01,
    data: packNodes(v, cols, cols),
  };
}

function world(roads: ChunkFeature[], trees: ChunkFeature[] = [tree], houses: ChunkFeature[] = [house]) {
  const index = new Map<string, ChunkIndex[]>();
  const body = new Map<string, unknown>();
  for (let i = -1; i <= 1; i++)
    for (let j = -1; j <= 1; j++) {
      const own = i === 0 && j === 0;
      const e: ChunkIndex = {
        id: `${i}_${j}`,
        bounds: [0, 0, 0, 0],
        layers: own ? { buildings: ref("b"), roads: ref("r"), trees: ref("t") } : {},
        ground: ref(`g${i}_${j}`),
      } as ChunkIndex;
      index.set(`${i}_${j}`, [e]);
      body.set(`https://t.test/d/${url(`g${i}_${j}`)}`, groundFile(i, j));
    }
  body.set(`https://t.test/d/${url("b")}`, { features: houses });
  body.set(`https://t.test/d/${url("r")}`, { features: roads });
  body.set(`https://t.test/d/${url("t")}`, { features: trees });
  const asked: string[] = [];
  const files: StreetFiles = {
    manifest,
    frame,
    base: "https://t.test/d/",
    index,
    json: async (u) => {
      asked.push(u);
      if (!body.has(u)) throw new Error(`missing ${u}`);
      return structuredClone(body.get(u));
    },
  };
  return { files, asked, index };
}

const look = (): StreetLook => ({
  materials: {},
  grass: new THREE.MeshBasicMaterial(),
  concrete: new THREE.MeshBasicMaterial(),
  lowPower: false,
  dark: false,
  yieldTurn: async () => {},
});

/** The recipes' own canvas for facade patterns is not here: a blank one stands in while a street is built. */
async function headless<T>(fn: () => Promise<T>): Promise<T> {
  const saved = globalThis.document;
  const blank = new Proxy(
    {},
    {
      get: (_t, k) =>
        typeof k === "string" && k.endsWith("Gradient")
          ? () => ({ addColorStop() {} })
          : k === "createImageData" || k === "getImageData"
            ? (...a: number[]) => ({
                data: new Uint8ClampedArray((a.length > 2 ? a[2]! * a[3]! : a[0]! * a[1]!) * 4),
              })
            : () => {},
      set: () => true,
    },
  );
  globalThis.document = { createElement: () => ({ getContext: () => blank }) } as unknown as Document;
  try {
    return await fn();
  } finally {
    globalThis.document = saved;
  }
}

const trianglesIn = (o: THREE.Object3D) => {
  let n = 0;
  o.traverse((m) => {
    const g = (m as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (g) n += (g.index ? g.index.count : g.getAttribute("position").count) / 3;
  });
  return n;
};

describe("a near square", () => {
  test("holds the same parts as the same square opened as a small area", async () => {
    const { files } = world([road("r1", [10, 100], [190, 100])]);
    const street = await headless(() => buildStreet(files, look(), [0, 0]));
    // The small area's way: one height function from the ground files, ways from the roads, the recipes on the layers.
    const grounds = (await Promise.all(streetFileUrls(files, [0, 0]).ground.map((u) => files.json(u)))).map(
      (g) => g,
    );
    const { ChunkGround, nodesOf } = await import("@opentown/contracts");
    const field = heightfield(
      grounds.map((g) => nodesOf(ChunkGround.parse(g))),
      200,
    );
    const ways = roadWays(
      [road("r1", [10, 100], [190, 100])],
      { recipe: "ribbon", default_width_m: 7 },
      frame,
      field,
      CROWN_M,
    );
    const g = new Ground({ base: field, ways: [...ways.values()] });
    const ctx = {
      frame,
      settings: {},
      materials: {},
      hash: fnv,
      lowPower: false,
      groundHeight: (e: number, n: number) => g.height(e, n),
      groundPaves: false,
      baseHeight: (e: number, n: number) => g.landHeight(e, n),
      scanHeight: (e: number, n: number) => g.baseHeight(e, n),
      standHeight: (e: number, n: number) => g.standHeight(e, n),
      ways,
      dark: false,
    };
    const direct = await headless(async () => ({
      building: recipes.building!.build([house], { recipe: "building" }, ctx as never),
      ribbon: recipes.ribbon!.build(
        [road("r1", [10, 100], [190, 100])],
        { recipe: "ribbon", default_width_m: 7 },
        ctx as never,
      ),
      tree: recipes.tree!.build([tree], { recipe: "tree" }, ctx as never),
    }));
    // What the building leaves for later is built too: the street is whole when it is handed over.
    const later: unknown[] = [];
    while (direct.building.deferred?.remaining()) later.push(...direct.building.deferred.step(1000, [0, 0]));
    // Every feature is drawn, by the layer's own recipe, and the walker's solids are the building's.
    expect([...street.byId.keys()].sort()).toEqual(["h1", "r1", "t1"]);
    expect(street.solids).toEqual(direct.building.solids ?? []);
    expect(street.walkways.map((w) => w.line)).toEqual(direct.ribbon.walkways?.map((w) => w.line) ?? []);
    expect(street.pickables.length).toBe(
      direct.building.pickables.length +
        later.length +
        direct.ribbon.pickables.length +
        direct.tree.pickables.length,
    );
    expect(trianglesIn(street.group)).toBeGreaterThan(
      trianglesIn(direct.building.object) +
        trianglesIn(direct.ribbon.object) +
        trianglesIn(direct.tree.object),
    );
    // And it has land of its own, which the house stands on: the walker's height is the ground's, not 0.
    expect(street.groundMeshes.length).toBeGreaterThan(0);
    expect(street.ground.standHeight(60, 160)).toBeCloseTo(slope(60, 160), 1);
    expect(Math.abs(slope(60, 160))).toBeGreaterThan(0.5);
    street.dispose();
  });

  test("a pond in a near square reflects the trees round it, as the same pond in a small area does", async () => {
    const { files, index } = world([]);
    const ring = Array.from({ length: 25 }, (_, k) => {
      const a = (2 * Math.PI * (k % 24)) / 24;
      return at(90 + 40 * Math.cos(a), 100 + 40 * Math.sin(a));
    });
    const pond = feature("p1", { type: "Polygon", coordinates: [ring] }, {});
    const felled = feature(
      "t2",
      { type: "Point", coordinates: at(90, 150) },
      { "tree.species": "Maple", "tree.standing": false },
    );
    index.get("0_0")![0]!.layers.ponds = ref("p");
    const json = files.json;
    const withPonds: StreetFiles = {
      ...files,
      manifest: {
        ...manifest,
        layers: [
          ...manifest.layers,
          {
            key: "ponds",
            title: "P",
            entity_kind: "pond",
            geometry: "polygon",
            render: { recipe: "surface", level: true, look: "water" },
            inspect: null,
          },
        ],
      } as unknown as ReleaseManifest,
      json: async (u) => (u.endsWith("/p.json") ? { features: [pond] } : json(u)),
    };
    // The tree of the world stands at (120, 120), inside the pond; add one 10 m off its east shore, and a felled one.
    const near = feature("t3", { type: "Point", coordinates: at(140, 100) }, { "tree.standing": true });
    const w = world([], [tree, near, felled]);
    const allFiles: StreetFiles = {
      ...withPonds,
      json: async (u) => (u.endsWith("/p.json") ? { features: [pond] } : w.files.json(u)),
    };
    const street = await headless(() => buildStreet(allFiles, look(), [0, 0]));
    const water = street.built.find((b) => b.settle)!;
    const camera = new THREE.PerspectiveCamera(60, 1, 0.5, 2000);
    camera.position.set(90, 3, -20);
    camera.lookAt(90, 0, -100);
    camera.updateMatrixWorld(true);
    await water.settle!(camera);
    const mesh = water.object.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    expect(mesh.material).toBeInstanceOf(THREE.ShaderMaterial);
    const mask = mesh.material.uniforms.shore!.value as THREE.DataTexture;
    let treeCells = 0;
    for (let k = 1; k < (mask.image.data as Uint8Array).length; k += 2)
      if ((mask.image.data as Uint8Array)[k]! > 0) treeCells++;
    expect(treeCells).toBeGreaterThan(0);
    street.dispose();
  });

  test("a road that a neighbouring chunk owns is read, so this square's ground is cut for it too", async () => {
    const { files, index } = world([]);
    // The road is listed under the square to the west only. Its houses are read for the land a finished one shapes across the
    // edge, and are drawn by their own square; its trees are not wanted here.
    index.set("-1_0", [
      {
        id: "-1_0",
        bounds: [0, 0, 0, 0],
        layers: { roads: ref("rw"), buildings: ref("bw"), trees: ref("tw") },
        ground: ref("g-1_0"),
      } as ChunkIndex,
    ]);
    const keys = streetFileUrls(files, [0, 0]).layers.map((l) => `${l.key}:${l.url.split("/").at(-1)}`);
    expect(keys.sort()).toEqual([
      "buildings:b.json",
      "buildings:bw.json",
      "roads:r.json",
      "roads:rw.json",
      "trees:t.json",
    ]);
  });

  test("a road just outside the square, in a neighbouring chunk, still cuts this square's ground but is drawn by its own square", async () => {
    for (const northM of [-0.002, -2]) {
      const { files, index } = world([]);
      const south = road("rs", [10, northM], [190, northM]);
      index.set("0_-1", [
        {
          id: "0_-1",
          bounds: [0, 0, 0, 0],
          layers: { roads: ref("rs") },
          ground: ref("g0_-1"),
        } as ChunkIndex,
      ]);
      const json = files.json;
      const street = await headless(() =>
        buildStreet(
          {
            ...files,
            json: (u) => (u.endsWith(url("rs")) ? Promise.resolve({ features: [south] }) : json(u)),
          },
          look(),
          [0, 0],
        ),
      );
      expect(street.ground.ways).toHaveLength(1);
      expect(street.byId.has("rs")).toBe(false);
      street.dispose();
    }
  });

  test("a road along the boundary between two squares is drawn by the one to the north, and both cut their ground for it", async () => {
    const { files, index } = world([road("rb", [10, 0], [190, 0])]);
    index.set("0_-1", [
      { id: "0_-1", bounds: [0, 0, 0, 0], layers: { roads: ref("r") }, ground: ref("g0_-1") } as ChunkIndex,
    ]);
    const [north, south] = [
      await headless(() => buildStreet(files, look(), [0, 0])),
      await headless(() => buildStreet(files, look(), [0, -1])),
    ];
    expect(north.byId.has("rb")).toBe(true);
    expect(south.byId.has("rb")).toBe(false);
    expect(north.ground.ways).toHaveLength(1);
    expect(south.ground.ways).toHaveLength(1);
    north.dispose();
    south.dispose();
  });

  test("cuts a road at its edge, so two squares never draw the same road twice", async () => {
    // The road runs from this square into the next one east.
    const { files } = world([road("r1", [100, 100], [300, 100])]);
    const street = await headless(() => buildStreet(files, look(), [0, 0]));
    const ribbon = street.pickables.find((p) => p.layer.key === "roads")!;
    const pos = ribbon.mesh.geometry.getAttribute("position");
    let [lo, hi] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (let v = 0; v < pos.count; v++) {
      lo = Math.min(lo, pos.getX(v));
      hi = Math.max(hi, pos.getX(v));
    }
    expect(lo).toBeGreaterThan(99);
    expect(hi).toBeLessThanOrEqual(200.001);
    street.dispose();
  });

  test("a road two chunk files carry is one road, and a square with no ground file is flat", async () => {
    const { files } = world([road("r1", [10, 100], [150, 100]), road("r1", [10, 100], [190, 100])]);
    const street = await headless(() => buildStreet(files, look(), [0, 0]));
    expect([...street.byId.keys()].filter((k) => k === "r1")).toHaveLength(1);
    street.dispose();
    const bare = world([]);
    bare.index.forEach((list, key) => {
      bare.index.set(
        key,
        list.map((c) => ({ ...c, ground: undefined })),
      );
    });
    const flat = await headless(() => buildStreet(bare.files, look(), [0, 0]));
    expect(flat.ground.standHeight(100, 100)).toBe(0);
    flat.dispose();
  });

  test("asks only for its own layer files and the ground of the nine squares round it, and fails when one is missing", async () => {
    const { files, asked } = world([]);
    await headless(() => buildStreet(files, look(), [0, 0])).then((s) => s.dispose());
    expect(asked.filter((u) => u.includes("/g")).length).toBe(9);
    expect(asked.filter((u) => /\/(b|r|t)\.json/.test(u)).length).toBe(3);
    const broken = world([]);
    broken.files.json = async () => {
      throw new Error("503");
    };
    await expect(headless(() => buildStreet(broken.files, look(), [0, 0]))).rejects.toThrow("503");
  });
});

describe("a finished house in a near square", () => {
  // A wall 4 m wide at the front and one behind it, with a drive that sinks 1.5 m below the street.
  const finishes = {
    wall: { color: "#ff0000", pattern: "clapboard", title: "Clapboard siding", method: "observed_photo" },
    back: { color: "#00ff00", pattern: "plain", title: "Back wall", method: "observed_photo" },
  };
  const meshBytes = glbOf([
    { finish: "wall", pos: [-2, 0, 0, 2, 0, 0, 2, 3, 0], nor: [0, 0, 1] },
    { finish: "back", pos: [2, 0, -9, -2, 0, -9, -2, 3, -9], nor: [0, 0, -1] },
  ]);
  const { glb: _glb, ...placed } = readModelClaim({
    v: 1,
    at: at(46, 45),
    front_bearing_deg: 90,
    finishes,
    seen_from_z: -1,
    drive: { x: [-2, 1], z: [-0.5, 5.5], drop_m: 1.5, apron_m: 2, finish: "wall" },
    trees: [],
    marks: [],
    glb: Buffer.from(meshBytes).toString("base64"),
  });
  const spec: HouseModel = { ...placed, mesh: { url: url("m"), sha256: "0".repeat(64), bytes: 1 } };
  const MODEL_URL = `https://t.test/d/${url("m")}`;
  const made = () =>
    feature("h1", house.geometry, { ...house.properties, "house.model": structuredClone(spec) });
  const modelFile = async () => new Uint8Array(meshBytes).buffer as ArrayBuffer;
  const drawnNames = (g: THREE.Group) => {
    const names: string[] = [];
    g.traverse((o) => names.push(o.name));
    return names;
  };
  // Where the sunken drive is deepest, at the house end of it.
  const [driveE, driveN] = modelPoint(spec, frame)(-0.5, 0);

  test("reads the model file its house names and draws the finished house, with its drive cut in the ground", async () => {
    const { files, asked } = world([], [], [made()]);
    const bare = world([], [], [house]);
    const read: string[] = [];
    files.model = async (u) => {
      read.push(u);
      return modelFile();
    };
    const street = await headless(() => buildStreet(files, look(), [0, 0]));
    const plain = await headless(() => buildStreet(bare.files, look(), [0, 0]));
    expect(read).toEqual([MODEL_URL]);
    expect(asked).not.toContain(MODEL_URL);
    expect(drawnNames(street.group)).toContain("house-models");
    expect(drawnNames(plain.group)).not.toContain("house-models");
    // The house keeps the claim a tap reads, and the ground is cut for the sunken drive where the estimated one is not.
    expect(street.byId.get("h1")!.feature.properties["house.model"]).toBeDefined();
    expect(plain.ground.height(driveE, driveN) - street.ground.height(driveE, driveN)).toBeGreaterThan(0.5);
  });

  test("a sunken drive that crosses a square's edge is cut on both sides of it, and the house is drawn by its own square only", async () => {
    // The front stands 1 m inside square 0_0, facing east: nearly all of the drive lies in square 1_0.
    const edge: HouseModel = { ...spec, at: at(199, 45) };
    const h = feature("h1", rect(190, 43, 9, 4), { ...house.properties, "house.model": edge });
    const both = async (cell: [number, number]) => {
      const { files, index } = world([], [], [h]);
      // The square east of 0_0, with the ground of every square round it; its own files name no house.
      for (let j = -1; j <= 1; j++) {
        const g = `https://t.test/d/${url(`g2_${j}`)}`;
        const json = files.json;
        files.json = async (u) => (u === g ? structuredClone(groundFile(2, j)) : json(u));
        index.set(`2_${j}`, [
          { id: `2_${j}`, bounds: [0, 0, 0, 0], layers: {}, ground: ref(`g2_${j}`) } as unknown as ChunkIndex,
        ]);
      }
      files.model = modelFile;
      return headless(() => buildStreet(files, look(), cell));
    };
    const [own, next] = [await both([0, 0]), await both([1, 0])];
    const point = modelPoint(edge, frame);
    for (const z of [1.01, 2, 3, 4, 5]) {
      const [e, n] = point(-0.5, z);
      expect(e).toBeGreaterThan(200);
      expect(Math.abs(next.ground.height(e, n) - own.ground.height(e, n))).toBeLessThan(0.02);
    }
    // And it is a real cut, not two lawns that agree.
    const [e, n] = point(-0.5, 1.01);
    expect(slope(e, n) - next.ground.height(e, n)).toBeGreaterThan(0.5);
    expect(drawnNames(own.group)).toContain("house-models");
    expect(drawnNames(next.group)).not.toContain("house-models");
    expect(next.byId.has("h1")).toBe(false);
  });

  test("a model that cannot be had leaves the estimated shape, drops the claim and still builds the square", async () => {
    const { files } = world([], [], [made()]);
    files.model = async () => {
      throw new Error("503");
    };
    const warn = console.warn;
    console.warn = () => {};
    const street = await headless(() => buildStreet(files, look(), [0, 0])).finally(() => {
      console.warn = warn;
    });
    expect(drawnNames(street.group)).not.toContain("house-models");
    expect(street.byId.get("h1")!.feature.properties["house.model"]).toBeUndefined();
  });

  test("a square built with no way to read a model draws every house as estimated and drops the claim", async () => {
    const { files } = world([], [], [made()]);
    const street = await headless(() => buildStreet(files, look(), [0, 0]));
    expect(drawnNames(street.group)).not.toContain("house-models");
    expect(street.byId.get("h1")!.feature.properties["house.model"]).toBeUndefined();
  });
});

describe("cutting a line at a square's edge", () => {
  const box = [0, 0, 100, 100] as const;
  test("a line inside is whole, a line outside is gone, and a line across is cut exactly on the edge", () => {
    expect(
      clipLine(
        [
          [10, 10],
          [90, 10],
        ],
        box,
      ),
    ).toEqual([
      [
        [10, 10],
        [90, 10],
      ],
    ]);
    expect(
      clipLine(
        [
          [110, 10],
          [190, 10],
        ],
        box,
      ),
    ).toEqual([]);
    expect(
      clipLine(
        [
          [50, 50],
          [150, 50],
        ],
        box,
      ),
    ).toEqual([
      [
        [50, 50],
        [100, 50],
      ],
    ]);
    expect(
      clipLine(
        [
          [-50, 20],
          [50, 20],
        ],
        box,
      ),
    ).toEqual([
      [
        [0, 20],
        [50, 20],
      ],
    ]);
  });
  test("a line that leaves and comes back is two pieces, and one along the edge is kept by one square only", () => {
    expect(
      clipLine(
        [
          [50, 50],
          [150, 50],
          [150, 80],
          [50, 80],
        ],
        box,
      ),
    ).toEqual([
      [
        [50, 50],
        [100, 50],
      ],
      [
        [100, 80],
        [50, 80],
      ],
    ]);
    // On the east or north edge the square beyond it draws the line; on the west or south edge this one does.
    expect(
      clipLine(
        [
          [100, 10],
          [100, 90],
        ],
        box,
      ),
    ).toEqual([]);
    expect(
      clipLine(
        [
          [10, 100],
          [90, 100],
        ],
        box,
      ),
    ).toEqual([]);
    for (const line of [
      [
        [0, 10],
        [0, 90],
      ],
      [
        [10, 0],
        [90, 0],
      ],
    ] as const)
      expect(clipLine(line, box)).toEqual([line.map((p) => [...p])]);
    expect(clipLine([[5, 5]], box)).toEqual([]);
  });
  test("a polygon and a point are not cut, and a road wholly outside is dropped", () => {
    expect(clipFeature(house, frame, [0, 0, 20, 20])).toBe(house);
    expect(clipFeature(road("r", [300, 10], [350, 10]), frame, [0, 0, 200, 200])).toBeNull();
  });
});

describe("a street that leaves", () => {
  test("frees what it made and never what every street shares: wall grain, leaves, tree shapes and paint", async () => {
    const { files } = world([road("r1", [10, 100], [190, 100])]);
    const json = files.json;
    const carried = new THREE.Texture();
    const pave = { mat: new THREE.MeshLambertMaterial({ map: carried }), w: 10, h: 10 };
    const paint = {
      key: "paint",
      title: "P",
      entity_kind: "road_paint",
      geometry: "line",
      render: { recipe: "line", color: "white" },
      inspect: null,
    };
    const stripe = feature("p1", { type: "LineString", coordinates: [at(20, 100), at(60, 100)] }, {});
    const street = await headless(() =>
      buildStreet(
        {
          ...files,
          manifest: {
            ...files.manifest,
            layers: [...files.manifest.layers, paint],
          } as unknown as ReleaseManifest,
          index: new Map(
            [...files.index].map(([k, list]) => [
              k,
              k === "0_0" ? list.map((c) => ({ ...c, layers: { ...c.layers, paint: ref("p") } })) : list,
            ]),
          ),
          json: (u) => (u.endsWith(url("p")) ? Promise.resolve({ features: [stripe] }) : json(u)),
        },
        { ...look(), materials: { pave } } as unknown as StreetLook,
        [0, 0],
      ),
    );
    const meshes: THREE.Mesh[] = [];
    street.group.traverse((o) => void ((o as THREE.Mesh).isMesh && meshes.push(o as THREE.Mesh)));
    const materials = meshes.flatMap((m) => (Array.isArray(m.material) ? m.material : [m.material]));
    const freed: string[] = [];
    const watch = (name: string, o: unknown) =>
      (o as THREE.Texture).addEventListener("dispose", () => void freed.push(name));
    const shared: [string, unknown][] = [
      ...(["round", "conifer"] as const).flatMap((h) =>
        [0, 1].flatMap((v): [string, unknown][] => [
          [`${h} ${v} branches`, nearModel(h, v).branches],
          [`${h} ${v} leaves`, nearModel(h, v).leaves],
        ]),
      ),
      ["leaf picture", leafMask()],
      ["the carried paving", pave.mat],
      ["the carried paving's picture", carried],
      ["shingle grain", (surfaceMaterial(false, "asphalt_shingle") as THREE.MeshStandardMaterial).map],
      ["stucco grain", (surfaceMaterial(false, "stucco") as THREE.MeshStandardMaterial).map],
      ["white paint", paintMaterial("white")],
    ];
    for (const [name, o] of shared) watch(name, o);
    // The street really draws with the shared leaves and paint, or the check below would prove nothing.
    expect(materials).toContain(paintMaterial("white"));
    expect(materials.some((m) => (m as THREE.MeshLambertMaterial).map === leafMask())).toBe(true);
    const roads = materials.filter((m) => (m as THREE.MeshLambertMaterial).map?.userData.owned);
    expect(roads.length).toBeGreaterThan(0);
    const own = meshes.filter((m) => !m.geometry.userData.shared);
    for (const m of own) watch("own shape", m.geometry);
    for (const m of new Set(roads)) watch("own road picture", (m as THREE.MeshLambertMaterial).map);
    street.dispose();
    expect(freed.filter((n) => !n.startsWith("own"))).toEqual([]);
    expect(freed.filter((n) => n === "own shape").length).toBeGreaterThan(0);
    expect(freed.filter((n) => n === "own road picture")).toHaveLength(new Set(roads).size);
  });
});

describe("a square is built in small steps and appears whole", () => {
  const busy = () =>
    world(
      Array.from({ length: 20 }, (_, k) => road(`r${k}`, [10, 10 + k * 8], [190, 10 + k * 8])),
      Array.from({ length: 20 }, (_, k) =>
        feature(
          `t${k}`,
          { type: "Point", coordinates: at(20 + k * 8, 150) },
          { "tree.species": "Maple", "tree.height_m": 9, "tree.crown_spread_m": 6, "tree.standing": true },
        ),
      ),
    );

  /** Every step the build reports, for a square with `roads` roads, `homes` houses and `trees` trees. */
  const stepsOf = async (roads: number, homes = 1, trees = 1) => {
    const { files } = world(
      // Every tenth road shares a street's name, so the pieces of a street are joined, and the rest cross by their own.
      Array.from({ length: roads }, (_, k) =>
        feature(
          `r${k}`,
          { type: "LineString", coordinates: [at(10, 5 + (k % 190)), at(190, 5 + (k % 190) + (k % 7))] },
          { "road.surface_width_m": 7, "road.name": `S${k % 10}` },
        ),
      ),
      Array.from({ length: trees }, (_, k) =>
        feature(
          `t${k}`,
          { type: "Point", coordinates: at(5 + (k % 38) * 5, 100 + Math.floor(k / 38) * 5) },
          { "tree.species": "Maple", "tree.height_m": 9, "tree.crown_spread_m": 6, "tree.standing": true },
        ),
      ),
      Array.from({ length: homes }, (_, k) => {
        const [e, n] = [5 + (k % 12) * 15, 20 + Math.floor(k / 12) * 12];
        return feature(`h${k}`, rect(e, n, 12, 9), {
          _kind: "building",
          "height.base_elevation_m": slope(e, n),
          "height.eave_elevation_m": slope(e, n) + 5,
          "height.top_elevation_m": slope(e, n) + 8,
          "roof.form": "gable",
        });
      }),
    );
    const steps: StreetStep[] = [];
    const street = await headless(() =>
      buildStreet(files, { ...look(), onStep: (s) => steps.push(s) }, [0, 0]),
    );
    return { steps, street };
  };

  test("every step of the build is named, bounded by its limit, and reported: no step is left out of the table", async () => {
    // Twice the work must not mean a bigger step: the roads, the houses and the trees all grow, 20 to 40 roads.
    const seen: StreetStep[][] = [];
    for (const [roads, homes, trees] of [
      [20, 10, 20],
      [40, 60, 300],
    ] as const) {
      const { steps, street } = await stepsOf(roads, homes, trees);
      seen.push(steps);
      const names = [...new Set(steps.map((s) => s.name))];
      // A step with no limit is a piece of work no one bounded.
      expect(names.filter((n) => !(n in STEP_LIMITS))).toEqual([]);
      // No step handles more than its limit: the layer recipes' steps included, each in the unit its name says.
      expect(steps.filter((s) => s.units > STEP_LIMITS[s.name]!)).toEqual([]);
      // The road work and the ground's mesh are in the steps, and are many: none is one run over the whole square.
      for (const name of ["cut roads", "road ways", "road joins", "ground ways", "ground mesh"])
        expect(steps.filter((s) => s.name === name).length).toBeGreaterThan(1);
      // Every road is handled by the steps: what they report adds up to the work there is.
      const sum = (name: string) => steps.filter((s) => s.name === name).reduce((n, s) => n + s.units, 0);
      expect(sum("road ways")).toBe(roads * 2);
      expect(sum("ground ways")).toBe(roads);
      expect(sum("ground mesh")).toBe(50 * 50);
      // Each layer's recipe pauses after each feature, and inside the loops over what they made.
      expect(sum("layer build")).toBeGreaterThanOrEqual(roads + homes + trees);
      for (const name of ["layer triangles", "layer instances", "layer merge"])
        expect(steps.filter((s) => s.name === name).length).toBeGreaterThan(1);
      expect(street.group.children.length).toBeGreaterThan(0);
    }
    // More houses and trees are more steps, not bigger ones.
    const count = (i: number, name: string) => seen[i]!.filter((s) => s.name === name).length;
    for (const name of ["layer triangles", "layer instances", "layer merge"])
      expect(count(1, name)).toBeGreaterThan(count(0, name));
  }, 30_000); // the roads of the square are built twice (the square's and the nine's): more than the 5 s default on a busy box

  // Calls `roadWaysSteps` itself (no square built), so 200 roads cost milliseconds.
  describe("no step compares more than a fixed number of road pairs, whatever the layout", () => {
    const land = (e: number, n: number) => 3 + Math.sin(e / 40) + Math.cos(n / 50);
    const spec = { recipe: "ribbon", default_width_m: 7 } as never;
    const named = (f: ChunkFeature): ChunkFeature => ({
      ...f,
      properties: { ...f.properties, "road.name": "Test Street" },
    });
    const layouts: [string, ChunkFeature[]][] = [
      [
        "200 roads crossing in the middle",
        Array.from({ length: 200 }, (_, k) => road(`d${k}`, [5, 5 + 0.5 * k], [195, 195 - 0.5 * k])),
      ],
      [
        "199 short parallel roads and one that crosses them all",
        [
          ...Array.from({ length: 199 }, (_, k) => road(`p${k}`, [10, 1 + 0.99 * k], [60, 1 + 0.99 * k])),
          road("Z", [30, 1], [32, 199]),
        ],
      ],
      // One street in many pieces: "join streets" compares the ends of one name, so it is cut inside the street.
      [
        "200 one-metre pieces of one street",
        Array.from({ length: 200 }, (_, k) => named(road(`s${k}`, [10 + k, 20], [11 + k, 20]))),
      ],
      [
        "200 parallel roads of one street",
        Array.from({ length: 200 }, (_, k) => named(road(`q${k}`, [10, 1 + 0.9 * k], [60, 1 + 0.9 * k]))),
      ],
      [
        "40 five-metre pieces of one street",
        Array.from({ length: 40 }, (_, k) => named(road(`t${k}`, [10 + 5 * k, 20], [15 + 5 * k, 20]))),
      ],
    ];
    test.each(layouts)("%s", (_name, roads) => {
      const steps: { name: string; units: number; pairs?: number }[] = [];
      const gen = roadWaysSteps(roads, spec, frame, land, 0.06, 8, false);
      for (let r = gen.next(); !r.done; r = gen.next()) steps.push(r.value);
      const compares = steps.filter((s) => s.pairs !== undefined);
      const kinds = roads.some((f) => f.properties["road.name"])
        ? ["join streets"]
        : ["road joins", "road crossings"];
      for (const name of kinds) expect(compares.some((s) => s.name === name)).toBe(true);
      expect(compares.filter((s) => s.pairs! > ROAD_PAIRS_STEP_MAX)).toEqual([]);
      expect(steps.filter((s) => s.units > STEP_UNITS_MAX)).toEqual([]);
    });
  });

  test("a big road among the roads does not change which road a side street follows", () => {
    // Road B's box is over 400 buckets wide: the roads are looked up in the order they were made, so side street C
    // follows A (first) as it did before the buckets. 3.2869 m is its start height from the every-road loop.
    const roads = [
      road("A", [250, 150], [250, 350]),
      road("B", [50, 50], [450, 450]),
      road("C", [250, 250], [300, 230]),
    ];
    const ways = roadWays(
      roads,
      { recipe: "ribbon", default_width_m: 7 } as never,
      frame,
      (e, n) => 3 + Math.sin(e / 40) + Math.cos(n / 50),
      0.06,
      false,
    );
    expect(ways.get("C#0")!.surface(0, 0)).toBeCloseTo(3.2869, 3);
  });

  test("a square with no ground files reports its road steps by their own names and limits", async () => {
    const { files, index } = world(
      Array.from({ length: 20 }, (_, k) => road(`r${k}`, [10, 10 + k * 8], [190, 10 + k * 8])),
    );
    for (const list of index.values()) for (const e of list) delete (e as { ground?: unknown }).ground;
    const steps: StreetStep[] = [];
    await headless(() => buildStreet(files, { ...look(), onStep: (s) => steps.push(s) }, [0, 0]));
    const names = new Set(steps.map((s) => s.name));
    expect(names.has("road ways")).toBe(true);
    expect(steps.filter((s) => s.name === "layer build" && s.units > STEP_LIMITS["layer build"]!)).toEqual(
      [],
    );
    expect(steps.filter((s) => s.units > STEP_LIMITS[s.name]!)).toEqual([]);
  }, 30_000); // builds a whole square: more than the 5 s default on a busy box

  test("the files of the nine squares are read one step each, and twenty roads are cut in three steps", async () => {
    const { steps } = await stepsOf(20);
    expect(steps.filter((s) => s.name === "cut roads").map((s) => s.units)).toEqual([8, 8, 4]);
    expect(steps.filter((s) => s.name === "read ground")).toHaveLength(9);
    // Each layer's recipe pauses after every feature, then inside its loops: a layer no longer ends in one merge step.
    expect(steps.filter((s) => s.name === "layer build").length).toBeGreaterThanOrEqual(22);
    expect(steps.filter((s) => s.name === "layer merge").length).toBeGreaterThanOrEqual(3);
    expect(STEP_UNITS_MAX).toBe(8);
  });

  test.each([
    ["the 4 m lattice", false, STREET_GROUND_STEP_M],
    ["the low-power lattice, whose last piece is short", true, STREET_GROUND_STEP_LOW_M],
  ])("the ground built in pieces has the same nodes at the same heights as the whole square meshed at once: %s", async (_name, lowPower, cellM) => {
    const { files } = world([road("r1", [10, 100], [190, 100]), road("r2", [100, 10], [100, 190])]);
    const street = await headless(() => buildStreet(files, { ...look(), lowPower }, [0, 0]));
    const nodes = (pos: ArrayLike<number>) => {
      const out = new Set<string>();
      for (let k = 0; k < pos.length; k += 3)
        out.add(`${pos[k]!.toFixed(4)},${pos[k + 1]!.toFixed(4)},${pos[k + 2]!.toFixed(4)}`);
      return out;
    };
    const whole = street.ground.mesh([0, 0], [200, 200], 200 / Math.ceil(200 / cellM - 1e-9));
    const drawn = street.groundMeshes[0]!.geometry.getAttribute("position").array;
    // Healing the pieces' shared sides adds no more than 1% of triangles (and drops the flat ones the whole mesh holds).
    expect(drawn.length).toBeLessThanOrEqual(whole.ground.length * 1.01);
    expect(nodes(drawn)).toEqual(nodes(whole.ground));
  });

  test("the square is not in its tile until the whole street is built, and the page gets turns while it is built", async () => {
    const { files } = busy();
    const list = [
      (() => {
        const box = new THREE.Mesh(new THREE.BufferGeometry());
        box.geometry.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(9), 3));
        const root = new THREE.Group();
        root.add(box);
        return { chunkId: 1, cell: [0, 0] as [number, number], root, box, street: null } as StreetSite;
      })(),
    ];
    const site = list[0]!;
    let turns = 0;
    const partial: number[] = [];
    // The yield hook runs in the middle of the build: the tile must still hold only its simple form then.
    const watching: StreetLook = {
      ...look(),
      yieldTurn: async () => {
        turns++;
        partial.push(site.root.children.length + (site.street ? 100 : 0) + site.box.geometry.drawRange.count);
        await new Promise((r) => setTimeout(r, 0));
      },
    };
    // A clock that moves ten milliseconds each time it is read: every step has used its slice, so each gives the page its turn.
    const realNow = performance.now.bind(performance);
    let t = 0;
    performance.now = () => (t += 10);
    try {
      const near = new NearStreets({
        sites: () => list,
        build: (cell) => headless(() => buildStreet(files, watching, cell)),
        size: 200,
        originH: 0,
      });
      near.update(100, 100);
      expect(site.street).toBeNull();
      for (let i = 0; i < 400 && !site.street; i++) await new Promise((r) => setTimeout(r, 0));
    } finally {
      performance.now = realNow;
    }
    expect(turns).toBeGreaterThan(20);
    // At every turn the tile was one child (its simple form, whole) and the form was still drawn.
    expect(new Set(partial)).toEqual(new Set([1 + Number.POSITIVE_INFINITY]));
    expect(site.street).not.toBeNull();
    expect(site.root.children).toEqual([site.box, site.street!.group]);
  });
});

describe("the squares drawn as a full street", () => {
  const sites = (n: number): StreetSite[] =>
    Array.from({ length: n }, (_, k) => {
      const cell: [number, number] = [k % 5, Math.floor(k / 5)];
      const box = new THREE.Mesh(new THREE.BufferGeometry());
      box.geometry.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(9), 3));
      const root = new THREE.Group();
      root.add(box);
      return { chunkId: k, cell, root, box, street: null };
    });
  const fake = (cell: readonly [number, number]) => {
    const group = new THREE.Group();
    group.name = `s${cell.join("_")}`;
    let disposed = false;
    return {
      cell: [cell[0], cell[1]] as [number, number],
      group,
      ground: new Ground({}),
      solids: [],
      walkways: [],
      pickables: [],
      groundMeshes: [],
      built: [],
      byId: new Map(),
      dispose() {
        disposed = true;
        group.removeFromParent();
      },
      get disposed() {
        return disposed;
      },
    };
  };
  const turn = () => new Promise((r) => setTimeout(r, 0));

  test("are at most nine, the nearest, and each is built alone and swapped in with its square's simple form leaving in the same step", async () => {
    const list = sites(25);
    const order: string[] = [];
    const near = new NearStreets({
      sites: () => list,
      build: async (cell) => {
        order.push(cell.join("_"));
        await turn();
        return fake(cell);
      },
      size: 200,
      originH: 30,
      reach: 5000,
    });
    // Standing in the middle of cell 2_2.
    const [e, n] = [2 * 200 + 100, 2 * 200 + 100];
    expect(near.wanted(e, n)).toHaveLength(MAX_STREETS);
    expect(near.wanted(e, n)[0]!.cell).toEqual([2, 2]);
    near.update(e, n);
    // One at a time: a second build never starts while one is under way, and the square still shows its simple form.
    near.update(e, n);
    expect(order).toEqual(["2_2"]);
    const first = list.find((s) => s.cell[0] === 2 && s.cell[1] === 2)!;
    expect(first.box.geometry.drawRange.count).toBe(Number.POSITIVE_INFINITY);
    expect(first.street).toBeNull();
    await turn();
    await turn();
    // Swapped in one step: the street is in the tile's group, lifted by the datum, and the simple form is no longer drawn.
    expect(first.street).not.toBeNull();
    expect(first.root.children).toContain(first.street!.group);
    expect(first.street!.group.position.z).toBe(30);
    expect(first.box.geometry.drawRange.count).toBe(0);
    // Run it to the end: never more than nine, and the nearest were built first.
    for (let i = 0; i < 30; i++) {
      near.update(e, n);
      await turn();
    }
    expect(near.streets()).toHaveLength(MAX_STREETS);
    expect(order[0]).toBe("2_2");
    expect(new Set(order).size).toBe(order.length);
    expect(order).toHaveLength(MAX_STREETS);
    expect(near.ready(e, n)).toBe(true);
  });

  test("the square underfoot is built first, then those in view nearest first, then those behind, however long each build takes", async () => {
    const [e, n] = [2 * 200 + 100, 2 * 200 + 100];
    const run = async (delayOf: (cell: string) => number, heading: [number, number] | undefined) => {
      const list = sites(25);
      const order: string[] = [];
      const near = new NearStreets({
        sites: () => list,
        build: async (cell) => {
          order.push(cell.join("_"));
          for (let k = 0; k < delayOf(cell.join("_")); k++) await turn();
          return fake(cell);
        },
        size: 200,
        originH: 0,
        reach: 5000,
      });
      for (let i = 0; i < 80; i++) {
        near.update(e, n, heading);
        await turn();
      }
      return order;
    };
    // Facing east: the three squares to the east are in view, the others are beside or behind.
    const facingEast = ["2_2", "3_2", "3_1", "3_3"];
    const slowFirst = await run((c) => (c === "2_2" ? 4 : 0), [1, 0]);
    const slowLast = await run((c) => (c === "3_2" ? 3 : c.startsWith("3") ? 1 : 0), [1, 0]);
    for (const order of [slowFirst, slowLast]) {
      expect(order.slice(0, 4)).toEqual(facingEast);
      // Nothing beside or behind is built before the four.
      expect(new Set(order.slice(4))).toEqual(new Set(["1_1", "1_2", "1_3", "2_1", "2_3"]));
    }
    // Facing west the same squares swap sides; with no heading the order is simply nearest first.
    const west = await run(() => 0, [-1, 0]);
    expect(west.slice(0, 4)).toEqual(["2_2", "1_2", "1_1", "1_3"]);
    expect((await run(() => 0, undefined))[0]).toBe("2_2");
  });

  test("tiles that arrive behind the walker first do not hold back the square underfoot and those in view that arrive after", async () => {
    const [e, n] = [2 * 200 + 100, 2 * 200 + 100];
    const all = sites(25);
    const byCell = (c: string) => all.find((s) => s.cell.join("_") === c)!;
    const list: StreetSite[] = [];
    const order: string[] = [];
    const near = new NearStreets({
      sites: () => list,
      build: async (cell) => {
        order.push(cell.join("_"));
        // Each build takes three turns: tiles arrive while one is under way.
        for (let k = 0; k < 3; k++) await turn();
        return fake(cell);
      },
      size: 200,
      originH: 0,
      reach: 5000,
    });
    // Two squares behind (west of a walker facing east) arrive first, then the rest, one tile a turn.
    const arrival = ["1_2", "1_1", "2_2", "3_2", "3_1", "3_3", "2_1", "2_3"];
    for (const c of arrival) {
      list.push(byCell(c));
      near.update(e, n, [1, 0]);
      await turn();
    }
    for (let i = 0; i < 60; i++) {
      near.update(e, n, [1, 0]);
      await turn();
    }
    // The one behind that was alone when it arrived is under way at once (nothing else could be built), and after it
    // the square underfoot and the three in view go before the second one behind.
    expect(order.slice(0, 5)).toEqual(["1_2", "2_2", "3_2", "3_1", "3_3"]);
    expect(new Set(order.slice(5))).toEqual(new Set(["1_1", "2_1", "2_3"]));
  });

  test("a part with its own scale stands where it belongs in a tile that is already shown", async () => {
    const list = sites(1);
    const here = list[0]!;
    // As the tile library leaves it: placed once when shown, and never worked out again for what is added later.
    here.root.updateMatrixWorld(true);
    const near = new NearStreets({
      sites: () => list,
      build: async (cell) => {
        const street = fake(cell);
        const feet = new THREE.Group();
        feet.scale.setScalar(0.3048);
        feet.add(new THREE.Mesh(new THREE.BufferGeometry()));
        street.group.add(feet);
        return street;
      },
      size: 200,
      originH: 30,
    });
    near.update(100, 100);
    await turn();
    // Ten feet east, twenty up and thirty south, in the tile's own frame: east, north, up.
    const mesh = here.street!.group.children.at(-1)!.children[0]!;
    const at = new THREE.Vector3(10, 20, 30).applyMatrix4(mesh.matrixWorld);
    expect(at.x).toBeCloseTo(3.048, 4);
    expect(at.y).toBeCloseTo(-9.144, 4);
    expect(at.z).toBeCloseTo(30 + 6.096, 4);
  });

  test("leave when the walker moves on: the street is freed and the simple form is drawn again, with no moment of nothing", async () => {
    const list = sites(25);
    const near = new NearStreets({ sites: () => list, build: async (c) => fake(c), size: 200, originH: 0 });
    near.update(100, 100);
    await turn();
    const here = list.find((s) => s.cell[0] === 0 && s.cell[1] === 0)!;
    expect(here.street).not.toBeNull();
    // The walker is two squares away: this one is out of reach.
    near.update(900, 900);
    expect(here.street).toBeNull();
    expect(here.box.geometry.drawRange.count).toBe(Number.POSITIVE_INFINITY);
    expect(near.freed).toBe(1);
    expect(near.streets().every((s) => s.cell[0] >= 3 || s.cell[1] >= 3)).toBe(true);
  });

  test("a build that fails keeps the simple form and is not tried again; a tile the library drops while one is built is not given it", async () => {
    const list = sites(2);
    let tries = 0;
    const errors: unknown[] = [];
    const near = new NearStreets({
      sites: () => list,
      build: async () => {
        tries++;
        throw new Error("no files");
      },
      size: 200,
      originH: 0,
      onError: (e) => errors.push(e),
    });
    for (let i = 0; i < 5; i++) {
      near.update(190, 10);
      await turn();
    }
    // The failed square is tried once; the next one is.
    expect(tries).toBe(2);
    expect(errors).toHaveLength(2);
    expect(
      list.every((s) => s.street === null && s.box.geometry.drawRange.count === Number.POSITIVE_INFINITY),
    ).toBe(true);

    const dropped = sites(1);
    let built: ReturnType<typeof fake> | null = null;
    const late = new NearStreets({
      sites: () => dropped,
      build: async (c) => {
        await turn();
        return (built = fake(c));
      },
      size: 200,
      originH: 0,
    });
    late.update(10, 10);
    dropped.length = 0;
    await turn();
    await turn();
    expect(built!.disposed).toBe(true);
    expect(late.built).toBe(0);
  });

  test("the distance to a square is 0 inside it and the straight way to its nearest edge outside", () => {
    expect(distanceToCell(100, 100, [0, 0], 200)).toBe(0);
    expect(distanceToCell(300, 100, [0, 0], 200)).toBe(100);
    expect(distanceToCell(300, 300, [0, 0], 200)).toBeCloseTo(Math.hypot(100, 100));
    expect(distanceToCell(-50, 100, [0, 0], 200)).toBe(50);
  });
});

const EXPECTED_SQUARE = { meshes: 31, triangles: 25594, instances: 50, shape: "10750412.80" };

describe("a square built as before", () => {
  /** A named road, so streets of one name are joined and the others cross at their own heights. */
  const named = (
    id: string,
    name: string,
    a: [number, number],
    b: [number, number],
    mid?: [number, number],
  ) =>
    feature(
      id,
      { type: "LineString", coordinates: [at(...a), ...(mid ? [at(...mid)] : []), at(...b)] },
      {
        "road.surface_width_m": 7,
        "road.name": name,
        "road.sidewalk_left_m": 1.5,
        "road.sidewalk_right_m": 1.5,
      },
    );
  const crossed = () => [
    // Five streets east-west and five north-south cross each other; one street is two pieces that meet.
    ...Array.from({ length: 5 }, (_, k) => named(`ew${k}`, `E${k}`, [10, 30 + k * 35], [190, 36 + k * 35])),
    ...Array.from({ length: 4 }, (_, k) => named(`ns${k}`, `N${k}`, [30 + k * 45, 10], [34 + k * 45, 190])),
    named("half1", "Split", [10, 15], [95, 15], [60, 20]),
    named("half2", "Split", [95.2, 15], [190, 22]),
    named("side", "Side", [150, 40], [150, 66]),
  ];
  const houses = Array.from({ length: 12 }, (_, k) =>
    feature(`h${k}`, rect(15 + (k % 4) * 45, 50 + Math.floor(k / 4) * 40, 12, 10), {
      _kind: "building",
      "height.base_elevation_m": slope(15 + (k % 4) * 45, 50 + Math.floor(k / 4) * 40),
      "height.eave_elevation_m": slope(15 + (k % 4) * 45, 50 + Math.floor(k / 4) * 40) + 5,
      "height.top_elevation_m": slope(15 + (k % 4) * 45, 50 + Math.floor(k / 4) * 40) + 8,
      "roof.form": k % 2 ? "gable" : "flat",
    }),
  );
  const trees = Array.from({ length: 25 }, (_, k) =>
    feature(
      `tr${k}`,
      { type: "Point", coordinates: at(20 + (k % 5) * 36, 100 + Math.floor(k / 5) * 17) },
      {
        "tree.species": "Maple",
        "tree.height_m": 9,
        "tree.crown_spread_m": 6,
        "tree.standing": true,
      },
    ),
  );

  /** The meshes, the triangles and the draw calls a square shows, counted from what it holds. */
  const counted = (street: Awaited<ReturnType<typeof buildStreet>>) => {
    let meshes = 0;
    let instances = 0;
    // Every position and normal of every mesh, added up: the same shapes, lit the same, give the same sum.
    let shape = 0;
    street.group.traverse((o) => {
      const m = o as THREE.InstancedMesh;
      if (m.isMesh) meshes++;
      if (m.isInstancedMesh) instances += m.count;
      for (const name of ["position", "normal"])
        for (const v of (m.geometry as THREE.BufferGeometry | undefined)?.getAttribute(name)?.array ?? [])
          shape += Math.abs(v);
    });
    return { meshes, triangles: trianglesIn(street.group), instances, shape: shape.toFixed(2) };
  };

  test("a square of crossing streets, houses and trees draws the meshes, triangles and instances it drew before the steps were cut", async () => {
    const { files } = world(crossed(), trees, houses);
    const street = await headless(() => buildStreet(files, look(), [0, 0]));
    expect(counted(street)).toEqual(EXPECTED_SQUARE);
  });
});
