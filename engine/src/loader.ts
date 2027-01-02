// Loads a town's live release: the pointer, the manifest, then the chunks of one area. `loadPyramid` reads the
// whole-town tile index of the same release, for streaming.
import {
  bytesOfBase64,
  CHUNK_M,
  type Chunk,
  ChunkGround,
  ChunkIndex,
  chunkBox,
  type DecodedBlob,
  decodeBinary,
  type GroundNodes,
  HouseModel,
  type InspectSidecar,
  LivePointer,
  nodesOf,
  PAGE_VERSION,
  PyramidManifest,
  parseInspect,
  type ReleaseArea,
  type ReleaseManifest,
  ReleaseManifest as Schema,
  WIDE_AREA_CHUNKS,
} from "@opentown/contracts";

export interface LoadedArea {
  manifest: ReleaseManifest;
  area: ReleaseArea;
  /** Features by layer key, across the area's chunks. */
  layers: Map<string, Chunk["features"]>;
  /** Finished house models by feature id, with their GLB files. */
  models: Map<string, { spec: HouseModel; glb: ArrayBuffer }>;
  /** The ground's heights, one entry per chunk that has them; empty for a town with no heights. */
  ground: GroundNodes[];
  bytes: number;
  /**
   * The release has a tile pyramid: none of the area's chunks were fetched, and it is drawn from the pyramid
   * instead (`loadPyramid`), at the area's own start camera and inside its own edge. Its layers, models and ground
   * are empty.
   */
  streamed: boolean;
}

/** Waits between tries, about 20 seconds in all: a deploy reaches the host's servers a few seconds apart. */
export const RETRY_WAITS_MS = [1000, 2000, 4000, 5000, 8000];

/** Tries after the first for a house model's file, about 3 seconds in all. */
const MODEL_RETRIES = 2;
/** How long the town waits for a house model in all: the page shows nothing until its files are in. */
const MODEL_LIMIT_MS = 20_000;

/** Thrown for a withdrawn town: an answer, not a failure, so it is never retried. */
class Withdrawn extends Error {}

/**
 * Thrown when the page cannot read what the town serves: the pointer names a newer page, or a file has a shape
 * this page does not know. It never falls back to an older release, which may hold a home since hidden. Not retried.
 */
export class PageOutOfDate extends Error {
  constructor() {
    super(
      "This page is out of date and cannot read this town's data. Reload the page to get the current one.",
    );
    this.name = "PageOutOfDate";
  }
}

/** Parses a file with its schema; a file of a shape the page does not know is a `PageOutOfDate`, not a crash. */
function readAs<T>(schema: { parse(x: unknown): T }, data: unknown): T {
  try {
    return schema.parse(data);
  } catch (e) {
    if (e instanceof Error && e.name === "ZodError") throw new PageOutOfDate();
    throw e;
  }
}

/**
 * The pointer as the page understands it. One that asks for a newer page is refused before its shape is looked at
 * (a newer pointer may be shaped differently); one of a shape this page does not know is refused the same way.
 */
function readPointer(data: unknown, page = PAGE_VERSION): LivePointer {
  const min = (data as { min_page?: unknown } | null)?.min_page;
  if (typeof min === "number" && min > page) throw new PageOutOfDate();
  return readAs(LivePointer, data);
}

async function getJson<T>(
  url: string,
  fetcher: typeof fetch,
  reload: boolean,
): Promise<{ data: T; bytes: number }> {
  // `reload` skips and replaces a copy the browser kept (a wrong answer may be kept for a year).
  const res = await (reload ? fetcher(url, { cache: "reload" }) : fetcher(url));
  if (!res.ok) throw new Error(`${res.status} loading ${url}`);
  const text = await res.text();
  return { data: JSON.parse(text) as T, bytes: text.length };
}

/** `dataBase` is the URL of the data root (the folder holding `blobs/` and `<town>/live.json`). */
export async function loadTown(
  dataBase: string,
  townSlug: string,
  areaSlug?: string | null,
  fetcher: typeof fetch = fetch,
  waits: number[] = RETRY_WAITS_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  modelLimitMs = MODEL_LIMIT_MS,
): Promise<LoadedArea> {
  for (let attempt = 0; ; attempt++) {
    try {
      // Each retry starts again from live.json, so a pointer that moved in between is followed.
      return await loadOnce(dataBase, townSlug, areaSlug, fetcher, attempt > 0, waits, sleep, modelLimitMs);
    } catch (e) {
      if (e instanceof Withdrawn || e instanceof PageOutOfDate || attempt >= waits.length) throw e;
      await sleep(waits[attempt]!);
    }
  }
}

