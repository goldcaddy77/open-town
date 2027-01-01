// The homes list a chunk carries. A building of many units (a condo block) would otherwise add every
// unit to its chunk, so past a dozen the list is cut and the total is kept in `count`.

/** Most homes a chunk lists for one building. */
export const MAX_PUBLISHED_HOMES = 12;

/** The `homes` value as published: the list cut past the cap, with the building's whole number of homes. */
export function compactHomes(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const v = value as { homes?: unknown; count?: unknown };
  if (!Array.isArray(v.homes) || v.homes.length <= MAX_PUBLISHED_HOMES) return value;
  return { ...v, count: v.homes.length, homes: v.homes.slice(0, MAX_PUBLISHED_HOMES) };
}

interface HouseHome {
  home?: unknown;
  exposed?: unknown;
  frame?: unknown;
}
interface HouseEntry {
  home?: unknown;
  part?: { kind?: unknown };
}

/**
 * The `house` value as published. Past a dozen homes, a home that owns no part but finishes identical to the others'
 * draws nothing of its own, so it is left out with its finishes; what stays is every home that owns a part, the first
 * home (it takes the parts that name none) and the first home of each set of exposed sides (a side is left blank by
 * the shell only when every home showing it describes it). When every home carries the same finishes, only one set is
 * published and `shared_finishes` says every home without its own takes it (the engine reads it so). A value the
 * engine could not read the same way short (a part that names no home, or a home with no box of its own) is kept
 * whole.
 */
export function compactHouse(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const v = value as { homes?: unknown; parts?: unknown };
  if (!Array.isArray(v.homes) || !Array.isArray(v.parts) || v.homes.length <= MAX_PUBLISHED_HOMES)
    return value;
  const homes = v.homes as HouseHome[];
  const parts = v.parts as HouseEntry[];
  if (!homes.every((h) => typeof h?.home === "string" && h.frame)) return value;
  const owners = new Set<string>();
  const finishesOf = new Map<string, string[]>();
  let reference: string | undefined;
  for (const e of parts) {
    if (typeof e?.home !== "string") return value;
    if (e.part?.kind !== "finish") {
      owners.add(e.home);
      continue;
    }
    reference ??= e.home;
    // Without its home, by structure: the text differs with the key order a `jsonb` column gives back.
    const { home: _home, ...rest } = e as HouseEntry & Record<string, unknown>;
    finishesOf.set(e.home, [...(finishesOf.get(e.home) ?? []), JSON.stringify(rest)]);
  }
  // A home's finishes, as a string to compare; the first finish's home is the one the others are held against.
  const finishKey = (home: string) => JSON.stringify(finishesOf.get(home) ?? []);
  const same = reference === undefined ? "" : finishKey(reference);
  const agrees = (home: string) => !finishesOf.has(home) || finishKey(home) === same;
  const shares =
    reference !== undefined &&
    homes.every((h) => finishesOf.has(h.home as string) && agrees(h.home as string));
  const shown = new Set<string>();
  const keep = new Set<string>();
  homes.forEach((h, i) => {
    const home = h.home as string;
    const sides = JSON.stringify(h.exposed ?? null);
    if (i === 0 || owners.has(home) || !agrees(home)) keep.add(home);
    else if (!shown.has(sides)) {
      keep.add(home);
      shown.add(sides);
    }
  });
  if (keep.size === homes.length && !shares) return value;
  return {
    ...v,
    ...(shares ? { shared_finishes: true } : {}),
    homes: homes.filter((h) => keep.has(h.home as string)),
    parts: parts.filter(
      (e) => keep.has(e.home as string) && (!shares || e.part?.kind !== "finish" || e.home === reference),
    ),
  };
}
