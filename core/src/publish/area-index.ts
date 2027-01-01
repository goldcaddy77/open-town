import { type ChunkIndex, chunkBox, type ReleaseArea, WIDE_AREA_CHUNKS } from "@opentown/contracts";

/**
 * Splits the release's chunk index so a small area's first download does not grow with a wider area. What a small
 * area reaches (its chunks and the ground box round them) stays in the release's own index; what only a wide area
 * reaches goes in the index of every wide area that reaches it. A chunk nobody reaches stays where it was.
 */
export function splitChunkIndex(
  index: readonly ChunkIndex[],
  areas: readonly Pick<ReleaseArea, "slug" | "chunks">[],
): { main: ChunkIndex[]; wide: Map<string, ChunkIndex[]> } {
  const reach = (a: Pick<ReleaseArea, "chunks">) => {
    const ids = new Set(a.chunks);
    const box = chunkBox(a.chunks);
    // The ground box only matters for a chunk that carries ground (the loader reads it for those alone).
    return (entry: ChunkIndex) => ids.has(entry.id) || (!!entry.ground && !!box?.(entry.id));
  };
  const small = areas.filter((a) => a.chunks.length <= WIDE_AREA_CHUNKS).map(reach);
  const large = areas
    .filter((a) => a.chunks.length > WIDE_AREA_CHUNKS)
    .map((a) => ({ slug: a.slug, reaches: reach(a) }));
  const main: ChunkIndex[] = [];
  const wide = new Map<string, ChunkIndex[]>();
  for (const entry of index) {
    if (small.some((r) => r(entry))) {
      main.push(entry);
      continue;
    }
    // Every wide area that reaches it lists it, so overlapping wide areas each load all of theirs.
    const owners = large.filter((w) => w.reaches(entry));
    if (!owners.length) main.push(entry);
    for (const w of owners) {
      const list = wide.get(w.slug) ?? [];
      list.push(entry);
      wide.set(w.slug, list);
    }
  }
  return { main, wide };
}
