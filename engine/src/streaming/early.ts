// Files asked for before the page is ready to use them. The rough town's files (the tile index, the land and the
// overviews) are the first thing the page shows, so they start downloading the moment the pyramid is known, while the
// scene and its finishes are still being made. The tile library asks for them later through `take`, and gets the
// download already under way.
import type { ReleaseArea } from "@opentown/contracts";
import type { LoadedPyramid } from "../loader";
import { cellOf, type StreetFiles, streetFileUrls } from "./street";
import type { TileFetch } from "./tiles";

/** The files the rough town is made of, in the order they are wanted: the tile index, the land, then the overviews. */
export function roughFiles(p: Pick<LoadedPyramid, "tilesetUrl" | "land" | "manifest" | "base">): string[] {
  const at = (url: string) => new URL(url, p.base).href;
  return [
    p.tilesetUrl,
    ...p.land.values(),
    ...p.manifest.superchunks.flatMap((s) => (s.lod2 ? [at(s.lod2.url)] : [])),
  ];
}

/**
 * The opening square's street files, so they start downloading with the rough files and not after them: the layer
 * and ground files of the square the walker opens in and the eight round it, as the street reads them. Named from the
 * index the release's own manifest holds, or from the area's index file once that has come (it is itself asked for
 * with the rough files, `areaIndexFile`).
 */
export function openingStreetFiles(
  files: Pick<StreetFiles, "base" | "index" | "manifest">,
  at: { e: number; n: number },
): string[] {
  const urls = streetFileUrls(files, cellOf(at.e, at.n, files.manifest.chunk_size_m));
  return [...urls.ground, ...urls.layers.map((l) => l.url)];
}

/** The area's own chunk index file, resolved, when the area keeps one: asked for with the rough files. */
export const areaIndexFile = (p: Pick<LoadedPyramid, "base">, area: Pick<ReleaseArea, "index">): string[] =>
  area.index ? [new URL(area.index.url, p.base).href] : [];

export class EarlyFiles {
  private held = new Map<string, Promise<Response>>();
  /** Files started, ever. */
  started = 0;
  /** Starts the downloads. A file already under way is left alone. */
  start(urls: readonly string[], fetcher: TileFetch): void {
    for (const url of urls) {
      if (this.held.has(url)) continue;
      const pending = fetcher(url);
      // A failed early try is no one's error: the library asks again and sees its own.
      pending.catch(() => this.held.delete(url));
      this.held.set(url, pending);
      this.started++;
    }
  }
  /** The download of a file under way, once: the next ask for it is a fresh one. */
  take(url: string): Promise<Response> | undefined {
    const p = this.held.get(url);
    this.held.delete(url);
    return p;
  }
  /** A fetch that serves a file from here when it is under way, and from the network otherwise. */
  through(fetcher: TileFetch): TileFetch {
    return (url, init) => this.take(url)?.catch(() => fetcher(url, init)) ?? fetcher(url, init);
  }
}
