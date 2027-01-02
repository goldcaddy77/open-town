// The street of one 200 m square: the real thing, built by the same code a small area is built with. The square's
// own layer files and the ground of the eight round it are read from the area's index; the ground is the area's
// height function, the roads are `roadWays` cut at the square's edge, and each layer is drawn by its recipe. The tile
// library still picks, queues and drops the square; this is what the square holds while it is near.
import {
  type Chunk,
  type ChunkFeature,
  ChunkGround,
  type ChunkIndex,
  type GroundNodes,
  HouseModel,
  nodesOf,
  type Projector,
  type ReleaseManifest,
} from "@opentown/contracts";
import * as THREE from "three";
import { planDriveway } from "../driveway";
import { Ground, type Paving, type Pt } from "../ground";
import { heightfield } from "../heightfield";
import {
  forgetUndrawn,
  type LoadedModel,
  modelDoubles,
  modelDrive,
  modelLot,
  readModel,
} from "../house/model";
import { oneFeaturePerIdSteps } from "../loader";
import {
  type Built,
  type RecipeContext,
  recipes,
  type Solid,
  standingTreePoints,
  type Walkway,
} from "../recipes";
import { fnv } from "../recipes/hash";
import { CROWN_M, ROAD_PAIRS_STEP, roadWaysSteps, straightenFeature } from "../recipes/ribbon";
import { LAYER_INSTANCES_STEP_MAX, LAYER_MERGE_STEP_MAX, LAYER_TRIANGLES_STEP_MAX } from "../recipes/slices";
import { PAVING_RANK, PAVING_RANK_OTHER, pavingsOf, watersOf } from "../recipes/surface";
import { linesOf, ringsOf } from "../recipes/types";
import { healSeams } from "../seams";
import { WAY_SINK_M, type Way } from "../way";
import type { ChunkWorker } from "../worker/chunk-client";
import type { WaterBodies } from "./waters";

/** Where the street's files come from: the pinned release's index and a fetch that refuses anything outside it. */
export interface StreetFiles {
  manifest: ReleaseManifest;
  frame: Projector;
  /** The data root, with its closing slash. */
  base: string;
  /** The area's chunk index by grid cell `i_j`. */
  index: ReadonlyMap<string, readonly ChunkIndex[]>;
  /** A JSON file by resolved url. */
  json(url: string): Promise<unknown>;
  /**
   * A finished house model's GLB, by resolved url. Throws when it cannot be had in time: that house then keeps its
   * estimated shape. A square built with no way to read one draws every house as estimated.
   */
  model?(url: string): Promise<ArrayBuffer>;
}

export interface StreetLook {
  /** Shared materials from the carried finishes module, keyed by name. */
  materials: RecipeContext["materials"];
  /** The ground's materials: the lawn, and what cut floors and walls are made of. */
  grass: THREE.Material;
  concrete: THREE.Material;
  lowPower: boolean;
  dark: boolean;
  daylight?: RecipeContext["daylight"];
  /** Gives the page a turn: awaited between one layer and the next, so walking never stalls. */
  yieldTurn(): Promise<void>;
  /** The worker that builds far detail off the main thread, when the page has one running. */
  chunkWorker?(): ChunkWorker | null;
  /** The page's bodies of water: a lake in several squares is drawn once, by its id. Without it each street draws its own. */
  waters?: WaterBodies;
  /** Told of every step of the build that ran on the main thread, with the work it did: what a test or a report reads. */
  onStep?(step: StreetStep): void;
}

/** One piece of a street's build that ran on the main thread without giving the page a turn inside it. */
export interface StreetStep {
  name: string;
  /** What it handled: features, ground nodes, ground cells, triangles or instances, as `name` says. */
  units: number;
  /** For a step that compares each road with its neighbours: how many other roads it compared. */
  pairs?: number;
}

/** The most features, roads, nodes or cells one step of the cuttable work handles. */
export const STEP_UNITS_MAX = 8;
/** The cells along a side of one piece of the ground's mesh: 10 by 10 cells are at most 100 of them in a step. */
export const GROUND_PIECE_CELLS = 10;
/**
 * The most each kind of step handles, in the unit its name says. Every step a street's build reports is in this table;
 * a step of a name not in it is a piece of work no one bounded.
 */
