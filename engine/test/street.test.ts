// The street of a near square: built from the square's own files and the ground round it by the recipes a small area
// uses, roads cut at the square's edge, and drawn for only the nearest nine squares, one build at a time, each swapped
// in whole so the square is never empty.
import { describe, expect, test } from "bun:test";
import {
  type ChunkFeature,
  type ChunkIndex,
  packNodes,
  projector,
  type ReleaseManifest,
} from "@opentown/contracts";
import * as THREE from "three";
import { Ground } from "../src/ground";
import { heightfield } from "../src/heightfield";
import { recipes } from "../src/recipes";
import { fnv } from "../src/recipes/hash";
import { paintMaterial } from "../src/recipes/line";
import { CROWN_M, roadWays } from "../src/recipes/ribbon";
import { leafMask, nearModel } from "../src/recipes/tree-near";
import { distanceToCell, MAX_STREETS, NearStreets } from "../src/streaming/near";
import {
  buildStreet,
  clipFeature,
  clipLine,
  type StreetFiles,
  type StreetLook,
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

function world(roads: ChunkFeature[]) {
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
  body.set(`https://t.test/d/${url("b")}`, { features: [house] });
  body.set(`https://t.test/d/${url("r")}`, { features: roads });
  body.set(`https://t.test/d/${url("t")}`, { features: [tree] });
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

  test("a road that a neighbouring chunk owns is read, so this square's ground is cut for it too", async () => {
    const { files, index } = world([]);
    // The road is listed under the square to the west only; its houses and trees are not wanted here.
    index.set("-1_0", [
      {
        id: "-1_0",
        bounds: [0, 0, 0, 0],
        layers: { roads: ref("rw"), buildings: ref("bw") },
        ground: ref("g-1_0"),
      } as ChunkIndex,
    ]);
    const keys = streetFileUrls(files, [0, 0]).layers.map((l) => `${l.key}:${l.url.split("/").at(-1)}`);
    expect(keys.sort()).toEqual(["buildings:b.json", "roads:r.json", "roads:rw.json", "trees:t.json"]);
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
