// The tiles adapter: reads the town's `tileset.json` with the 3d-tiles-renderer library and turns our compact
// binary records into meshes. The library picks the level from its screen-space error, queues and cancels the
// loads and holds the bytes in its LRU; this file writes none of that. It sets the library's budgets from our
// config, decodes a tile in `parseToMesh`, keeps one release pinned for a session and never fetches history.
//
// Tile meshes stay in the tile's own frame, near the origin, with the offset on the mesh. The tile group turns
// the index's east-north-up frame to the engine's (x east, y up, z minus north) with one rotation.

import {
  CameraSpec,
  CHUNK_M,
  type DecodedBlob,
  decodeBinary,
  type FeatureRecord,
  unpackCellId,
} from "@opentown/contracts";
import {
  DEFAULT_DOWNLOAD_QUEUE,
  DEFAULT_LRU_CACHE,
  DownloadPriorityQueue,
  LRUCache,
  PriorityQueue,
} from "3d-tiles-renderer/core";
import { TilesRenderer } from "3d-tiles-renderer/three";
import * as THREE from "three";
import { chunkGeometry } from "../render/chunk-mesh";
import { eraFlags, sweepOffset, type Version } from "../render/time-texture";
import { BufferPool, buildChunk } from "../worker/chunk-builder";
import type { Street } from "./street";
import { type LandAt, type TilePart, trianglesOf } from "./tile-triangles";

export { type TilePart, trianglesOf };

const MB = 2 ** 20;

/** Rows of the time and colour textures a streamed town packs, a thousand and twenty-four across: one row for each colour a tile draws. */
export const STREAM_TIME_ROWS = 64;

/** The streaming budgets. The library holds the bytes; these are the numbers it is given. */
export interface StreamConfig {
  /** The most geometry the library keeps, bytes. Past it, tiles nobody is looking at are dropped. */
  maxBytes: number;
  /** Where dropping stops, bytes. */
  minBytes: number;
  /** Screen-space error, pixels, a tile may show before the library loads its children. */
  errorTargetPx: number;
  /** The most device pixels per CSS pixel the canvas draws. */
  maxDpr: number;
}

export const STREAM_DEFAULTS: StreamConfig = {
  maxBytes: 300 * MB,
  minBytes: 200 * MB,
  errorTargetPx: 16,
  maxDpr: 2,
};

/** The canvas pixel ratio for a screen: the screen's own, never above the cap. */
export const pixelRatioFor = (deviceRatio: number, cfg: StreamConfig = STREAM_DEFAULTS): number =>
  Math.min(Math.max(deviceRatio, 1), cfg.maxDpr);

/**
 * Distinct (born, died, wave, flags, tint) rows across every loaded tile. A tile's version index points in here,
 * so one pair of textures serves all tiles and the table stays as small as the town has distinct histories.
 */
export class VersionTable {
  readonly rows: Version[] = [];
  private index = new Map<string, number>();
  /** The most rows the textures hold; a row past it shares the last (a wrong colour, never a wrong index). */
  constructor(readonly capacity = Number.POSITIVE_INFINITY) {}
  /** Bumps whenever a row is added, so the textures are packed again. */
  revision = 0;
  indexOf(v: Version): number {
    const key = `${v.born}:${v.died}:${v.wave}:${v.flags}:${v.tint.join(",")}`;
    const at = this.index.get(key);
    if (at !== undefined) return at;
    if (this.rows.length >= this.capacity) return this.capacity - 1;
    this.index.set(key, this.rows.length);
    this.rows.push(v);
    this.revision++;
    return this.rows.length - 1;
  }
}

/** What a tile mesh carries beside its geometry. */
export interface TileMeshData {
  lod: number;
  chunkId: number;
  superchunkId: number;
  /** The release this tile came from, so a mix of two shows at once. */
  release: string;
  parts: TilePart[];
  /** The tile's own version rows, in its own numbering; the attribute holds table indices. */
  versions: Version[];
  /** Where the mesh sits, east-north-up metres. */
  origin: [number, number, number];
}

