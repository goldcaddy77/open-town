// Corrections from someone who has seen the house. A `seen` claim outranks the town's record, so a
// house the town has not caught up with shows what a person saw, with who and when. Nothing is
// edited: when a newer town record agrees, the correction is retired (resolve leaves it out and
// says so); when a newer record disagrees, the correction stays and the pair is listed for a person.

export interface ReviewClaim {
  id: string;
  entity_id: string;
  key: string;
  value: unknown;
  method: string;
  as_of: string | null;
  /** The pack that carries the claim; the town's own records come from other packs. */
  pack: string;
}

export interface Retired {
  correction_id: string;
  entity_id: string;
  key: string;
  value: unknown;
  seen_on: string;
  record_id: string;
  record_as_of: string;
  note: string;
}

export interface Conflict {
  correction_id: string;
  entity_id: string;
  key: string;
  value: unknown;
  seen_on: string;
  record_id: string;
  record_value: unknown;
  record_as_of: string;
}

export interface CorrectionReview {
  retired: Retired[];
  conflicts: Conflict[];
}

/** The same value, allowing for how towns write it: case, spacing, and numbers as text. */
export function sameValue(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) =>
    typeof v === "string" ? v.trim().replace(/\s+/g, " ").toUpperCase() : (v as unknown);
  const [x, y] = [norm(a), norm(b)];
  if (typeof x === "string" && typeof y === "number") return x === String(y);
  if (typeof x === "number" && typeof y === "string") return String(x) === y;
  return JSON.stringify(x) === JSON.stringify(y);
}

/** Packs whose claims are guesses, never a town's record. */
const NOT_A_RECORD = new Set(["core-estimates"]);

/**
 * For each `seen` claim, the town's records on the same value that are dated after the day it was
 * seen. Of those, the newest date decides: any record that day agreeing retires the correction;
 * otherwise it is a conflict. A record without a date cannot be told from the stale one, so it
 * never retires or contests anything.
 */
export function reviewCorrections(claims: ReviewClaim[]): CorrectionReview {
  const records = new Map<string, ReviewClaim[]>();
  const seen: ReviewClaim[] = [];
  for (const c of claims) {
    if (c.method === "seen") seen.push(c);
    else if (c.as_of && !NOT_A_RECORD.has(c.pack) && c.method !== "estimated") {
      const k = `${c.entity_id}\u0000${c.key}`;
      const list = records.get(k);
      if (list) list.push(c);
      else records.set(k, [c]);
    }
  }
  const out: CorrectionReview = { retired: [], conflicts: [] };
  for (const s of seen.sort((a, b) => a.id.localeCompare(b.id))) {
    if (!s.as_of) continue;
    const newer = (records.get(`${s.entity_id}\u0000${s.key}`) ?? []).filter((r) => r.as_of! > s.as_of!);
    if (!newer.length) continue;
    const latest = newer.reduce((m, r) => (r.as_of! > m ? r.as_of! : m), "");
    const today = newer.filter((r) => r.as_of === latest).sort((a, b) => a.id.localeCompare(b.id));
    const agree = today.find((r) => sameValue(r.value, s.value));
    if (agree)
      out.retired.push({
        correction_id: s.id,
        entity_id: s.entity_id,
        key: s.key,
        value: s.value,
        seen_on: s.as_of,
        record_id: agree.id,
        record_as_of: latest,
        note: `Retired: the town's record of ${latest} now agrees with what was seen on ${s.as_of}.`,
      });
    else
      out.conflicts.push({
        correction_id: s.id,
        entity_id: s.entity_id,
        key: s.key,
        value: s.value,
        seen_on: s.as_of,
        record_id: today[0]!.id,
        record_value: today[0]!.value,
        record_as_of: latest,
      });
  }
  return out;
}