export const STEP_LIMITS: Readonly<Record<string, number>> = {
  "read ground": 1,
  "merge layer": STEP_UNITS_MAX,
  "cut roads": STEP_UNITS_MAX,
  "road lines": STEP_UNITS_MAX,
  "join streets": 1,
  "road ways": STEP_UNITS_MAX,
  "road joins": STEP_UNITS_MAX,
  "road crossings": STEP_UNITS_MAX,
  "road corners": STEP_UNITS_MAX,
  waters: STEP_UNITS_MAX,
  "paving outlines": STEP_UNITS_MAX,
  "ground ways": STEP_UNITS_MAX,
  "ground waters": STEP_UNITS_MAX,
  "ground mesh": GROUND_PIECE_CELLS * GROUND_PIECE_CELLS,
  // The triangles of one ground material: the lattice's two triangles a cell over the square, and what cuts add.
  "ground geometry": 2 * 50 * 50 * 4,
  // Joining one material's seams with the triangles it meets: its own and the other side's, over the square.
  "ground seams": 2 * 50 * 50 * 8,
  // A layer's recipe pauses after each feature, then inside each loop over what they made: its triangles or its
  // instances. The meshes (one merged mesh for each material, one instanced mesh for each kind of tree) are made a
  // slice of triangles at a time; an instanced mesh is allocated in one go, and its instances are that step's size.
  "layer build": 1,
  "layer triangles": LAYER_TRIANGLES_STEP_MAX,
  "layer instances": LAYER_INSTANCES_STEP_MAX,
  "layer merge": LAYER_MERGE_STEP_MAX,
  "far detail": 1,
};
/** The most other roads a step that compares roads with their neighbours looks at: a step ends inside a road at this many. */
export const ROAD_PAIRS_STEP_MAX = ROAD_PAIRS_STEP;
/** The most a run of steps goes on before the page gets a turn, milliseconds. */
const STEP_SLICE_MS = 4;

/** One square's street, built. */
export interface Street {
  cell: [number, number];
  /** In the engine's own frame (x east, y up, z minus north), heights above the town's datum. */
  group: THREE.Group;
  ground: Ground;
  solids: Solid[];
  walkways: Walkway[];
  pickables: (Built["pickables"][number] & {
    layer: ReleaseManifest["layers"][number];
    features: ChunkFeature[];
  })[];
  /** The ground's meshes: what a tap on bare land hits. */
  groundMeshes: THREE.Mesh[];
  built: Built[];
  /** Every feature drawn, by id. */
  byId: Map<string, { layer: ReleaseManifest["layers"][number]; feature: ChunkFeature }>;
  dispose(): void;
}

/** How coarse the ground's triangles are, metres. */
export const STREET_GROUND_STEP_M = 4;
export const STREET_GROUND_STEP_LOW_M = 6;
/** How near a line the pieces meet on a point is taken to lie on it, metres: clip points on a grid line are exact to far less. */
const SEAM_LINE_M = 1e-5;
/** How near an edge a line point is taken to lie on it, metres: far under what a map holds. */
const EDGE_SNAP_M = 1e-6;

/** The cell a point is in. */
export const cellOf = (e: number, n: number, size: number): [number, number] => [
  Math.floor(e / size),
  Math.floor(n / size),
];

/** The pieces of a polyline inside a box, cut where it crosses the box's edge. */
export function clipLine(
  line: readonly (readonly [number, number])[],
  box: readonly [number, number, number, number],
): [number, number][][] {
  const [w, s, e, n] = box;
  const out: [number, number][][] = [];
  let cur: [number, number][] = [];
  // A point a hair off an edge (the projection's rounding) is on it, so a road on the boundary is judged as one.
  const snapTo = (v: number, edges: readonly number[]) =>
    edges.find((x) => Math.abs(v - x) < EDGE_SNAP_M) ?? v;
  const snap = (p: readonly [number, number]): [number, number] => [
    snapTo(p[0], [w, e]),
    snapTo(p[1], [s, n]),
  ];
  const flush = () => {
    if (cur.length >= 2) out.push(cur);
    cur = [];
  };
  for (let k = 0; k + 1 < line.length; k++) {
    const [a, b] = [snap(line[k]!), snap(line[k + 1]!)];
    // Liang-Barsky: the part of the segment inside the box, as fractions of it.
    let [t0, t1] = [0, 1];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    let inside = true;
    for (const [p, q, far] of [
      [-dx, a[0] - w, false],
      [dx, e - a[0], true],
      [-dy, a[1] - s, false],
      [dy, n - a[1], true],
    ] as const) {
      if (p === 0) {
        // A segment lying on the box's east or north edge belongs to the square beyond it, which keeps its west or
        // south edge: a road on the boundary is drawn once.
        if (q < 0 || (far && q === 0)) inside = false;
      } else {
        const r = q / p;
        if (p < 0) t0 = Math.max(t0, r);
        else t1 = Math.min(t1, r);
      }
    }
    if (!inside || t0 >= t1) {
      flush();
      continue;
    }
    const from: [number, number] = [a[0] + dx * t0, a[1] + dy * t0];
    const to: [number, number] = [a[0] + dx * t1, a[1] + dy * t1];
    // A segment that starts a new piece (the line came in from outside) opens it at the edge.
    if (!cur.length) cur.push(from);
    else if (t0 > 0) {
      flush();
      cur.push(from);
    }
    cur.push(to);
    if (t1 < 1) flush();
  }
  flush();
  return out;
}

