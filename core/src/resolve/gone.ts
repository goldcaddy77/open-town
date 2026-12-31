// A thing its own list has dropped is stored as gone: a dated `thing.present` false fact, marked by its
// note. It is no ordinary claim. Strength does not rank it: it hides the thing when its date is newer than
// every observation of the thing, and loses to any observation as new as it is. Pure, so the rule is
// the same wherever the claims are read.
import { isSeederPack } from "./seeders";

/** What marks a `thing.present` or `building.standing` fact as a list's own "gone", not a person's correction. */
export const GONE_NOTE = "gone: left the list of its source";

/** A building is hidden by its own key; a gone building says both, so every reader of either hears it. */
export const GONE_KEYS = ["thing.present", "building.standing"] as const;

export interface GoneRow {
  id: string;
  entity_id: string;
  key: string;
  as_of: string | null;
  /** The claim is a list's gone fact. */
  gone?: boolean;
  pack?: string;
}

/**
 * The rows that count once the gone rule is applied. For each thing that has gone facts: when the newest
 * of them is newer than every dated observation of the thing (its other claims and its outlines, never the
 * seeders' own derived values), the thing's other claims on the same key are set aside and the gone fact
 * stands, however strong they are; a pin on that key still wins. Otherwise the gone facts are set aside.
 * An observation that carries no date cannot be shown to be newer, so it does not hold a thing in place.
 */
export function settleGone<T extends GoneRow>(
  rows: readonly T[],
  outlineNewest: ReadonlyMap<string, string>,
  pinned: ReadonlySet<string> = new Set(),
): T[] {
  const goneBy = new Map<string, T[]>();
  for (const r of rows) if (r.gone) goneBy.set(r.entity_id, [...(goneBy.get(r.entity_id) ?? []), r]);
  if (!goneBy.size) return [...rows];
  const newest = new Map<string, string>();
  for (const [id, d] of outlineNewest) if (goneBy.has(id)) newest.set(id, d);
  for (const r of rows) {
    if (r.gone || !r.as_of || !goneBy.has(r.entity_id) || (r.pack && isSeederPack(r.pack))) continue;
    const had = newest.get(r.entity_id);
    if (!had || r.as_of > had) newest.set(r.entity_id, r.as_of);
  }
  const keep = new Set<string>();
  const hidden = new Set<string>();
  for (const [id, list] of goneBy) {
    const at = list.reduce((m, r) => (r.as_of && r.as_of > m ? r.as_of : m), "");
    const seen = newest.get(id);
    if (at && (!seen || at > seen)) {
      for (const r of list)
        if (r.as_of && (!seen || r.as_of > seen)) {
          keep.add(r.id);
          hidden.add(`${id}\u0000${r.key}`);
        }
    }
  }
  return rows.filter((r) => {
    if (r.gone) return keep.has(r.id);
    return !hidden.has(`${r.entity_id}\u0000${r.key}`) || pinned.has(r.id);
  });
}
