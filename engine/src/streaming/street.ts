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
  nodesOf,
  type Projector,
  type ReleaseManifest,
} from "@opentown/contracts";
import * as THREE from "three";
import { Ground, type Pt } from "../ground";
import { heightfield } from "../heightfield";
import { oneFeaturePerId } from "../loader";
import { type Built, type RecipeContext, recipes, type Solid, type Walkway } from "../recipes";
import { fnv } from "../recipes/hash";
import { CROWN_M, roadWays } from "../recipes/ribbon";
import { watersOf } from "../recipes/surface";
import type { Way } from "../way";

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
}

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
/** The most a slice of a street's deferred detail runs before the page gets a turn, milliseconds. */
/** How near an edge a line point is taken to lie on it, metres: far under what a map holds. */
const EDGE_SNAP_M = 1e-6;
const DEFERRED_SLICE_MS = 4;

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

/**
 * The index entries of a cell and the nine cells' ground files, as urls. A road is listed under the one chunk that owns
 * it but reaches into the squares beside it, so the ribbon layers of the nine cells are read: each square then carves
 * its own ground for every road that crosses it, and draws only the part inside its edge.
 */
export function streetFileUrls(
  files: Pick<StreetFiles, "base" | "index" | "manifest">,
  cell: readonly [number, number],
): { layers: { key: string; url: string }[]; ground: string[] } {
  const at = (u: string) => new URL(u, files.base).href;
  const ribbons = new Set(
    files.manifest.layers.filter((l) => l.render?.recipe === "ribbon").map((l) => l.key),
  );
  const layers: { key: string; url: string }[] = [];
  const ground: string[] = [];
  for (let di = -1; di <= 1; di++)
    for (let dj = -1; dj <= 1; dj++)
      for (const c of files.index.get(`${cell[0] + di}_${cell[1] + dj}`) ?? []) {
        if (c.ground) ground.push(at(c.ground.url));
        for (const [key, ref] of Object.entries(c.layers))
          if ((di === 0 && dj === 0) || ribbons.has(key)) layers.push({ key, url: at(ref.url) });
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
  const [groundFiles, layerFiles] = await Promise.all([
    Promise.all(urls.ground.map(async (u) => nodesOf(ChunkGround.parse(await files.json(u))))),
    Promise.all(urls.layers.map(async (l) => ({ key: l.key, chunk: (await files.json(l.url)) as Chunk }))),
  ]);
  const byLayer = new Map<string, ChunkFeature[]>();
  for (const { key, chunk } of layerFiles) byLayer.set(key, [...(byLayer.get(key) ?? []), ...chunk.features]);
  // Every road of the nine squares whole: a road just outside the square still cuts and sinks this square's land.
  const wholeRoads = new Map<string, ChunkFeature[]>();
  for (const [key, list] of byLayer) {
    // A road two chunks carry is one road: the longer cut stands. Then every road is cut at the square's edge.
    const one = oneFeaturePerId(list);
    const ribbon = manifest.layers.find((l) => l.key === key)?.render?.recipe === "ribbon";
    if (ribbon) wholeRoads.set(key, one);
    byLayer.set(key, ribbon ? one.flatMap((f) => clipFeature(f, frame, box) ?? []) : one);
  }
  // The area's ground: the square's own and the eight round it, so edges meet.
  const grounds: GroundNodes[] = groundFiles;
  const field = grounds.length ? heightfield(grounds, size) : null;
  // The ground is cut for every road of the nine squares; the ribbon draws only the part inside this square.
  const groundWays = new Map<string, Way>();
  const ways = new Map<string, Way>();
  if (field)
    for (const l of manifest.layers)
      if (l.render?.recipe === "ribbon") {
        for (const [k, w] of roadWays(wholeRoads.get(l.key) ?? [], l.render, frame, field, CROWN_M))
          groundWays.set(k, w);
        for (const [k, w] of roadWays(byLayer.get(l.key) ?? [], l.render, frame, field, CROWN_M))
          ways.set(k, w);
      }
  const waters = field
    ? manifest.layers.flatMap((l) =>
        l.render?.recipe === "surface" ? watersOf(byLayer.get(l.key) ?? [], l.render, frame, field) : [],
      )
    : [];
  const ground = new Ground({ ...(field ? { base: field } : {}), ways: [...groundWays.values()], waters });
  const group = new THREE.Group();
  group.name = `street-${cell[0]}_${cell[1]}`;
  const groundMeshes: THREE.Mesh[] = [];
  const step = look.lowPower ? STREET_GROUND_STEP_LOW_M : STREET_GROUND_STEP_M;
  const gm = ground.mesh([box[0], box[1]] as Pt, [box[2], box[3]] as Pt, step);
  for (const [pos, material, textured] of [
    [gm.ground, look.grass, true],
    [gm.floor, look.concrete, false],
    [gm.walls, look.concrete, false],
  ] as const) {
    if (!pos.length) continue;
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
  }
  await look.yieldTurn();
  const ctx: RecipeContext = {
    frame,
    settings: manifest.settings,
    materials: look.materials,
    hash: fnv,
    lowPower: look.lowPower,
    groundHeight: (e, n) => ground.height(e, n),
    groundPaves: false,
    baseHeight: (e, n) => ground.landHeight(e, n),
    ...(field ? { scanHeight: (e: number, n: number) => ground.baseHeight(e, n) } : {}),
    standHeight: (e, n) => ground.standHeight(e, n),
    ways,
    dark: look.dark,
    ...(look.daylight ? { daylight: look.daylight } : {}),
  };
  const built: Built[] = [];
  const pickables: Street["pickables"] = [];
  const solids: Solid[] = [];
  const walkways: Walkway[] = [];
  const byId: Street["byId"] = new Map();
  for (const layer of manifest.layers) {
    const features = byLayer.get(layer.key) ?? [];
    if (!layer.render || !features.length) continue;
    const recipe = recipes[layer.render.recipe];
    if (!recipe) continue;
    const result = recipe.build(features, layer.render, ctx);
    group.add(result.object);
    built.push(result);
    solids.push(...(result.solids ?? []));
    walkways.push(...(result.walkways ?? []));
    for (const p of result.pickables) pickables.push({ ...p, layer, features: result.features });
    // Far detail the recipe left for later (a described house, a foundation) is built here, a few ms at a time.
    const focus: [number, number] = [(box[0] + box[2]) / 2, -(box[1] + box[3]) / 2];
    while (result.deferred?.remaining()) {
      for (const p of result.deferred.step(DEFERRED_SLICE_MS, focus))
        pickables.push({ ...p, layer, features: result.features });
      await look.yieldTurn();
    }
    for (const f of result.features) byId.set(f.properties._id, { layer, feature: f });
    await look.yieldTurn();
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