/** Whether an outline's own box comes within `reach` metres of a square's. */
const nearBox = (ring: readonly Pt[], box: readonly [number, number, number, number], reach: number) => {
  const [e, n] = [ring.map((p) => p[0]), ring.map((p) => p[1])];
  return (
    Math.max(...e) >= box[0] - reach &&
    Math.min(...e) <= box[2] + reach &&
    Math.max(...n) >= box[1] - reach &&
    Math.min(...n) <= box[3] + reach
  );
};

/** A line feature cut to the box; null when nothing of it is inside. Polygons and points are returned as they are. */
export function clipFeature(
  f: ChunkFeature,
  frame: Projector,
  box: readonly [number, number, number, number],
): ChunkFeature | null {
  const g = f.geometry;
  if (g.type !== "LineString" && g.type !== "MultiLineString") return f;
  const lines = g.type === "LineString" ? [g.coordinates] : g.coordinates;
  const pieces = lines.flatMap((l) =>
    clipLine(
      l.map(([lon, lat]) => frame.toLocal(lon!, lat!, 0).slice(0, 2) as [number, number]),
      box,
    ).map((p) => p.map(([e, n]) => frame.toLonLat(e, n, 0).slice(0, 2))),
  );
  if (!pieces.length) return null;
  return {
    ...f,
    geometry:
      pieces.length === 1
        ? { type: "LineString", coordinates: pieces[0]! }
        : { type: "MultiLineString", coordinates: pieces },
  } as ChunkFeature;
}

/** How far past its outline a finished house may shape the land, metres: its sunken drive, the drive's apron and the way to the curb. */
export const HOUSE_REACH_M = 20;

/**
 * The index entries of a cell and the nine cells' ground files, as urls. A road is listed under the one chunk that owns
 * it but reaches into the squares beside it, so the ribbon layers of the nine cells are read: each square then carves
 * its own ground for every road that crosses it, and draws only the part inside its edge. A paved shape is filed under
 * the square of its middle and reaches past the edge too, so the surface layers of the nine cells are read as well:
 * each square then paves its own side of a drive or walk that crosses its edge. A finished house shapes the land past
 * the edge as well, so the building layers of the nine cells are read for that alone (`HOUSE_REACH_M`).
 */
export function streetFileUrls(
  files: Pick<StreetFiles, "base" | "index" | "manifest">,
  cell: readonly [number, number],
): { layers: { key: string; url: string; own: boolean }[]; ground: string[] } {
  const at = (u: string) => new URL(u, files.base).href;
  const reaching = new Set(
    files.manifest.layers
      .filter((l) => ["ribbon", "surface", "building"].includes(l.render?.recipe ?? ""))
      .map((l) => l.key),
  );
  const layers: { key: string; url: string; own: boolean }[] = [];
  const ground: string[] = [];
  for (let di = -1; di <= 1; di++)
    for (let dj = -1; dj <= 1; dj++)
      for (const c of files.index.get(`${cell[0] + di}_${cell[1] + dj}`) ?? []) {
        if (c.ground) ground.push(at(c.ground.url));
        for (const [key, ref] of Object.entries(c.layers))
          if ((di === 0 && dj === 0) || reaching.has(key))
            layers.push({ key, url: at(ref.url), own: di === 0 && dj === 0 });
      }
  return { layers, ground };
}

