// Where each published building stands, by id, in files the page reads only when a link names a building it has not
// loaded. The ids come from what already passed the privacy firewall, so a hidden building is in none of them.

/** A file stays under this many bytes: the page reads one whole to find one building. */
export const SPOT_FILE_MAX_BYTES = 90_000;
const MOST_CHARS = 8;

export interface SpotShards {
  /** How many leading characters of an id name its file. */
  chars: number;
  /** The files by those characters; each holds `{ id: [east, north] }` in whole local metres. */
  shards: Map<string, Record<string, [number, number]>>;
}

/** The middle of a building's first outline, in whole local metres. */
export function spotOf(parts: readonly (readonly (readonly [number, number])[])[]): [number, number] | null {
  const ring = parts[0];
  if (!ring?.length) return null;
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    w = Math.min(w, x);
    e = Math.max(e, x);
    s = Math.min(s, y);
    n = Math.max(n, y);
  }
  return [Math.round((w + e) / 2), Math.round((s + n) / 2)];
}

/** Splits the spots by the shortest id prefix that keeps every file under the limit. */
export function spotShards(
  spots: ReadonlyMap<string, [number, number]>,
  maxBytes = SPOT_FILE_MAX_BYTES,
): SpotShards {
  let out: SpotShards = { chars: 0, shards: new Map() };
  for (let chars = 0; chars <= MOST_CHARS; chars++) {
    const shards = new Map<string, Record<string, [number, number]>>();
    for (const id of [...spots.keys()].sort()) {
      const key = id.slice(0, chars);
      const file = shards.get(key) ?? {};
      file[id] = spots.get(id)!;
      shards.set(key, file);
    }
    out = { chars, shards };
    if ([...shards.values()].every((f) => JSON.stringify(f).length <= maxBytes)) break;
  }
  return out;
}