export interface TileMeshDeps {
  /**
   * Each tile's material. Give a function that makes a new one: the library frees a dropped tile's material with it,
   * and a shared one would be freed under every other tile. Patched materials of one kind share a compiled program
   * by their cache key, so a material per tile costs no extra shader.
   */
  material: THREE.Material | (() => THREE.Material);
  versions: VersionTable;
  release?: string;
  pool?: BufferPool;
  /** The land under the town, so a road lies on it. */
  landAt?: LandAt;
  /** Resolves when the land is in (or cannot be had): a tile is not made before it, so no road is laid on a land that is not there yet. */
  landReady?: Promise<unknown>;
  /** Gives the page a turn: waited for before each tile is made, so one tile's work never joins the last one's in a single task. */
  yieldTurn?: () => Promise<void>;
}

const sharedPool = new BufferPool();

/** What a tile's mesh is made of beside its bytes: the fine strip of a far tile's square is made from part of it, on a land of its own. */
export interface TileMeshOptions {
  /** The decoded tile, when the caller has it already. */
  blob?: DecodedBlob;
  /** The longest a road's stretch is left between two points laid on the land, metres. */
  stepM?: number;
  /** Which features are drawn. */
  only?: (feature: FeatureRecord) => boolean;
}

/** One tile's bytes to one mesh: positioned by its origin, every vertex carrying an index into the version table. */
export function tileMeshOf(bytes: Uint8Array, deps: TileMeshDeps, options: TileMeshOptions = {}): THREE.Mesh {
  const blob = options.blob ?? decodeBinary(bytes);
  const { tris, parts, tints, tintOf } = trianglesOf(blob, {
    ...(deps.landAt ? { landAt: deps.landAt } : {}),
    ...(options.stepM !== undefined ? { stepM: options.stepM } : {}),
    ...(options.only ? { only: options.only } : {}),
  });
  // Each triangle's version row is the one its feature was born with, and its colour is its own: the table holds one
  // row for each pair of those the tile uses, so a recorded colour reaches the picture and a tree is not a wall.
  const rows: Version[] = [];
  const made = new Map<number, number>();
  const rowFor = (row: number, tint: number): number => {
    const key = row * tints.length + tint;
    let at = made.get(key);
    if (at === undefined) {
      const r = blob.versions[row];
      at = deps.versions.indexOf({
        born: r?.born_seq ?? 0,
        died: r?.died_seq ?? 0xffffffff,
        // A version published without an offset gets a fixed one, so a slow time-lapse brings a pack in part by part.
        wave:
          r?.wave_offset || sweepOffset(blob.features[r?.geom_idx ?? -1]?.entity_id ?? row, r?.born_seq ?? 0),
        flags: eraFlags(1),
        tint: tints[tint]!,
      });
      made.set(key, at);
      rows.push(deps.versions.rows[at]!);
    }
    return at;
  };
  for (let t = 0; t < tris.version.length; t++) tris.version[t] = rowFor(tris.version[t]!, tintOf[t]!);
  const built = buildChunk(tris, [0, 0, 0], deps.pool ?? sharedPool);
  const geometry = chunkGeometry(built.opaque);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const material = typeof deps.material === "function" ? deps.material() : deps.material;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `tile-lod${blob.header.lod}`;
  const [ox, oy, oz] = blob.header.origin_enu_f64;
  mesh.position.set(ox, oy, oz);
  mesh.updateMatrix();
  mesh.matrixAutoUpdate = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  const data: TileMeshData = {
    lod: blob.header.lod,
    chunkId: blob.header.chunk_id,
    superchunkId: blob.header.superchunk_id,
    release: deps.release ?? "",
    parts,
    versions: rows,
    origin: [ox, oy, oz],
  };
  // Not `userData.tile`: the library stamps its own tile there.
  mesh.userData.town = data;
  return mesh;
}

/**
 * Takes a dropped tile's mesh out of the scene. The geometry is freed by the library, which tracks it and its bytes
 * from the moment `parseToMesh` returns; freeing it here too would count the same buffer twice. The material is
 * made for the tile and freed with it.
 */
export function detachTileMesh(mesh: THREE.Mesh): void {
  mesh.removeFromParent();
}

interface LibraryTile {
  engineData?: { scene?: THREE.Object3D | null };
}

