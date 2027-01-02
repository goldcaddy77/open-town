// Reusing a file an earlier publish made: a file made from the same inputs by the same code is the same file, so it is
// looked up instead of worked out again. The lookup lives in the store, beside the files it names: one small index
// per kind of file, from a hash of the inputs and the code to the file that came of them.
//
// The reused file is read back and checked against its own hash; any doubt (a missing file, a changed byte, an
// index that cannot be read) builds the file again. A reused release lists exactly the files a full one lists.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store";
import type { PyramidBlob } from "./lod";

const SRC = join(import.meta.dir, "..");

/** A hash of the named source files and of every `.ts` file in the named folders, both relative to `core/src`. */
export function codeHashOf(files: readonly string[], dirs: readonly string[]): string {
  const h = createHash("sha256");
  for (const f of files) h.update(f).update(readFileSync(join(SRC, f)));
  for (const d of dirs)
    for (const f of readdirSync(join(SRC, d)).sort())
      if (f.endsWith(".ts")) h.update(`${d}/${f}`).update(readFileSync(join(SRC, d, f)));
  return h.digest("hex");
}

/** What makes the rough files: the compiler, the history it reads, the road draping and the binary format. */
export const roughCodeHash = (): string =>
  codeHashOf(["publish/lod.ts", "publish/history.ts", "publish/roads.ts"], ["binary", "../../contracts/src"]);

/** What makes a backdrop. */
export const backdropCodeHash = (): string =>
  codeHashOf(["publish/backdrop.ts"], ["privacy", "../../contracts/src"]);

