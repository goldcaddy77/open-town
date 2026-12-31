// The pure core of resolve: from every claim on one (entity, key), the one that counts.
import { type Confidence, type Method, methodRank } from "@opentown/contracts";

export interface Candidate {
  id: string;
  value: unknown;
  method: Method;
  confidence: Confidence;
  precedence: number;
  as_of: string | null;
  /** The day the source last edited the record: for reviewing corrections, never a fact's date. */
  edited_on?: string | null;
  source_key: string | null;
  /** The source the claim rests on, carried onto anything derived from it. */
  source_id?: string | null;
  pinned?: boolean;
  /** The entity incarnation the claim belongs to; claims never count across incarnations. */
  incarnation?: string | null;
  /** The claim says the thing is not there: ranked like any other, and when it wins the key stays empty. */
  asserted_absent?: boolean;
}

export interface Winner extends Candidate {
  /** Set when equally strong claims disagree: the value shown is the first, flagged disputed. */
  disputed: boolean;
}

/**
 * A pin wins; else the strongest method; then the higher pack precedence; then the newest `as_of`;
 * then the claim id, so the answer never depends on row order. Equally ranked claims (same method
 * and precedence) that disagree make the winner `disputed`. Claims are only ever weighed inside one
 * incarnation of an entity: with a `scope` the others are left out, and without one a mix is an error.
 */
export function pick(cands: Candidate[], scope?: { incarnation: string }): Winner | null {
  if (scope) cands = cands.filter((c) => c.incarnation == null || c.incarnation === scope.incarnation);
  else if (new Set(cands.map((c) => c.incarnation).filter((i) => i != null)).size > 1)
    throw new Error("pick: claims from more than one incarnation; pass the incarnation to pick within");
  if (!cands.length) return null;
  const sorted = [...cands].sort(compare);
  const w = sorted[0]!;
  const tied = sorted.filter(
    (c) =>
      !c.pinned &&
      !w.pinned &&
      methodRank(c.method) === methodRank(w.method) &&
      c.precedence === w.precedence,
  );
  const values = new Set(tied.map((c) => (c.asserted_absent ? "absent" : JSON.stringify(c.value))));
  const disputed = values.size > 1;
  return { ...w, disputed, confidence: disputed ? "disputed" : w.confidence };
}

export function compare(a: Candidate, b: Candidate): number {
  if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
  const m = methodRank(a.method) - methodRank(b.method);
  if (m) return m;
  if (a.precedence !== b.precedence) return b.precedence - a.precedence;
  if (a.as_of !== b.as_of) {
    if (!a.as_of) return 1;
    if (!b.as_of) return -1;
    return a.as_of < b.as_of ? 1 : -1;
  }
  // Same strength and date: decide by the value itself, so rebuilding the same data gives the same answer.
  const va = a.asserted_absent ? "absent" : JSON.stringify(a.value);
  const vb = b.asserted_absent ? "absent" : JSON.stringify(b.value);
  if (va !== vb) return va < vb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