/**
 * A street-level tile as the page holds it while the library keeps it: the tile's own simple form, and the full
 * street of its square when the square is near (`near.ts`). Both sit in the tile's group, so the library showing,
 * hiding and dropping the tile moves the street with it.
 */
export interface StreetSite {
  chunkId: number;
  /** The square's grid cell, `i_j` of the area's index. */
  cell: [number, number];
  root: THREE.Group;
  /** The tile's simple form, drawn until the street is there and again when it leaves. */
  box: THREE.Mesh;
  street: Street | null;
}

/** The square a far piece is in, as the grid cell `i_j` of the area's index: the one its points' mean is in (a far piece is cut to a square). */
export function squareOfPiece(f: FeatureRecord): string {
  let [e, n] = [0, 0];
  for (const p of f.points_cm) {
    e += p[0];
    n += p[1];
  }
  const k = Math.max(1, f.points_cm.length);
  return `${Math.floor(e / k / 100 / CHUNK_M)}_${Math.floor(n / k / 100 / CHUNK_M)}`;
}

/**
 * The ground drawn in each square that shows a full street now, by square (`i_j`): a function from east and north, in
 * metres, to the height drawn there above sea level. The same function is given for as long as the same street is.
 */
export type SquareGrounds = ReadonlyMap<string, LandAt>;

/** A far tile's own road stretches, for the plugin to seat on a street's ground. */
interface FarSite {
  root: THREE.Group;
  blob: DecodedBlob;
  bytes: Uint8Array;
  coarse: THREE.Mesh;
  /** The coarse mesh's triangles of each square, as ranges of triangles. */
  squares: Map<string, { first: number; count: number }[]>;
  /** The coarse triangles' corners, kept while a square's are hidden. */
  hidden: Map<string, Uint32Array[]>;
  /** The fine strip of each square that has one, and the ground it lies on. */
  strips: Map<string, { mesh: THREE.Mesh; ground: LandAt }>;
}

/** A road past the town line is laid on a street's ground at points this far apart, metres: a bank in a scan is a few metres wide. */
export const SEATED_STEP_M = 1;