/** Builds one square's street. Throws when a file it needs cannot be had: the square then keeps its simpler form. */
export async function buildStreet(
  files: StreetFiles,
  look: StreetLook,
  cell: readonly [number, number],
): Promise<Street> {
  const { manifest, frame } = files;
  const size = manifest.chunk_size_m;
  const box: [number, number, number, number] = [
    cell[0] * size,
    cell[1] * size,
    (cell[0] + 1) * size,
    (cell[1] + 1) * size,
  ];
  const urls = streetFileUrls(files, cell);
  // The files come over the network off the main thread; what is made of them is cut into steps below.
  const [groundRaw, layerRaw] = await Promise.all([
    Promise.all(urls.ground.map((u) => files.json(u))),
    Promise.all(
      urls.layers.map(async (l) => ({ key: l.key, own: l.own, chunk: (await files.json(l.url)) as Chunk })),
    ),
  ]);
  let sliceFrom = performance.now();
  /** Tells the ledger of a piece of work just done on the main thread, and gives the page a turn once the run of pieces has used its slice. */
  const tick = async (name: string, units: number, pairs?: number): Promise<void> => {
    look.onStep?.(pairs === undefined ? { name, units } : { name, units, pairs });
    if (performance.now() - sliceFrom >= STEP_SLICE_MS) {
      await look.yieldTurn();
      sliceFrom = performance.now();
    }
  };
  /** Runs one step, and tells the ledger. */
  const step = async <T>(name: string, units: number, fn: () => T): Promise<T> => {
    const made = fn();
    await tick(name, units);
    return made;
  };
  /** Runs a generator of pieces to its end, one piece (the work up to each yield) a step. */
  const drive = async <T>(gen: Generator<StreetStep | number, T>, name: string): Promise<T> => {
    for (let r = gen.next(); ; r = gen.next()) {
      if (r.done) return r.value;
      await tick(
        typeof r.value === "number" ? name : r.value.name,
        typeof r.value === "number" ? r.value : r.value.units,
        typeof r.value === "number" ? undefined : r.value.pairs,
      );
    }
  };
  const groundFiles: GroundNodes[] = [];
  for (const raw of groundRaw)
    groundFiles.push(await step("read ground", 1, () => nodesOf(ChunkGround.parse(raw))));
  const byLayer = new Map<string, ChunkFeature[]>();
  // Paved shapes of the squares round this one: they shape this square's ground, but the recipes never draw them.
  const reachingPaving = new Map<string, ChunkFeature[]>();
  // Finished houses of the squares round this one that stand near enough to shape its land: never drawn here.
  const reachingHouses: ChunkFeature[] = [];
  for (const { key, own, chunk } of layerRaw) {
    const recipe = manifest.layers.find((l) => l.key === key)?.render?.recipe;
    if (!own && recipe === "building") {
      for (const f of chunk.features)
        if (f.properties["house.model"] && ringsOf(f, frame).some((r) => nearBox(r, box, HOUSE_REACH_M)))
          reachingHouses.push(f);
      continue;
    }
    const into = own || recipe === "ribbon" ? byLayer : reachingPaving;
    into.set(key, [...(into.get(key) ?? []), ...chunk.features]);
  }
  // Every road of the nine squares whole: a road just outside the square still cuts and sinks this square's land.
  const wholeRoads = new Map<string, ChunkFeature[]>();
  for (const [key, list] of [...byLayer]) {
    // A road two chunks carry is one road: the longer cut stands. Then every road is cut at the square's edge.
    const one = await drive(oneFeaturePerIdSteps(list, STEP_UNITS_MAX), "merge layer");
    const ribbon = manifest.layers.find((l) => l.key === key)?.render?.recipe === "ribbon";
    if (!ribbon) {
      byLayer.set(key, one);
      continue;
    }
    // Straightened once, before the cut, so the whole roads and the pieces drawn keep the same nodes.
    const straight = one.map((f) => straightenFeature(f, frame));
    wholeRoads.set(key, straight);
    const cut: ChunkFeature[] = [];
    for (let k = 0; k < straight.length; k += STEP_UNITS_MAX) {
      const batch = straight.slice(k, k + STEP_UNITS_MAX);
      cut.push(
        ...(await step("cut roads", batch.length, () =>
          batch.flatMap((f) => clipFeature(f, frame, box) ?? []),
        )),
      );
    }
    byLayer.set(key, cut);
  }
  // Finished houses: the model files of this square's houses, read before the ground so each lot and drive shapes it.
  // A house whose model cannot be had keeps its estimated shape, and stops claiming a model.
  const models = new Map<string, LoadedModel>();
  const housed = [...byLayer.values()].flat().filter((f) => f.properties["house.model"]);
  const ownHouses = new Set(housed.map((f) => f.properties._id));
  // The models of the houses near this square, for the land alone; `models` keeps only what this square draws.
  const shaping = new Map<string, LoadedModel>();
  await Promise.all(
    [...housed, ...reachingHouses.filter((f) => !ownHouses.has(f.properties._id))].map(async (f) => {
      const spec = HouseModel.safeParse(f.properties["house.model"]);
      if (!spec.success || !files.model) return;
      try {
        const glb = await files.model(new URL(spec.data.mesh.url, files.base).href);
        const model = await readModel(spec.data, glb);
        shaping.set(f.properties._id, model);
        if (ownHouses.has(f.properties._id)) models.set(f.properties._id, model);
      } catch (e) {
        console.warn("a house model did not load, so its building keeps its estimated shape", e);
      }
    }),
  );
  forgetUndrawn(housed, models);
  // A model brings its own drive and trees: the town's copy of one is not drawn a second time.
  const modelDrives = [...shaping.values()].flatMap((m) => modelDrive(m.spec, frame) ?? []);
  if (shaping.size) {
    const doubled = modelDoubles(shaping.values(), frame);
    for (const l of manifest.layers)
      for (const held of [byLayer, reachingPaving]) {
        const list = held.get(l.key);
        if (list)
          held.set(
            l.key,
            list.filter((f) => !doubled(l.entity_kind, f)),
          );
      }
  }
  const roadLines = manifest.layers
    .filter((l) => l.render?.recipe === "ribbon")
    .flatMap((l) => (wholeRoads.get(l.key) ?? []).flatMap((f) => linesOf(f, frame)));
  const drivewayPlans = manifest.layers
    .filter((l) => l.entity_kind === "driveway")
    .flatMap((l) => {
      // A drive filed in the next square cuts this one's land too, where it crosses the edge.
      const own = byLayer.get(l.key) ?? [];
      const ids = new Set(own.map((f) => f.properties._id));
      return [...own, ...(reachingPaving.get(l.key) ?? []).filter((f) => !ids.has(f.properties._id))];
    })
    .flatMap((f) =>
      ringsOf(f, frame).map((ring) =>
        planDriveway(
          ring,
          { kind: f.properties["driveway.kind"], garage_drop_m: f.properties["driveway.garage_drop_m"] },
          roadLines,
        ),
      ),
    );
  const driveways = [...drivewayPlans.map((p) => p.ring), ...modelDrives.map((d) => d.ring)];
  // The area's ground: the square's own and the eight round it, so edges meet. (It looks heights up as they are asked for.)
  const field = groundFiles.length ? heightfield(groundFiles, size) : null;
  // The ground is cut for every road of the nine squares; the ribbon draws only the part inside this square.
  const groundWays = new Map<string, Way>();
  const ways = new Map<string, Way>();
  // A town with no heights draws its roads as it always did; its ways are kept on a flat base for `onWay` only.
  const roadBase = field ?? (() => 0);
  for (const l of manifest.layers)
    if (l.render?.recipe === "ribbon") {
      {
        // The corners are found on the whole roads, and none may lie across a square's edge (neither square would draw it).
        const layerWays = new Map<string, Way>();
        for (const [k, w] of await drive(
          roadWaysSteps(wholeRoads.get(l.key) ?? [], l.render, frame, roadBase, CROWN_M, STEP_UNITS_MAX, {
            lattice_m: size,
            straightened: true,
            driveways,
          }),
          "road ways",
        )) {
          groundWays.set(k, w);
          layerWays.set(k, w);
        }
        // The cut roads, which this square draws, take those same corners: the ground is open exactly where they are drawn.
        if (field) {
          const wholeRoadCorners = [...new Set([...layerWays.values()].flatMap((w) => w.corners))];
          for (const [k, w] of await drive(
            roadWaysSteps(byLayer.get(l.key) ?? [], l.render, frame, field, CROWN_M, STEP_UNITS_MAX, {
              wholeRoadCorners,
              straightened: true,
              driveways,
            }),
            "road ways",
          ))
            ways.set(k, w);
        }
      }
    }
  const waters: { polygon: Pt[]; level: number }[] = [];
  if (field)
    for (const l of manifest.layers)
      if (l.render?.recipe === "surface") {
        const list = byLayer.get(l.key) ?? [];
        for (let k = 0; k < list.length; k += STEP_UNITS_MAX) {
          const batch = list.slice(k, k + STEP_UNITS_MAX);
          waters.push(
            ...(await step("waters", batch.length, () => watersOf(batch, l.render!, frame, field))),
          );
        }
      }
  // Flat paving on real ground is part of the ground, as on a small area: the ground's triangles are split along each
  // outline, so the grass (4 m cells, which chord across the land where it rises to a sidewalk) never covers it.
  const pavingLayers: { layer: ReleaseManifest["layers"][number]; features: ChunkFeature[] }[] = [];
  const pavings: Paving[] = [];
  if (field)
    for (const l of manifest.layers)
      if (l.render?.recipe === "surface") {
        const own = byLayer.get(l.key) ?? [];
        const ownIds = new Set(own.map((f) => f.properties._id));
        // The square's own shapes come first, then those that reach in from the squares round it.
        const list = [
          ...own,
          ...(reachingPaving.get(l.key) ?? []).filter((f) => !ownIds.has(f.properties._id)),
        ];
        const group = pavingLayers.length;
        pavingLayers.push({ layer: l, features: list });
        for (let k = 0; k < list.length; k += STEP_UNITS_MAX) {
          const batch = list.slice(k, k + STEP_UNITS_MAX);
          pavings.push(
            ...(await step("paving outlines", batch.length, () =>
              pavingsOf(batch, l.render!, frame).map((p) => ({
                polygon: p.polygon,
                rank: PAVING_RANK[l.entity_kind] ?? PAVING_RANK_OTHER,
                group,
                tag: k + p.index,
              })),
            )),
          );
        }
      }
  // A model stands to the street as it is drawn: where its front lies on a way, the way's surface, else the scan.
  const standAt = (e: number, n: number) => {
    for (const w of groundWays.values()) {
      const s = w.sample(e, n);
      if (s && s.w >= 1) return s.target + WAY_SINK_M;
    }
    return field ? field(e, n) : 0;
  };
  const lots = field
    ? [...shaping.entries()].map(([id, m]) => [id, modelLot(m, frame, standAt)] as const)
    : [];
  const ground = new Ground({
    ...(field ? { base: field } : {}),
    pavings,
    lots: lots.map(([, l]) => l),
    cuts: [...drivewayPlans.flatMap((p) => (p.cut ? [p.cut] : [])), ...modelDrives.map((d) => d.cut)],
  });
  const every = [...groundWays.values()];
  for (let k = 0; k < every.length; k += STEP_UNITS_MAX) {
    const batch = every.slice(k, k + STEP_UNITS_MAX);
    await step("ground ways", batch.length, () =>
      field ? ground.addWays(batch) : ground.addWayStrips(batch),
    );
  }
  for (let k = 0; k < waters.length; k += STEP_UNITS_MAX) {
    const batch = waters.slice(k, k + STEP_UNITS_MAX);
    await step("ground waters", batch.length, () => ground.addWaters(batch));
  }
  const group = new THREE.Group();
  group.name = `street-${cell[0]}_${cell[1]}`;
  const groundMeshes: THREE.Mesh[] = [];
  const cellM = look.lowPower ? STREET_GROUND_STEP_LOW_M : STREET_GROUND_STEP_M;
  // The ground is meshed in pieces of `GROUND_PIECE_CELLS` cells a side, each its own step, on the lattice the whole
  // square would have: the pieces' shared sides hold the same nodes at the same heights, so they meet without cracks.
  const cellsAcross: [number, number] = [
    Math.max(1, Math.ceil((box[2] - box[0]) / cellM - 1e-9)),
    Math.max(1, Math.ceil((box[3] - box[1]) / cellM - 1e-9)),
  ];
  const spacing: [number, number] = [(box[2] - box[0]) / cellsAcross[0], (box[3] - box[1]) / cellsAcross[1]];
  const gm = {
    ground: [] as number[],
    floor: [] as number[],
    walls: [] as number[],
    paving: new Map<number, number[]>(),
  };
  // The lines the pieces meet on (east, and minus north as the scene has it).
  const seamLines = { x: new Set<number>(), z: new Set<number>() };
  for (let j0 = 0; j0 < cellsAcross[1]; j0 += GROUND_PIECE_CELLS)
    for (let i0 = 0; i0 < cellsAcross[0]; i0 += GROUND_PIECE_CELLS) {
      const [i1, j1] = [
        Math.min(cellsAcross[0], i0 + GROUND_PIECE_CELLS),
        Math.min(cellsAcross[1], j0 + GROUND_PIECE_CELLS),
      ];
      const lo: Pt = [box[0] + i0 * spacing[0], box[1] + j0 * spacing[1]];
      const hi: Pt = [
        i1 === cellsAcross[0] ? box[2] : box[0] + i1 * spacing[0],
        j1 === cellsAcross[1] ? box[3] : box[1] + j1 * spacing[1],
      ];
      for (const v of [lo[0], hi[0]]) seamLines.x.add(v);
      for (const v of [lo[1], hi[1]]) seamLines.z.add(-v);
      await step("ground mesh", (i1 - i0) * (j1 - j0), () => {
        const piece = ground.mesh(lo, hi, spacing[0]);
        for (const k of ["ground", "floor", "walls"] as const) for (const v of piece[k]) gm[k].push(v);
        for (const [g, list] of Object.entries(piece.paving)) {
          const into = gm.paving.get(Number(g)) ?? [];
          gm.paving.set(Number(g), into);
          for (const v of list) into.push(v);
        }
      });
    }
  // Pieces meet on the lattice, but a clip point on a piece's edge is a vertex the piece beside it does not hold: the
  // lawn and every paving layer take each other's points, so no hairline shows between them. A square with no paving
  // is healed too, at the points on the lines its pieces meet on: a road or a corner cuts its lawn pieces the same way.
  // A water's outline cuts cells anywhere, and the cell beside one may hold no point there: with water, every point counts.
  const onSeam = (x: number, z: number) =>
    [...seamLines.x].some((v) => Math.abs(x - v) < SEAM_LINE_M) ||
    [...seamLines.z].some((v) => Math.abs(z - v) < SEAM_LINE_M);
  const pavingLists = [...gm.paving];
  const pavingPos = pavingLists.flatMap(([, list]) => list);
  // Each paving layer and the lawn is a step of its own, so the page gets a turn between them.
  for (const [g, list] of pavingLists) {
    const beside = gm.ground.concat(...pavingLists.filter(([other]) => other !== g).map(([, l]) => l));
    const healed = await step("ground seams", (list.length + beside.length) / 9, () =>
      healSeams(list, beside),
    );
    gm.paving.set(g, healed);
  }
  gm.ground = await step("ground seams", (gm.ground.length + pavingPos.length) / 9, () =>
    healSeams(gm.ground, pavingPos, pavingPos.length || waters.length ? undefined : onSeam),
  );
  const drawn = [
    [gm.ground, look.grass, true],
    [gm.floor, look.concrete, false],
    [gm.walls, look.concrete, false],
  ] as const;
  for (const [pos, material, textured] of drawn) {
    if (!pos.length) continue;
    await step("ground geometry", pos.length / 9, () => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      if (textured) {
        const w = (look.materials.grass?.w ?? 1) * 0.3048;
        const h = (look.materials.grass?.h ?? 1) * 0.3048;
        const uv: number[] = [];
        for (let k = 0; k < pos.length; k += 3) uv.push(pos[k]! / w, -pos[k + 2]! / h);
        g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
      }
      g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, material);
      mesh.receiveShadow = true;
      group.add(mesh);
      groundMeshes.push(mesh);
    });
  }
  const paved: Street["pickables"] = [];
  for (const [g, pos] of gm.paving) {
    const { layer, features } = pavingLayers[g]!;
    await step("ground geometry", pos.length / 9, () => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshLambertMaterial({
          color: typeof layer.render?.color === "string" ? layer.render.color : "#8d8b86",
          side: THREE.FrontSide,
        }),
      );
      mesh.receiveShadow = true;
      group.add(mesh);
      // A tap on paving names the feature whose outline holds the triangle's middle.
      const owners: number[] = [];
      for (let k = 0; k + 8 < pos.length; k += 9)
        owners.push(
          ground.pavingAt(
            (pos[k]! + pos[k + 3]! + pos[k + 6]!) / 3,
            -(pos[k + 2]! + pos[k + 5]! + pos[k + 8]!) / 3,
          )?.tag ?? -1,
        );
      paved.push({ mesh, owner: (face) => owners[face] ?? -1, layer, features });
    });
  }
  await look.yieldTurn();
  // This square's hold on the page's bodies of water: its own group carries a body it was first to make.
  const holder = look.waters?.holder(group);
  const ctx: RecipeContext = {
    frame,
    settings: manifest.settings,
    materials: look.materials,
    hash: fnv,
    lowPower: look.lowPower,
    groundHeight: (e, n) => ground.height(e, n),
    ...(holder ? { waters: holder } : {}),
    groundPaves: field !== null,
    baseHeight: (e, n) => ground.landHeight(e, n),
    ...(field ? { scanHeight: (e: number, n: number) => ground.baseHeight(e, n) } : {}),
    standHeight: (e, n) => ground.standHeight(e, n),
    ways,
    modelStands: new Map(lots.map(([id, l]) => [id, l.h])),
    driveways,
    models,
    dark: look.dark,
    // The square's trees and those of the squares round it, for the shore a pond reflects.
    trees: standingTreePoints(
      manifest.layers,
      (key) => [...(byLayer.get(key) ?? []), ...(reachingPaving.get(key) ?? [])],
      frame,
    ),
    ...(look.daylight ? { daylight: look.daylight } : {}),
  };
  const built: Built[] = [];
  const pickables: Street["pickables"] = [...paved];
  const solids: Solid[] = [];
  const walkways: Walkway[] = [];
  const byId: Street["byId"] = new Map();
  try {
    for (const layer of manifest.layers) {
      const features = byLayer.get(layer.key) ?? [];
      if (!layer.render || !features.length) continue;
      const recipe = recipes[layer.render.recipe];
      if (!recipe) continue;
      // A recipe that can pause between features does: one feature a step, and then inside the loops that make its meshes.
      const result = recipe.steps
        ? await (async () => {
            const it = recipe.steps!(features, layer.render!, ctx);
            for (;;) {
              const r = it.next();
              if (r.done) return r.value;
              if (typeof r.value === "number") await tick("layer build", r.value);
              else await tick(r.value.name, r.value.units, r.value.pairs);
            }
          })()
        : await step("layer build", 1, () => recipe.build(features, layer.render!, ctx));
      group.add(result.object);
      built.push(result);
      solids.push(...(result.solids ?? []));
      walkways.push(...(result.walkways ?? []));
      for (const p of result.pickables) pickables.push({ ...p, layer, features: result.features });
      // Far detail the recipe left for later (a described house, a foundation) is built here, a few ms at a time.
      const focus: [number, number] = [(box[0] + box[2]) / 2, -(box[1] + box[3]) / 2];
      while (result.deferred?.remaining()) {
        const job = result.deferred.next(focus)!;
        const worker = job.chunk ? (look.chunkWorker?.() ?? null) : null;
        let made: Awaited<ReturnType<ChunkWorker["build"]>> | undefined;
        // Off the main thread where the worker can; a worker that fails leaves the job to be made here.
        if (job.chunk && worker)
          made = await worker.build(job.chunk.tris, job.chunk.eye).catch(() => undefined);
        for (const p of await step("far detail", 1, () => job.finish(made)))
          pickables.push({ ...p, layer, features: result.features });
      }
      for (const f of result.features) byId.set(f.properties._id, { layer, feature: f });
      await look.yieldTurn();
    }
  } catch (e) {
    // A street that fails lets go of the water it held, so nothing keeps a body no street shows.
    holder?.release();
    throw e;
  }
  return {
    cell: [cell[0], cell[1]],
    group,
    ground,
    solids,
    walkways,
    pickables,
    groundMeshes,
    built,
    byId,
    dispose() {
      // A body of water other squares still hold leaves this group first, so it is not freed with it.
      holder?.release();
      // What the street made for itself goes with it. What every street shares stays: the finishes and lawn, and
      // anything built once for the page and marked `shared` (a near tree's shapes, a paint).
      const shared = new Set<unknown>([
        look.grass,
        look.concrete,
        ...Object.values(look.materials).map((m) => m.mat),
      ]);
      const freed = new Set<THREE.Material>();
      const free = (m: THREE.Material | undefined) => {
        if (!m || m.userData.shared || shared.has(m) || freed.has(m)) return;
        freed.add(m);
        m.dispose();
        // Only a texture copied for this street is freed: the wall grain and the leaves are one each for the page.
        const map = (m as THREE.MeshLambertMaterial).map;
        if (map?.userData.owned) map.dispose();
        // A building material's version and colour textures are its own; the facade atlas after them is shared.
        const own = m.userData.textures as THREE.Texture[] | undefined;
        for (const t of own?.slice(0, 2) ?? []) t.dispose();
      };
      group.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.geometry?.userData.shared) mesh.geometry?.dispose?.();
        for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) free(m);
        free(mesh.customDepthMaterial);
      });
      group.removeFromParent();
    },
  };
}
