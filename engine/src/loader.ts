// Loads a town's live release: the pointer, the manifest, then the chunks of one area.
import {
  bytesOfBase64,
  type Chunk,
  ChunkGround,
  type GroundNodes,
  HouseModel,
  type LivePointer,
  nodesOf,
  type ReleaseArea,
  type ReleaseManifest,
  ReleaseManifest as Schema,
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
}

/** Waits between tries, about 20 seconds in all: a deploy reaches the host's servers a few seconds apart. */
export const RETRY_WAITS_MS = [1000, 2000, 4000, 5000, 8000];

/** Tries after the first for a house model's file, about 3 seconds in all. */
const MODEL_RETRIES = 2;
/** How long the town waits for a house model in all: the page shows nothing until its files are in. */
const MODEL_LIMIT_MS = 20_000;

/** Thrown for a withdrawn town: an answer, not a failure, so it is never retried. */
class Withdrawn extends Error {}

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
      if (e instanceof Withdrawn || attempt >= waits.length) throw e;
      await sleep(waits[attempt]!);
    }
  }
}

/** Whether a chunk id lies in the box round the given ids (`i_j`, or `i_j@area`); null when an id is not of that form. */
function groundBox(ids: readonly string[]): ((id: string) => boolean) | null {
  const at = (id: string) =>
    /^(-?\d+)_(-?\d+)(?:@.+)?$/.exec(id)?.slice(1).map(Number) as [number, number] | undefined;
  const cells = ids.map(at);
  if (!cells.length || cells.some((c) => !c)) return null;
  const [is, js] = [cells.map((c) => c![0]), cells.map((c) => c![1])];
  const [i0, i1, j0, j1] = [Math.min(...is), Math.max(...is), Math.min(...js), Math.max(...js)];
  return (id) => {
    const c = at(id);
    return !!c && c[0] >= i0 && c[0] <= i1 && c[1] >= j0 && c[1] <= j1;
  };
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
  const live = await getJson<LivePointer>(new URL(`${townSlug}/live.json`, base).href, fetcher, reload);
  if ("withdrawn" in live.data) throw new Withdrawn("This town is not published right now.");
  const m = await getJson<unknown>(new URL(live.data.manifest.url, base).href, fetcher, reload);
  const manifest = Schema.parse(m.data);
  const area =
    (areaSlug && manifest.areas.find((a) => a.slug === areaSlug)) ||
    manifest.areas.find((a) => a.default) ||
    manifest.areas[0];
  if (!area) throw new Error(`town ${townSlug} has no published area`);
  const wanted = new Set(area.chunks);
  const layers = new Map<string, Chunk["features"]>();
  let bytes = live.bytes + m.bytes;
  const jobs: Promise<void>[] = [];
  for (const c of manifest.chunks) {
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
  const inBox = groundBox(area.chunks);
  for (const c of manifest.chunks) {
    // The area's ground is a full rectangle of chunks: the box round its chunks, whatever else stands in them.
    if (!c.ground || !(inBox ? inBox(c.id) : wanted.has(c.id))) continue;
    const ref = c.ground;
    jobs.push(
      getJson<unknown>(new URL(ref.url, base).href, fetcher, reload).then(({ data, bytes: b }) => {
        bytes += b;
        ground.push(nodesOf(ChunkGround.parse(data)));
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
      const load = async () => {
        for (let attempt = 0; ; attempt++) {
          try {
            const url = new URL(spec.mesh.url, base).href;
            return await getJson<{ glb: string }>(url, fetcher, reload || attempt > 0);
          } catch (e) {
            if (attempt >= Math.min(MODEL_RETRIES, waits.length)) throw e;
            await sleep(waits[attempt]!);
          }
        }
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, no) => {
        timer = setTimeout(() => no(new Error("it took too long")), modelLimitMs);
      });
      try {
        const file = await Promise.race([load(), late]);
        models.set(f.properties._id, { spec, glb: bytesOfBase64(file.data.glb).buffer });
        bytes += file.bytes;
      } catch (e) {
        console.warn("a house model did not load", e);
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  // Chunks arrive in any order; sort so the scene is built the same way every time.
  for (const [key, list] of layers) layers.set(key, oneFeaturePerId(list));
  for (const list of layers.values()) list.sort((a, b) => (a.properties._id < b.properties._id ? -1 : 1));
  return { manifest, area, layers, models, ground, bytes };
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
function oneFeaturePerId(list: Chunk["features"]): Chunk["features"] {
  const byId = new Map<string, Chunk["features"][number]>();
  const out: Chunk["features"] = [];
  for (const f of list) {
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
  return out;
}