/** The library plugin: our records in, meshes out. Every other duty (fetching, queueing, picking) is the library's. */
export class TownTilesPlugin {
  name = "OPENTOWN_TILES_PLUGIN";
  /** Runs before the library's own tile disposal, which empties the tile this looks at. */
  priority = -1000;
  /** Meshes made and meshes the library has dropped, so a leak shows. */
  made = 0;
  dropped = 0;
  /** The street-level tiles the library holds now, by their group. */
  readonly sites = new Map<THREE.Object3D, StreetSite>();
  /** The far tiles (a superchunk's roads past the town line) the library holds now, by their group. */
  private readonly farSites = new Map<THREE.Object3D, FarSite>();
  /** Bumps whenever a far tile comes or goes, so the page seats the new one. */
  farRevision = 0;
  constructor(private deps: TileMeshDeps) {}
  async parseToMesh(buffer: ArrayBuffer, tile: unknown, extension: string): Promise<THREE.Object3D | null> {
    if (extension !== "bin") return null;
    await this.deps.landReady;
    await this.deps.yieldTurn?.();
    this.made++;
    const bytes = new Uint8Array(buffer);
    const isFar = (tile as { extras?: { far?: unknown } } | null)?.extras?.far === true;
    const blob = isFar ? decodeBinary(bytes) : undefined;
    const box = tileMeshOf(bytes, this.deps, blob ? { blob } : {});
    const data = box.userData.town as TileMeshData;
    const root = new THREE.Group();
    root.name = box.name;
    root.add(box);
    root.userData.town = data;
    if (data.lod === 0)
      this.sites.set(root, {
        chunkId: data.chunkId,
        cell: unpackCellId(data.chunkId),
        root,
        box,
        street: null,
      });
    if (blob) this.holdFar(root, box, bytes, blob);
    return root;
  }
  private holdFar(root: THREE.Group, coarse: THREE.Mesh, bytes: Uint8Array, blob: DecodedBlob): void {
    // The square of each of the tile's pieces, in the order `parts` has them: asked of every feature that is drawn, none kept.
    const keys: string[] = [];
    trianglesOf(blob, {
      only: (f) => {
        keys.push(squareOfPiece(f));
        return false;
      },
    });
    const squares = new Map<string, { first: number; count: number }[]>();
    (coarse.userData.town as TileMeshData).parts.forEach((p, i) => {
      const key = keys[i]!;
      const list = squares.get(key);
      if (list) list.push({ first: p.first, count: p.count });
      else squares.set(key, [{ first: p.first, count: p.count }]);
    });
    // An index of its own, counting every triangle, is what hides a square's pieces: the library tracks the geometry itself.
    const corners = coarse.geometry.getAttribute("position").count;
    coarse.geometry.setIndex(
      new THREE.BufferAttribute(
        Uint32Array.from({ length: corners }, (_, i) => i),
        1,
      ),
    );
    this.farSites.set(root, { root, blob, bytes, coarse, squares, hidden: new Map(), strips: new Map() });
    this.farRevision++;
  }
  /**
   * Lays each far tile's road on the street drawn in its square. A square with a street and no fine strip gets one: the
   * square's pieces made again on that street's ground in short steps, with the coarse pieces of the square hidden. A
   * square whose street is gone, or is another, loses its strip and shows the coarse pieces again (or gets a new strip).
   */
  seatFar(grounds: SquareGrounds): void {
    for (const site of this.farSites.values()) {
      for (const key of site.squares.keys()) {
        const want = grounds.get(key);
        const have = site.strips.get(key);
        if (have && have.ground === want) continue;
        if (have) this.unseat(site, key);
        if (want) this.seat(site, key, want);
      }
    }
  }
  private seat(site: FarSite, key: string, ground: LandAt): void {
    const mesh = tileMeshOf(
      site.bytes,
      { ...this.deps, landAt: ground },
      { blob: site.blob, stepM: SEATED_STEP_M, only: (f) => squareOfPiece(f) === key },
    );
    mesh.name = `${site.coarse.name}-seated`;
    site.root.add(mesh);
    // The library places a tile's scene only when the tile turns active, so a strip added to a tile already shown needs its own matrix.
    mesh.updateMatrixWorld(true);
    site.strips.set(key, { mesh, ground });
    const index = site.coarse.geometry.index!;
    const saved: Uint32Array[] = [];
    for (const { first, count } of site.squares.get(key)!) {
      saved.push(index.array.slice(first * 3, (first + count) * 3) as Uint32Array);
      (index.array as Uint32Array).fill(0, first * 3, (first + count) * 3);
    }
    site.hidden.set(key, saved);
    index.needsUpdate = true;
  }
  private unseat(site: FarSite, key: string): void {
    const strip = site.strips.get(key);
    if (strip) this.freeStrip(strip.mesh);
    site.strips.delete(key);
    const saved = site.hidden.get(key);
    if (!saved) return;
    const index = site.coarse.geometry.index!;
    site.squares.get(key)!.forEach(({ first }, i) => {
      (index.array as Uint32Array).set(saved[i]!, first * 3);
    });
    site.hidden.delete(key);
    index.needsUpdate = true;
  }
  /** A fine strip is ours, not the library's: it takes the strip out and frees its geometry and the material made for it. */
  private freeStrip(mesh: THREE.Mesh): void {
    mesh.removeFromParent();
    mesh.geometry.dispose();
    if (typeof this.deps.material === "function") (mesh.material as THREE.Material).dispose();
  }
  disposeTile(tile: LibraryTile): void {
    const scene = tile.engineData?.scene;
    if (!scene) return;
    this.sites.get(scene)?.street?.dispose();
    this.sites.delete(scene);
    const far = this.farSites.get(scene);
    if (far) {
      for (const { mesh } of far.strips.values()) this.freeStrip(mesh);
      this.farSites.delete(scene);
      this.farRevision++;
    }
    // Collected first: taking a child out while walking the list would skip its sibling.
    const meshes: THREE.Mesh[] = [];
    scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
    });
    for (const m of meshes) detachTileMesh(m);
    this.dropped++;
  }
}

