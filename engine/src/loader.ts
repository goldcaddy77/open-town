// Loads a town's live release: the pointer, the manifest, then the chunks of one area.
import {
  type Chunk,
  type LivePointer,
  type ReleaseArea,
  type ReleaseManifest,
  ReleaseManifest as Schema,
} from "@opentown/contracts";

export interface LoadedArea {
  manifest: ReleaseManifest;
  area: ReleaseArea;
  /** Features by layer key, across the area's chunks. */
  layers: Map<string, Chunk["features"]>;
  bytes: number;
}

async function getJson<T>(url: string, fetcher: typeof fetch): Promise<{ data: T; bytes: number }> {
  const res = await fetcher(url);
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
): Promise<LoadedArea> {
  const base = dataBase.endsWith("/") ? dataBase : `${dataBase}/`;
  const live = await getJson<LivePointer>(new URL(`${townSlug}/live.json`, base).href, fetcher);
  if ("withdrawn" in live.data) throw new Error("This town is not published right now.");
  const m = await getJson<unknown>(new URL(live.data.manifest.url, base).href, fetcher);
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
        getJson<Chunk>(new URL(ref.url, base).href, fetcher).then(({ data, bytes: b }) => {
          bytes += b;
          const list = layers.get(key) ?? [];
          list.push(...data.features);
          layers.set(key, list);
        }),
      );
  }
  await Promise.all(jobs);
  // Chunks arrive in any order; sort so the scene is built the same way every time.
  for (const list of layers.values()) list.sort((a, b) => (a.properties._id < b.properties._id ? -1 : 1));
  return { manifest, area, layers, bytes };
}
