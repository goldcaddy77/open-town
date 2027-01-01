// The pure core of resolve: from every claim on one (entity, key), the one that counts.
import { type Confidence, compareEvidence, type Method, methodStrength } from "@opentown/contracts";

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
  /** The pack the claim came in: the source of a claim that names none, so one pack's claims on a house are one source. */
  pack?: string | null;
  pinned?: boolean;
  /** The entity incarnation the claim belongs to; claims never count across incarnations. */
  incarnation?: string | null;
  /** The claim says the thing is not there: ranked like any other, and when it wins the key stays empty. */
  asserted_absent?: boolean;
}

export interface Winner extends Candidate {
  /** Set when equally strong claims disagree: the value shown is the first, flagged disputed. */
  disputed: boolean;
  /** What doubt rests on the value: an old fact kept, or a newer weaker one that disagrees. */
  flags?: Record<string, unknown>;
}

/**
 * The one order (see `compareEvidence`): a pin wins; else the strongest method (`observed_photo` and
 * `seen` are equals); inside one strength dated before undated, the newest `as_of`, the higher pack
 * precedence, then the value and the claim id, so the answer never depends on row order. Claims of
 * the same strength, date and precedence that disagree make the winner `disputed`. Claims are only
 * ever weighed inside one incarnation of an entity: with a `scope` the others are left out, and
 * without one a mix is an error.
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
      methodStrength(c.method) === methodStrength(w.method) &&
      c.as_of === w.as_of &&
      c.precedence === w.precedence,
  );
  const values = new Set(tied.map((c) => (c.asserted_absent ? "absent" : JSON.stringify(c.value))));
  const disputed = values.size > 1;
  return { ...w, disputed, confidence: disputed ? "disputed" : w.confidence };
}

const valueKeyOf = (c: Candidate) => (c.asserted_absent ? "absent" : JSON.stringify(c.value));

export function compare(a: Candidate, b: Candidate): number {
  return compareEvidence({ ...a, valueKey: valueKeyOf(a) }, { ...b, valueKey: valueKeyOf(b) });
}