/** Fetches one tile file; the town's own fetch, so a test or a service worker can stand in. */
export type TileFetch = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * One pinned release's tile fetches: only the files its tile index links and the index itself. Anything else
 * (a past sidecar, a provenance file, a file of another release) is refused, so history is never downloaded in a
 * walk and two releases never mix.
 */
export class PinnedFetch {
  readonly requested: string[] = [];
  bytes = 0;
  constructor(
    readonly release: string,
    private allowed: ReadonlySet<string>,
    private fetcher: TileFetch,
  ) {}
  async fetch(url: string, init?: RequestInit): Promise<Response> {
    if (!this.allowed.has(url)) throw new Error(`${url} is not a tile of release ${this.release}`);
    this.requested.push(url);
    const res = await this.fetcher(url, init);
    if (res.ok) {
      const n = Number(res.headers.get("content-length"));
      if (Number.isFinite(n)) this.bytes += n;
    }
    return res;
  }
}

export interface TownTilesOptions {
  /** URL of the release's `tileset.json`. */
  tilesetUrl: string;
  /** Every URL the release's tile index links, resolved. */
  links: readonly string[];
  /** Names the release: its pyramid manifest's reference. */
  release: string;
  fetcher: TileFetch;
  material: THREE.Material | (() => THREE.Material);
  versions?: VersionTable;
  config?: Partial<StreamConfig>;
  /** The session's one cache; a new release's renderer takes the same one, so the cap is for the page. */
  cache?: LRUCache;
  /** The session's queues, shared by the same rule. */
  queues?: ReturnType<typeof createStreamQueues>;
  /** The town's datum, metres above sea level: tiles hold heights above sea level, the scene's ground is at its own origin. */
  originH?: number;
  /** The land the town draws, by height above sea level, and when it is in: a road is laid on it. */
  landAt?: LandAt;
  landReady?: Promise<unknown>;
  yieldTurn?: () => Promise<void>;
}

export interface TownTiles {
  renderer: TilesRenderer;
  plugin: TownTilesPlugin;
  fetcher: PinnedFetch;
  versions: VersionTable;
  release: string;
}

/** The library's own byte-counting cache with our caps: one per page, shared by every release the session draws. */
export function createStreamCache(cfg: StreamConfig = STREAM_DEFAULTS): LRUCache {
  const cache = new LRUCache();
  // The library's own eviction order: oldest first, deepest first, so a parent is never dropped before its children.
  cache.unloadPriorityCallback = DEFAULT_LRU_CACHE.unloadPriorityCallback;
  cache.maxBytesSize = cfg.maxBytes;
  cache.minBytesSize = Math.min(cfg.minBytes, cfg.maxBytes);
  return cache;
}

interface Queued {
  extras?: { lod?: number };
}

/**
 * The order tiles are fetched and parsed in: the coarser level first (the rough town, then what is in view at 400 m,
 * then the 200 m squares), and within a level the library's own order, nearest and in view first.
 */
export function coarseFirst(a: Queued, b: Queued): number {
  const [la, lb] = [a.extras?.lod, b.extras?.lod];
  if (typeof la === "number" && typeof lb === "number" && la !== lb) return la > lb ? 1 : -1;
  // The library's own order inside a level: tiles in view first, then the nearest.
  return DEFAULT_DOWNLOAD_QUEUE.priorityCallback?.(a as never, b as never) ?? 0;
}

/** The session's fetch and parse queues: the library's own classes, with our order. One pair serves every release the page shows. */
export function createStreamQueues(maxFetches = 8): {
  download: DownloadPriorityQueue;
  parse: PriorityQueue;
} {
  const download = new DownloadPriorityQueue();
  download.maxJobsPerOrigin = maxFetches;
  download.priorityCallback = coarseFirst as never;
  const parse = new PriorityQueue();
  // One tile is made at a time, each in a task of its own: two at once would be one long task.
  parse.maxJobs = 1;
  parse.priorityCallback = coarseFirst as never;
  return { download, parse };
}

