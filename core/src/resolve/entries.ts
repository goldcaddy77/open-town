// The pure merge for `by_entry` keys: every active claim's entries survive, each keeping its own
// provenance. A claim's value is a map of entry key to a value (or `null`, "not there").
//
// The rule for which claim represents the resolved row: the claim that `pick` would choose among all
// of the key's map-valued claims (pin, strongest method, dated before undated, newest `as_of`, pack precedence, value, id).
// It is stored as `claim_id` and is the claim a reader follows for the key as a whole; each entry's
// own claim is in `entries`. Per entry the same ranking decides between claims that name the same
// entry; equally ranked claims that disagree make that entry `disputed`.
import type { Confidence, Method } from "@opentown/contracts";
import { type Candidate, compare, pick, type Winner } from "./pick";

export interface EntryProvenance {
  claim_id: string;
  method: Method;
  confidence: Confidence;
  source_key: string | null;
  /** The date someone saw the entry; set only when `method` is `seen`. */
  as_of?: string;
  /** Set when the winning claim says the entry is not there; its value is left out. */
  removed?: true;
}

export interface EntriesWinner extends Winner {
  /** Provenance per entry key, in key order. */
  entries: Record<string, EntryProvenance>;
}

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Null when no claim carries a map: the caller then resolves the key as a whole. */
export function mergeEntries(cands: Candidate[]): EntriesWinner | null {
  const maps = cands.filter((c) => !c.asserted_absent && isMap(c.value));
  if (!maps.length) return null;
  // A winning "absent" claim settles the key as empty: it is not merged under weaker entries.
  const top = [...cands].sort(compare)[0]!;
  if (top.asserted_absent && compare(top, [...maps].sort(compare)[0]!) <= 0) return null;
  // The lead is the best-ranked claim; whether the key is disputed comes only from entries that disagree.
  const lead = [...maps].sort(compare)[0]!;
  const byEntry = new Map<string, Candidate[]>();
  for (const c of maps)
    for (const [k, v] of Object.entries(c.value as Record<string, unknown>)) {
      let list = byEntry.get(k);
      if (!list) byEntry.set(k, (list = []));
      list.push({ ...c, value: v });
    }
  const value: Record<string, unknown> = {};
  const entries: Record<string, EntryProvenance> = {};
  let disputed = false;
  for (const k of [...byEntry.keys()].sort()) {
    const w = pick(byEntry.get(k)!)!;
    if (w.disputed) disputed = true;
    const prov: EntryProvenance = {
      claim_id: w.id,
      method: w.method,
      confidence: w.confidence,
      source_key: w.source_key,
    };
    if (w.method === "seen" && w.as_of) prov.as_of = w.as_of;
    if (w.value === null) prov.removed = true;
    else value[k] = w.value;
    entries[k] = prov;
  }
  return {
    ...lead,
    value,
    disputed,
    confidence: disputed ? "disputed" : lead.confidence,
    entries,
  };
}

/**
 * What publish writes for a by-entry value: the entries whose source may be redistributed, and their
 * provenance in the published tuple form. An entry marked removed is left out of both.
 */
export function publicEntries(
  value: unknown,
  entries: Record<string, EntryProvenance>,
  forbidden: ReadonlySet<string>,
): { value: Record<string, unknown>; p: Record<string, [Method, Confidence, string | null, ...string[]]> } {
  const out: Record<string, unknown> = {};
  const p: Record<string, [Method, Confidence, string | null, ...string[]]> = {};
  const map = isMap(value) ? value : {};
  for (const k of Object.keys(entries).sort()) {
    const e = entries[k]!;
    if (e.removed || !(k in map)) continue;
    if (e.source_key && forbidden.has(e.source_key)) continue;
    out[k] = map[k];
    p[k] = e.as_of ? [e.method, e.confidence, e.source_key, e.as_of] : [e.method, e.confidence, e.source_key];
  }
  return { value: out, p };
}
