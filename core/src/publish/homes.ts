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