/** Sets the library's budgets from our config. Nothing here loads, queues or evicts. */
export function configureStreaming(
  tiles: TilesRenderer,
  cfg: StreamConfig,
  cache: LRUCache,
  queues = createStreamQueues(),
): void {
  tiles.lruCache = cache;
  tiles.downloadQueue = queues.download;
  tiles.parseQueue = queues.parse;
  tiles.errorTarget = cfg.errorTargetPx;
  // Each square shows when it is ready: the library waits only for the children in view, never for siblings outside it.
  tiles.loadSiblings = false;
}

/** A library renderer over one pinned release. Add `.renderer.group` to the scene and call `.renderer.update()` each frame. */
export function createTownTiles(o: TownTilesOptions): TownTiles {
  const cfg = { ...STREAM_DEFAULTS, ...o.config };
  const versions = o.versions ?? new VersionTable();
  const fetcher = new PinnedFetch(o.release, new Set([o.tilesetUrl, ...o.links]), o.fetcher);
  const renderer = new TilesRenderer(o.tilesetUrl);
  configureStreaming(renderer, cfg, o.cache ?? createStreamCache(cfg), o.queues);
  const plugin = new TownTilesPlugin({
    material: o.material,
    versions,
    release: o.release,
    ...(o.landAt ? { landAt: o.landAt } : {}),
    ...(o.landReady ? { landReady: o.landReady } : {}),
    ...(o.yieldTurn ? { yieldTurn: o.yieldTurn } : {}),
  });
  // The index is east-north-up; the engine's frame is x east, y up, z minus north.
  renderer.group.rotation.x = -Math.PI / 2;
  // Tile heights are above sea level; the scene's heights are above the town's datum.
  renderer.group.position.set(0, -(o.originH ?? 0), 0);
  renderer.group.updateMatrixWorld(true);
  renderer.registerPlugin({
    name: "OPENTOWN_PINNED_FETCH",
    priority: -100,
    fetchData: (url: string, init?: RequestInit) => fetcher.fetch(url, init),
  });
  renderer.registerPlugin(plugin);
  return { renderer, plugin, fetcher, versions, release: o.release };
}

/** Whether a renderer has nothing left to fetch or parse and shows something: its first view is ready, or it is at rest. */
export function isSettled(t: TownTiles): boolean {
  // The library keeps these counts and the set of tiles it shows; its types leave them out.
  const r = t.renderer as unknown as {
    stats: { queued: number; downloading: number; parsing: number };
    visibleTiles: Set<unknown>;
  };
  return r.stats.queued + r.stats.downloading + r.stats.parsing === 0 && r.visibleTiles.size > 0;
}

/**
 * Whether the rough town in view is drawn: at least one tile of houses and streets is shown, not only the land. The
 * library shows the coarsest tiles first, so this is the first view; finer squares sharpen it after.
 */
export function roughTownDrawn(t: TownTiles): boolean {
  const r = t.renderer as unknown as {
    visibleTiles: Set<{ engineData?: { scene?: THREE.Object3D | null } }>;
  };
  for (const tile of r.visibleTiles) if (tile.engineData?.scene?.userData.town) return true;
  return false;
}

/** What the page waits on before it takes its loading picture away. */
export interface FirstViewGate {
  /** Resolves once the land is in (or given up on) and the rough town is drawn, or when the wait is over, or when there is nothing to wait for. */
  readonly opened: Promise<void>;
  /** The land is in, or given up on. */
  landIn(): void;
  /** Told each frame whether the rough town in view is drawn. */
  offer(townDrawn: boolean): void;
  /** Opens the gate now: the town cannot be shown, or nothing is left to load. */
  open(): void;
}

/**
 * The first view: the land and the rough houses and streets in view, drawn together. It opens by any one of: both
 * there, `open` being called (a town that cannot be read, a view with no town in it), or `limitMs` passing, so a
 * stalled file never keeps the loading picture for good. The timer starts here, so every way out is covered.
 */
export function firstViewGate(
  limitMs: number,
  timers: { set: (fn: () => void, ms: number) => unknown; clear: (t: unknown) => void } = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  },
): FirstViewGate {
  let land = false;
  let done = false;
  let resolve: () => void = () => {};
  const opened = new Promise<void>((r) => {
    resolve = r;
  });
  const late = timers.set(() => open(), limitMs);
  function open() {
    if (done) return;
    done = true;
    timers.clear(late);
    resolve();
  }
  return {
    opened,
    landIn: () => {
      land = true;
    },
    offer: (townDrawn) => {
      if (land && townDrawn) open();
    },
    open,
  };
}