async function loadOnce(
  dataBase: string,
  townSlug: string,
  areaSlug: string | null | undefined,
  fetcher: typeof fetch,
  reload: boolean,
  waits: number[],
  sleep: (ms: number) => Promise<void>,
  modelLimitMs: number,
): Promise<LoadedArea> {
  const base = dataBase.endsWith("/") ? dataBase : `${dataBase}/`;
  const live = await getJson<unknown>(new URL(`${townSlug}/live.json`, base).href, fetcher, reload);
  const pointer = readPointer(live.data);
  if ("withdrawn" in pointer) throw new Withdrawn("This town is not published right now.");
  const m = await getJson<unknown>(new URL(pointer.manifest.url, base).href, fetcher, reload);
  const manifest = readAs(Schema, m.data);
  const area = pickArea(manifest, areaSlug);
  if (!area) throw new Error(`town ${townSlug} has no published area`);
  let bytes = live.bytes + m.bytes;
  // Every area of a release with a tile pyramid opens from it, whatever its size: one way to load, so the first
  // blocks appear as fast as the whole town. Two cases fetch an area's chunks: a release with no pyramid, and a small
  // area of a release not cut in `CHUNK_M` squares, as full streets stream in squares of that size only and the area
  // would stay plain blocks no tap can open. A dock needs no case of its own: rowing reads its whole pond on the tap.
  const fullStreets = manifest.chunk_size_m === CHUNK_M || area.chunks.length > WIDE_AREA_CHUNKS;
  if (manifest.pyramid && fullStreets)
    return { manifest, area, layers: new Map(), models: new Map(), ground: [], bytes, streamed: true };
  // A wide area's chunks are listed in its own file; a small area's first download never includes it.
  let chunkIndex = manifest.chunks;
  if (area.index) {
    const own = await getJson<unknown>(new URL(area.index.url, base).href, fetcher, reload);
    bytes += own.bytes;
    const have = new Set(chunkIndex.map((c) => c.id));
    chunkIndex = [...chunkIndex, ...readAs(ChunkIndex.array(), own.data).filter((c) => !have.has(c.id))];
  }
  const wanted = new Set(area.chunks);
  const layers = new Map<string, Chunk["features"]>();
  const jobs: Promise<void>[] = [];
  for (const c of chunkIndex) {
    if (!wanted.has(c.id)) continue;
    for (const [key, ref] of Object.entries(c.layers))
      jobs.push(
        getJson<Chunk>(new URL(ref.url, base).href, fetcher, reload).then(({ data, bytes: b }) => {
          bytes += b;
          const list = layers.get(key) ?? [];
          list.push(...data.features);
          layers.set(key, list);
        }),
      );
  }
  const ground: GroundNodes[] = [];
  const inBox = chunkBox(area.chunks);
  for (const c of chunkIndex) {
    // The area's ground is a full rectangle of chunks: the box round its chunks, whatever else stands in them.
    if (!c.ground || !(inBox ? inBox(c.id) : wanted.has(c.id))) continue;
    const ref = c.ground;
    jobs.push(
      getJson<unknown>(new URL(ref.url, base).href, fetcher, reload).then(({ data, bytes: b }) => {
        bytes += b;
        ground.push(nodesOf(readAs(ChunkGround, data)));
      }),
    );
  }
  await Promise.all(jobs);
  ground.sort((a, b) => (a.id < b.id ? -1 : 1));
  const models: LoadedArea["models"] = new Map();
  await Promise.all(
    [...layers.values()].flat().map(async (f) => {
      const raw = f.properties["house.model"];
      if (!raw) return;
      // A model that cannot be had never fails the town or holds it back for long: its building keeps its
      // estimated shape.
      const parsed = HouseModel.safeParse(raw);
      if (!parsed.success) return console.warn("a house model is not one this page can draw", parsed.error);
      const spec = parsed.data;
      try {
        const url = new URL(spec.mesh.url, base).href;
        const file = await loadModelFile(url, fetcher, reload, waits, sleep, modelLimitMs);
        models.set(f.properties._id, { spec, glb: bytesOfBase64(file.data.glb).buffer });
        bytes += file.bytes;
      } catch (e) {
        console.warn("a house model did not load", e);
      }
    }),
  );
  // Chunks arrive in any order; sort so the scene is built the same way every time.
  for (const [key, list] of layers) layers.set(key, oneFeaturePerId(list));
  for (const list of layers.values()) list.sort((a, b) => (a.properties._id < b.properties._id ? -1 : 1));
  return { manifest, area, layers, models, ground, bytes, streamed: false };
}

