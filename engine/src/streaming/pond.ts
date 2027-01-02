// The whole outline of the ponds round a start point, read when a water mode (rowing) is tapped and not before. A
// streamed town builds only the squares near the walker, and a lake is drawn once by its id, but only once its squares are
// built, so there is no whole pond to row on until this has read it. It reads the `surface` layer files of the squares round the
// start (outline and holes, the islands), and the ground files of the squares the outlines' corners lie in (for the
// water's height, as the street finds it). Nothing else: no roads, no houses, no meshes.
import { type Chunk, type ChunkFeature, ChunkGround, type GroundNodes, nodesOf } from "@opentown/contracts";
import { inRing } from "../bounds";
import { heightfield } from "../heightfield";
import { SURFACE_LIFT_M, watersOf } from "../recipes/surface";
import { cellOf, type StreetFiles } from "./street";

/**
 * Squares read each way from the start's square. A lake is filed in every square it touches, so one that touches none
 * within this of where the boat starts is not found (its start point would be a lake's far edge).
 */
export const POND_SEARCH_SQUARES = 3;
/** Files read at once. */
export const POND_READS_AT_ONCE = 4;
/** Longest a read of the pond may take before it counts as failed, milliseconds. */
export const POND_READ_TIMEOUT_MS = 20_000;

type Pt = [number, number];
type Ring = Pt[];

/** The water the boat may float on: known outlines only. */
export interface Pond {
  /** The drawn level of the water at a point, metres, or null off it (on land, on an island, or where no outline is known). */
  heightAt(e: number, n: number): number | null;
  /** Outlines read. */
  count: number;
}

export interface PondOptions {
  searchSquares?: number;
  readsAtOnce?: number;
  timeoutMs?: number;
}

interface Body {
  ring: Ring;
  holes: Ring[];
  level: number;
  box: [number, number, number, number];
}

const boxOf = (ring: Ring): [number, number, number, number] => {
  let [e0, n0, e1, n1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [e, n] of ring) {
    e0 = Math.min(e0, e);
    n0 = Math.min(n0, n);
    e1 = Math.max(e1, e);
    n1 = Math.max(n1, n);
  }
  return [e0, n0, e1, n1];
};

/** Reads each url once with at most `atOnce` at a time; the first failure ends it and is thrown. */
async function readEach<T>(
  urls: readonly string[],
  atOnce: number,
  read: (url: string) => Promise<T>,
): Promise<T[]> {
  const out: T[] = new Array(urls.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < urls.length) {
      const k = next++;
      try {
        out[k] = await read(urls[k]!);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, urls.length) }, worker));
  return out;
}

/**
 * The ponds of the squares round `at` (local metres), whole. Throws when a file cannot be had or the read runs past
 * its time: a pond half known would let the boat meet a shore that is not there.
 */
export async function readPond(
  files: StreetFiles,
  at: { e: number; n: number },
  options: PondOptions = {},
): Promise<Pond> {
  const { manifest, frame } = files;
  const size = manifest.chunk_size_m;
  const reach = options.searchSquares ?? POND_SEARCH_SQUARES;
  const atOnce = options.readsAtOnce ?? POND_READS_AT_ONCE;
  const timeoutMs = options.timeoutMs ?? POND_READ_TIMEOUT_MS;
  const layers = manifest.layers.filter((l) => l.render?.recipe === "surface");
  const byKey = new Map(layers.map((l) => [l.key, l]));
  const resolve = (u: string) => new URL(u, files.base).href;

  const run = async (): Promise<Pond> => {
    const [ci, cj] = cellOf(at.e, at.n, size);
    const urls: { url: string; key: string }[] = [];
    for (let i = ci - reach; i <= ci + reach; i++)
      for (let j = cj - reach; j <= cj + reach; j++)
        for (const c of files.index.get(`${i}_${j}`) ?? [])
          for (const [key, ref] of Object.entries(c.layers))
            if (byKey.has(key)) urls.push({ url: resolve(ref.url), key });
    const chunks = await readEach(
      urls.map((u) => u.url),
      atOnce,
      async (u) => (await files.json(u)) as Chunk,
    );
    // A feature two chunks carry is one feature.
    const seen = new Set<string>();
    const perLayer = new Map<string, ChunkFeature[]>();
    chunks.forEach((chunk, k) => {
      const key = urls[k]!.key;
      for (const f of chunk.features) {
        if (seen.has(f.properties._id)) continue;
        seen.add(f.properties._id);
        perLayer.set(key, [...(perLayer.get(key) ?? []), f]);
      }
    });
    const find = (scan: (e: number, n: number) => number) =>
      [...perLayer].flatMap(([key, list]) => watersOf(list, byKey.get(key)!.render!, frame, scan));
    // First the outlines alone, to know which squares' ground sets the water's height.
    const rough = find(() => 0);
    const cells = new Set<string>();
    for (const w of rough)
      for (const [e, n] of w.polygon) {
        const [i, j] = cellOf(e, n, size);
        cells.add(`${i}_${j}`);
      }
    const groundUrls: string[] = [];
    for (const key of cells)
      for (const c of files.index.get(key) ?? []) if (c.ground) groundUrls.push(resolve(c.ground.url));
    const ground: GroundNodes[] = await readEach(groundUrls, atOnce, async (u) =>
      nodesOf(ChunkGround.parse(await files.json(u))),
    );
    const scan = ground.length ? heightfield(ground, size) : () => 0;
    const bodies: Body[] = find(scan).map((w) => {
      const ring = w.polygon.map((p): Pt => [p[0], p[1]]);
      return { ring, holes: w.holes ?? [], level: w.level + SURFACE_LIFT_M, box: boxOf(ring) };
    });
    return {
      count: bodies.length,
      heightAt(e, n) {
        for (const b of bodies) {
          if (e < b.box[0] || e > b.box[2] || n < b.box[1] || n > b.box[3]) continue;
          if (!inRing([e, n], b.ring)) continue;
          if (b.holes.some((h) => inRing([e, n], h))) continue;
          return b.level;
        }
        return null;
      },
    };
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`the pond took over ${timeoutMs} ms to read`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