/** JSON with sorted keys, sets as sorted lists and maps as sorted pairs: the same value always gives the same text. */
export function canonical(v: unknown): string {
  return JSON.stringify(v, (_key: string, val: unknown) => {
    if (val instanceof Set) return { set: [...val].map((x) => canonical(x)).sort() };
    if (val instanceof Map)
      return {
        map: [...val].map(([k, x]) => [canonical(k), canonical(x)]).sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
      };
    if (val && typeof val === "object" && !Array.isArray(val))
      return Object.fromEntries(Object.entries(val).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    return val;
  });
}

export const reuseKey = (...parts: string[]): string =>
  createHash("sha256").update(parts.join("\u0000")).digest("hex");

/** What a background is made from: its inputs, the privacy policy that filters them, and the code that draws it. */
export const backdropKeyOf = (
  code: string,
  built: unknown,
  policy: { hidden: Iterable<string>; hiddenKeys?: Iterable<string>; capped: Iterable<string> },
): string =>
  reuseKey(
    code,
    canonical(built),
    canonical([...policy.hidden].sort()),
    canonical([...(policy.hiddenKeys ?? [])].sort()),
    canonical([...policy.capped].sort()),
  );

export interface ReuseIndex<T> {
  v: 1;
  /** The code hash the entries were made by; an index made by other code is not read. */
  code: string;
  entries: Record<string, T>;
}

export const indexKey = (slug: string, kind: "rough" | "backdrop") => `data/${slug}/cache/${kind}.json`;

/** The entries of a stored index, or none when it is missing, unreadable or made by other code. */
export async function readReuseIndex<T>(
  store: Store,
  slug: string,
  kind: "rough" | "backdrop",
  code: string,
): Promise<Record<string, T>> {
  try {
    const bytes = await store.get?.(indexKey(slug, kind));
    if (!bytes) return {};
    const idx = JSON.parse(new TextDecoder().decode(bytes)) as ReuseIndex<T>;
    return idx.v === 1 && idx.code === code && idx.entries && typeof idx.entries === "object"
      ? idx.entries
      : {};
  } catch {
    return {};
  }
}

/** The entity ids an entry of either index names. */
const idsOf = (e: { entities?: string[]; kept?: string[] }): string[] => e.entities ?? e.kept ?? [];

/**
 * Writes the entries this run used or made, and no others, so an index never grows past one release's files.
 * An entry that names a hidden home is left out: no file of the public store may name one.
 */
export async function writeReuseIndex<T extends { entities?: string[]; kept?: string[] }>(
  store: Store,
  slug: string,
  kind: "rough" | "backdrop",
  code: string,
  entries: Record<string, T>,
  hidden: ReadonlySet<string> = new Set(),
): Promise<void> {
  const sorted = Object.fromEntries(
    Object.entries(entries)
      .filter(([, e]) => !idsOf(e).some((id) => hidden.has(id)))
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  const idx: ReuseIndex<T> = { v: 1, code, entries: sorted };
  await store.put(indexKey(slug, kind), JSON.stringify(idx), "application/json");
}

export const blobKey = (hash: string, binary: boolean) => `data/blobs/${hash}.${binary ? "bin" : "json"}`;

/** A stored file's bytes when they still hash to `hash`; null for anything else. */
export async function readBlob(store: Store, hash: string, binary: boolean): Promise<Uint8Array | null> {
  try {
    const bytes = await store.get?.(blobKey(hash, binary));
    if (!bytes) return null;
    return createHash("sha256").update(bytes).digest("hex") === hash ? bytes : null;
  } catch {
    return null;
  }
}

/** What the index keeps of a rough file: the file is named by `hash` and lives at its usual place among the blobs. */
export interface RoughEntry {
  hash: string;
  role: "lod1" | "lod2" | "far";
  chunk_id: number;
  superchunk_id: number;
  entities: string[];
  z: [number, number];
  bounds: [number, number, number, number];
}

const PER_READ_BATCH = 32;

/** The rough files of an earlier publish whose keys are in `keys`, read back and checked against their hashes. */
export async function loadRoughFiles(
  store: Store,
  slug: string,
  keys: readonly string[],
  code: string,
): Promise<Map<string, PyramidBlob>> {
  const entries = await readReuseIndex<RoughEntry>(store, slug, "rough", code);
  const wanted = [...new Set(keys)].filter((k) => entries[k]);
  const found = new Map<string, PyramidBlob>();
  for (let i = 0; i < wanted.length; i += PER_READ_BATCH)
    await Promise.all(
      wanted.slice(i, i + PER_READ_BATCH).map(async (k) => {
        const e = entries[k]!;
        const bytes = await readBlob(store, e.hash, true);
        if (bytes)
          found.set(k, {
            role: e.role,
            chunk_id: e.chunk_id,
            superchunk_id: e.superchunk_id,
            bytes,
            entities: e.entities,
            z: e.z,
            bounds: e.bounds,
          });
      }),
    );
  return found;
}

export const roughEntryOf = (b: PyramidBlob, hash: string): RoughEntry => ({
  hash,
  role: b.role as "lod1" | "lod2" | "far",
  chunk_id: b.chunk_id,
  superchunk_id: b.superchunk_id,
  entities: b.entities,
  z: b.z,
  bounds: b.bounds,
});

/**
 * Takes every entry that names a hidden home out of both stored indexes, whatever code made them, and writes an
 * index back only when it held one. Returns how many entries went.
 */
export async function pruneReuseIndexes(
  store: Store,
  slug: string,
  hiddenIds: Iterable<string>,
): Promise<number> {
  const hidden = new Set(hiddenIds);
  if (!hidden.size || !store.get) return 0;
  let removed = 0;
  for (const kind of ["rough", "backdrop"] as const) {
    let idx: ReuseIndex<{ entities?: string[]; kept?: string[] }>;
    try {
      const bytes = await store.get(indexKey(slug, kind));
      if (!bytes) continue;
      idx = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      continue;
    }
    const keep = Object.entries(idx.entries ?? {}).filter(([, e]) => !idsOf(e).some((id) => hidden.has(id)));
    const gone = Object.keys(idx.entries ?? {}).length - keep.length;
    if (!gone) continue;
    removed += gone;
    await store.put(
      indexKey(slug, kind),
      JSON.stringify({ ...idx, entries: Object.fromEntries(keep) }),
      "application/json",
    );
  }
  return removed;
}