/**
 * A house model's file, with its few retries and a limit on the wait in all: a model that cannot be had never fails
 * the town or holds it back for long, its building keeps its estimated shape.
 */
export async function loadModelFile(
  url: string,
  fetcher: typeof fetch = fetch,
  reload = false,
  waits: readonly number[] = RETRY_WAITS_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  limitMs = MODEL_LIMIT_MS,
): Promise<{ data: { glb: string }; bytes: number }> {
  const load = async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await getJson<{ glb: string }>(url, fetcher, reload || attempt > 0);
      } catch (e) {
        if (attempt >= Math.min(MODEL_RETRIES, waits.length)) throw e;
        await sleep(waits[attempt]!);
      }
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => {
    timer = setTimeout(() => no(new Error("it took too long")), limitMs);
  });
  try {
    return await Promise.race([load(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The chunk index of a wide area's own chunks, from its own file, by grid cell (`i_j`): each cell's entries in one
 * list, so the nearest squares find their street files and ground without walking the whole list. Fetched when the
 * first street square is wanted, never with the town.
 */
export async function loadAreaIndex(
  base: string,
  manifest: ReleaseManifest,
  area: ReleaseArea,
  fetcher: typeof fetch = fetch,
): Promise<Map<string, ChunkIndex[]>> {
  const root = base.endsWith("/") ? base : `${base}/`;
  const own = area.index
    ? readAs(
        ChunkIndex.array(),
        (await getJson<unknown>(new URL(area.index.url, root).href, fetcher, false)).data,
      )
    : [];
  return areaIndexOf(manifest, area, own);
}

/**
 * The index the full streets are built from: every area's chunks, as the pyramid draws the whole town. An area's own
 * index (`loadAreaIndex`) blanks the layers of the others, so a square at the edge of a small area would lose the houses
 * only a wider area publishes, and the square's rough form is hidden when its street arrives.
 */
export async function loadTownIndex(
  base: string,
  manifest: ReleaseManifest,
  fetcher: typeof fetch = fetch,
): Promise<Map<string, ChunkIndex[]>> {
  const root = base.endsWith("/") ? base : `${base}/`;
  const urls = [
    ...new Set(manifest.areas.flatMap((a) => (a.index ? [new URL(a.index.url, root).href] : []))),
  ];
  const files = await Promise.all(
    urls.map(async (u) => readAs(ChunkIndex.array(), (await getJson<unknown>(u, fetcher, false)).data)),
  );
  return areaIndexOf(manifest, wholeTownOf(manifest), files.flat());
}

/** Every area of a release as one: the chunks of all of them. */
export function wholeTownOf(manifest: ReleaseManifest): ReleaseArea {
  return {
    ...(manifest.areas[0] as ReleaseArea),
    chunks: [...new Set(manifest.areas.flatMap((a) => a.chunks))],
  };
}

/**
 * The area's chunk index by grid cell, from the release manifest's own list and the area's own index file's. The
 * manifest alone is enough to name a square's files when the manifest lists them, so they can start downloading
 * before the index file has come.
 */
export function areaIndexOf(
  manifest: ReleaseManifest,
  area: ReleaseArea,
  own: readonly ChunkIndex[] = [],
): Map<string, ChunkIndex[]> {
  // The release's index lists every area's chunks: another area's layer files are not this area's, but the ground
  // is shared, so the square's edges still meet.
  const mine = new Set(area.chunks);
  let list = manifest.chunks.map((c) => (mine.has(c.id) ? c : { ...c, layers: {} }));
  const have = new Set(list.map((c) => c.id));
  list = [...list, ...own.filter((c) => !have.has(c.id))];
  const out = new Map<string, ChunkIndex[]>();
  for (const c of list) {
    const cell = c.id.split("@")[0]!;
    const at = out.get(cell);
    if (at) at.push(c);
    else out.set(cell, [c]);
  }
  return out;
}

/** The urls of every file an area index names, resolved: what a pinned fetch may allow for the street. */
export function indexLinks(base: string, index: ReadonlyMap<string, readonly ChunkIndex[]>): string[] {
  const root = base.endsWith("/") ? base : `${base}/`;
  const out: string[] = [];
  for (const list of index.values())
    for (const c of list) {
      for (const ref of Object.values(c.layers)) out.push(new URL(ref.url, root).href);
      if (c.ground) out.push(new URL(c.ground.url, root).href);
    }
  return out;
}

const lineLength = (g: Chunk["features"][number]["geometry"]): number => {
  const lines: number[][][] =
    g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
  let n = 0;
  for (const ln of lines)
    for (let i = 1; i < ln.length; i++)
      n += Math.hypot(ln[i]![0]! - ln[i - 1]![0]!, ln[i]![1]! - ln[i - 1]![1]!);
  return n;
};

/** How many wire spans a pole feature carries: a boundary pole of a wider area may carry more. */
const spanCount = (f: Chunk["features"][number]): number =>
  Object.keys((f.properties["wire.spans"] as object | undefined) ?? {}).length;

/** A road a wider area carries further is in two chunks under one id: the longer cut stands. */
export function oneFeaturePerId(list: Chunk["features"]): Chunk["features"] {
  const steps = oneFeaturePerIdSteps(list, Math.max(1, list.length));
  for (let r = steps.next(); ; r = steps.next()) if (r.done) return r.value;
}

/** `oneFeaturePerId` in pieces: yields the number of features it has looked at since the last yield, every `batch`. */
export function* oneFeaturePerIdSteps(
  list: Chunk["features"],
  batch: number,
): Generator<number, Chunk["features"]> {
  const byId = new Map<string, Chunk["features"][number]>();
  const out: Chunk["features"] = [];
  for (let k = 0; k < list.length; k += batch) {
    for (const f of list.slice(k, k + batch)) {
      const id = f.properties._id;
      const seen = id === undefined ? undefined : byId.get(id);
      if (!seen) {
        if (id !== undefined) byId.set(id, f);
        out.push(f);
      } else if (lineLength(f.geometry) > lineLength(seen.geometry) || spanCount(f) > spanCount(seen)) {
        out[out.indexOf(seen)] = f;
        byId.set(id, f);
      }
    }
    yield Math.min(batch, list.length - k);
  }
  return out;
}

/** The area a town opens: the one asked for, else the default, else the first. */
export function pickArea(manifest: ReleaseManifest, areaSlug?: string | null): ReleaseArea | undefined {
  return (
    (areaSlug && manifest.areas.find((a) => a.slug === areaSlug)) ||
    manifest.areas.find((a) => a.default) ||
    manifest.areas[0]
  );
}

/** A release's whole-town tile pyramid, pinned: every file in it comes from this one release. */
export interface LoadedPyramid {
  /** The release manifest the pyramid belongs to, the one the street files of the nearest squares are named in. */
  release_manifest: ReleaseManifest;
  /** The data root, with its closing slash: street files are named from it. */
  base: string;
  manifest: PyramidManifest;
  /** Names the release this pyramid belongs to: the release and the pyramid manifest's own hash. */
  release: string;
  tilesetUrl: string;
  /** The files a walk may fetch, resolved: the overviews, neighbourhoods, street files and land. Never history or provenance. */
  links: string[];
  /** The land file of each superchunk that has one, resolved, by superchunk id. */
  land: Map<number, string>;
  /** The ids of the superchunks that have a past sidecar. Listing them costs nothing: no sidecar is fetched until `past` is called. */
  pastSuperchunks: number[];
  /**
   * The past sidecar of one superchunk (demolished and replaced incarnations, and who replaced whom), read only when
   * the time-lapse is open on "through the years". `signal` cancels the read. Null when the superchunk has none.
   */
  past(superchunkId: number, signal?: AbortSignal): Promise<DecodedBlob | null>;
  /** The provenance of what is in one superchunk, fetched the first time something there is tapped, then kept. */
  inspect(superchunkId: number): Promise<InspectSidecar | null>;
  /**
   * Where a published building stands (east, north, local metres), read from the one small file that holds its id the
   * first time it is asked for, and never fetched before. Null for an id the release does not publish, whether it is
   * hidden or never existed, and for a release with no such files.
   */
  spotOf(id: string): Promise<[number, number] | null>;
}

/**
 * Reads the town's tile pyramid: the pointer, the release manifest and the pyramid manifest, and nothing else.
 * Returns null for a release with no pyramid, which then opens as an area. Tiles, provenance and history are
 * fetched later and only when wanted.
 */
export async function loadPyramid(
  dataBase: string,
  townSlug: string,
  fetcher: typeof fetch = fetch,
  waits: readonly number[] = [],
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<LoadedPyramid | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await loadPyramidOnce(dataBase, townSlug, fetcher);
    } catch (e) {
      // A withdrawn town and a page that cannot read the town are answers, and never get better by asking again.
      if (e instanceof Withdrawn || e instanceof PageOutOfDate || attempt >= waits.length) throw e;
      await sleep(waits[attempt]!);
    }
  }
}

async function loadPyramidOnce(
  dataBase: string,
  townSlug: string,
  fetcher: typeof fetch,
): Promise<LoadedPyramid | null> {
  const base = dataBase.endsWith("/") ? dataBase : `${dataBase}/`;
  const live = await getJson<unknown>(new URL(`${townSlug}/live.json`, base).href, fetcher, false);
  const pointer = readPointer(live.data);
  if ("withdrawn" in pointer) throw new Withdrawn("This town is not published right now.");
  const m = await getJson<unknown>(new URL(pointer.manifest.url, base).href, fetcher, false);
  const manifest = readAs(Schema, m.data);
  if (!manifest.pyramid) return null;
  const pm = readAs(
    PyramidManifest,
    (await getJson<unknown>(new URL(manifest.pyramid.url, base).href, fetcher, false)).data,
  );
  const at = (url: string) => new URL(url, base).href;
  const land = new Map(pm.superchunks.flatMap((s) => (s.land ? [[s.id, at(s.land.url)] as const] : [])));
  const links = pm.superchunks.flatMap((s) => [
    ...(s.land ? [at(s.land.url)] : []),
    ...(s.lod2 ? [at(s.lod2.url)] : []),
    ...s.lod1.map((q) => at(q.lod1.url)),
    ...s.chunks.map((c) => at(c.lod0.url)),
  ]);
  const inspected = new Map<number, Promise<InspectSidecar | null>>();
  const spotFiles = new Map<string, Promise<Record<string, [number, number]>>>();
  return {
    pastSuperchunks: pm.superchunks.filter((s) => s.past).map((s) => s.id),
    async past(superchunkId, signal) {
      const ref = pm.superchunks.find((s) => s.id === superchunkId)?.past;
      if (!ref) return null;
      const res = await fetcher(at(ref.url), { signal });
      if (!res.ok) throw new Error(`${res.status} loading the past of superchunk ${superchunkId}`);
      return decodeBinary(new Uint8Array(await res.arrayBuffer()));
    },
    release_manifest: manifest,
    base,
    manifest: pm,
    land,
    release: `${manifest.release.id}:${manifest.pyramid.sha256}`,
    tilesetUrl: at(pm.tileset.url),
    links,
    inspect(superchunkId) {
      const ref = pm.superchunks.find((s) => s.id === superchunkId)?.inspect;
      if (!ref) return Promise.resolve(null);
      let p = inspected.get(superchunkId);
      if (!p) {
        p = fetcher(at(ref.url)).then(async (res) => {
          if (!res.ok) throw new Error(`${res.status} loading provenance of superchunk ${superchunkId}`);
          return parseInspect(await res.text());
        });
        // A failed read is tried again at the next tap.
        p.catch(() => inspected.delete(superchunkId));
        inspected.set(superchunkId, p);
      }
      return p;
    },
    spotOf(id) {
      const spots = pm.spots;
      const ref = spots?.shards[id.slice(0, spots.chars)];
      if (!ref) return Promise.resolve(null);
      let file = spotFiles.get(ref.url);
      if (!file) {
        file = fetcher(at(ref.url)).then(async (res) => {
          if (!res.ok) throw new Error(`${res.status} loading where buildings stand`);
          return (await res.json()) as Record<string, [number, number]>;
        });
        // A failed read is tried again at the next link.
        file.catch(() => spotFiles.delete(ref.url));
        spotFiles.set(ref.url, file);
      }
      return file.then((f) => (Object.hasOwn(f, id) ? f[id]! : null));
    },
  };
}

/**
 * The centre lines of a road layer's features, for the look-ahead's road graph: each line as east and north pairs, in
 * the features' own coordinates. A feature that is not a line is skipped.
 */
export function roadLinesOf(features: Chunk["features"]): [number, number][][] {
  const lines: [number, number][][] = [];
  for (const f of features) {
    const g = f.geometry;
    const parts =
      g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
    for (const p of parts) lines.push(p.map((c): [number, number] => [c[0], c[1]]));
  }
  return lines;
}