/**
 * The release a session shows, pinned. A newer release is only offered. At a safe point (the shown one is at rest)
 * it is made and left to load out of sight; it replaces the shown one only once it is at rest too, in one step, so
 * tiles of two releases are never drawn together and the town never has a frame with nothing in it.
 */
export class TileSession {
  current: TownTiles;
  /** A release being loaded out of sight, ready to replace `current`. */
  next: TownTiles | null = null;
  pending: (() => TownTiles) | null = null;
  /** Every release this session has drawn, oldest first. */
  readonly shown: string[];
  constructor(
    first: TownTiles,
    private mount: (t: TownTiles) => void,
    private unmount: (t: TownTiles) => void,
  ) {
    this.current = first;
    this.shown = [first.release];
    mount(first);
  }
  /** A newer release is out. It waits; nothing changes on screen. */
  offer(make: () => TownTiles): void {
    this.pending = make;
  }
  /** The camera's per-frame call, after both renderers are updated. Returns whether the shown release changed. */
  step(settled: (t: TownTiles) => boolean = isSettled): boolean {
    if (!this.next && this.pending && settled(this.current)) {
      this.next = this.pending();
      this.pending = null;
    }
    if (!this.next || !settled(this.next)) return false;
    const old = this.current;
    this.current = this.next;
    this.next = null;
    this.shown.push(this.current.release);
    this.mount(this.current);
    this.unmount(old);
    return true;
  }
}

/** A canvas that can no longer draw: the page shows the 2D map, and a lost context comes back by itself. */
export function hasWebGL2(canvas: Pick<HTMLCanvasElement, "getContext">): boolean {
  try {
    return !!canvas.getContext("webgl2");
  } catch {
    return false;
  }
}

/**
 * Keeps a lost WebGL context recoverable. `preventDefault` on the loss tells the browser to restore the context
 * when it can; the page stops drawing until then and rebuilds its GPU objects on the restore. Returns a stopper.
 */
export function watchContext(
  canvas: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  on: { lost: () => void; restored: () => void },
): () => void {
  const lost = (e: Event) => {
    e.preventDefault();
    on.lost();
  };
  const restored = () => on.restored();
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", restored);
  return () => {
    canvas.removeEventListener("webglcontextlost", lost);
    canvas.removeEventListener("webglcontextrestored", restored);
  };
}

/** Where a reloaded tab picks up: the camera and the moment of the town it was showing. */
export interface ResumePoint {
  camera: CameraSpec;
  seq: number;
}

/** The moment a session starts at: the kept one (a kept 0 is no moment, nothing is born by it), else the release's latest (a building born at or before it is live). */
export const startSeq = (resumed: ResumePoint | null, highWater: number): number =>
  resumed && resumed.seq >= 1 ? resumed.seq : highWater;

/** The moment after a newer release: a walker at the latest moment follows it; one who stepped back in time stays. */
export const followSeq = (current: number, oldHighWater: number, newHighWater: number): number =>
  current === oldHighWater ? newHighWater : current;

export const resumeKey = (town: string) => `opentown:resume:${town}`;

export function saveResume(store: Pick<Storage, "setItem">, town: string, at: ResumePoint): void {
  try {
    store.setItem(resumeKey(town), JSON.stringify(at));
  } catch {
    // A full or blocked store only costs the resume; the walk goes on.
  }
}

export function readResume(store: Pick<Storage, "getItem">, town: string): ResumePoint | null {
  try {
    const raw = store.getItem(resumeKey(town));
    const v = raw ? (JSON.parse(raw) as Partial<ResumePoint>) : null;
    const c = v?.camera;
    if (!c || !Number.isInteger(v?.seq)) return null;
    const spec = CameraSpec.safeParse(c);
    return spec.success ? { camera: spec.data, seq: v.seq as number } : null;
  } catch {
    return null;
  }
}
