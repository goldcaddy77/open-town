// Corrections from someone who has seen the house. A `seen` claim outranks the town's record, so a
// house the town has not caught up with shows what a person saw, with who and when. Nothing is
// edited: when a newer town record agrees, the correction is retired (resolve leaves it out and
// says so); when a newer record disagrees, the correction stays and the pair is listed for a person.

import { createHash } from "node:crypto";
import { type Confidence, type Method, methodStrength } from "@opentown/contracts";
import { stableStringify } from "../db/intervals";
import { newestDate } from "../true-date";
import { pick } from "./pick";
import { SEEDER_ESTIMATES } from "./seeders";

export interface ReviewClaim {
  id: string;
  entity_id: string;
  key: string;
  value: unknown;
  method: string;
  as_of: string | null;
  /**
   * The day the source last edited this record. It is not the day the fact was true, so it never dates
   * the fact; it only tells the review that the record changed after a visit.
   */
  edited_on?: string | null;
  /** The pack that carries the claim; the town's own records come from other packs. */
  pack: string;
  /** The kind of that pack, when known: corrections and contributions are never the town's record. */
  pack_kind?: string;
  confidence?: string;
  precedence?: number;
  /** The database's `claims.value_hash` for this claim, when read from there. */
  value_hash?: string | null;
  /** The incarnation of the entity the claim belongs to; defaults to the entity itself. */
  incarnation?: string | null;
  /**
   * On a `seen` claim: the hash (see `valueHash`) of the value the person was correcting. A newer
   * town record that still carries that value is the old record again, not news.
   */
  base_value_hash?: string | null;
  /** The source the claim is credited to: a source named as the owner's own word is never reviewed away. */
  source_key?: string | null;
  /** Where the claim was made, in metres; a record anchored far from it describes something else. */
  anchor?: { x: number; y: number } | null;
}

/** A person's choice of which claim shows for one key on one incarnation. */
export interface ResolutionPin {
  entity_id: string;
  key: string;
  claim_id: string;
  incarnation?: string | null;
}

export interface ReviewOptions {
  resolution_pins?: ResolutionPin[];
  /** Sources whose corrections are the owner's own word: they stay until the owner changes them. */
  spoken_sources?: ReadonlySet<string>;
  /** A record anchored farther than this from the correction is not about the same thing (metres). */
  anchor_tolerance_m?: number;
}

/**
 * The hash of a value's canonical JSON text (object keys sorted), as `opentown_value_hash` computes it
 * for scalars: the number 2 and the text "2" hash differently, as they do in the database. Rows read
 * from the database carry their own `value_hash`, which is preferred; this is the fallback for values
 * that never touched it.
 */
export function valueHash(v: unknown): string {
  return createHash("sha256").update(stableStringify(v)).digest("hex");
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
  /** The town's new value is neither what was seen nor what it replaced. */
  third_value: boolean;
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

/**
 * The method a claim is weighed by. A correction the owner speaks keeps its method and is set by hand
 * (see `isSpoken`); a correction from anyone else, in a corrections or contribution pack, is weighed as
 * `seen` whatever stronger word it carries. Every other claim is weighed as it is.
 */
export function weighedMethod(method: Method, packKind: string | undefined, spoken: boolean): Method {
  if (spoken || !(packKind && NOT_TOWN_KINDS.has(packKind))) return method;
  return methodStrength(method) < methodStrength("seen") ? "seen" : method;
}

/** A claim from a source named as the owner's own word. */
export const isSpoken = (sourceKey: string | null | undefined, spoken: ReadonlySet<string>): boolean =>
  !!sourceKey && spoken.has(sourceKey);

/** Packs whose claims are guesses, never a town's record. */
const NOT_A_RECORD = new Set([SEEDER_ESTIMATES]);
/** Packs that carry people's corrections and contributions, not what the town recorded. */
const NOT_TOWN_KINDS = new Set(["corrections", "contribution"]);

/**
 * For each `seen` claim, the town's own record is what wins among the claims that are not seen,
 * estimated or photo-observed, on the same value. When that record is dated after the day it was
 * seen, it decides: agreeing retires the correction, otherwise it is a conflict. A record with neither
 * a date of its own nor a source edit day cannot be told from the stale one, so it never retires or contests anything. Judging by
 * the record that actually wins means retiring never lets a weaker newer claim bring back an older one.
 */
export function reviewCorrections(claims: ReviewClaim[], opts: ReviewOptions = {}): CorrectionReview {
  const pins = new Set((opts.resolution_pins ?? []).map((p) => p.claim_id));
  const tol = opts.anchor_tolerance_m ?? 25;
  const scope = (c: ReviewClaim) => `${c.entity_id}\u0000${c.incarnation ?? c.entity_id}\u0000${c.key}`;
  const records = new Map<string, ReviewClaim[]>();
  const seen: ReviewClaim[] = [];
  for (const c of claims) {
    if (c.method === "seen") seen.push(c);
    else if (
      !NOT_A_RECORD.has(c.pack) &&
      !(c.pack_kind && NOT_TOWN_KINDS.has(c.pack_kind)) &&
      c.method !== "estimated" &&
      c.method !== "observed_photo"
    ) {
      const k = scope(c);
      const list = records.get(k);
      if (list) list.push(c);
      else records.set(k, [c]);
    }
  }
  const out: CorrectionReview = { retired: [], conflicts: [] };
  for (const s of seen.sort((a, b) => a.id.localeCompare(b.id))) {
    if (!s.as_of) continue;
    // The owner spoke it: it stays until the owner changes it.
    if (isSpoken(s.source_key, opts.spoken_sources ?? new Set())) continue;
    // A person pinned this very correction: they have decided, so the town's record does not review it.
    if (pins.has(s.id)) continue;
    const list = records
      .get(scope(s))
      ?.filter(
        (r) => !(s.anchor && r.anchor) || Math.hypot(s.anchor.x - r.anchor.x, s.anchor.y - r.anchor.y) <= tol,
      );
    if (!list?.length) continue;
    const won = pick(
      list.map((r) => ({
        ...r,
        pinned: pins.has(r.id),
        incarnation: r.incarnation ?? r.entity_id,
        method: r.method as Method,
        confidence: (r.confidence ?? "medium") as Confidence,
        precedence: r.precedence ?? 0,
        source_key: null,
      })),
      { incarnation: s.incarnation ?? s.entity_id },
    );
    // The record changed on the later of the day it says it was true and the day its source edited it.
    const latest = won ? newestDate([won.as_of, won.edited_on]) : null;
    if (!won || !latest || latest <= s.as_of) continue;
    if (sameValue(won.value, s.value))
      out.retired.push({
        correction_id: s.id,
        entity_id: s.entity_id,
        key: s.key,
        value: s.value,
        seen_on: s.as_of,
        record_id: won.id,
        record_as_of: latest,
        note: `Retired: the town's record of ${latest} now agrees with what was seen on ${s.as_of}.`,
      });
    else if (
      s.base_value_hash &&
      (list.find((r) => r.id === won.id)?.value_hash ?? valueHash(won.value)) === s.base_value_hash
    )
      continue; // the town re-dated the very value that was corrected: nothing new to retire or contest
    else
      out.conflicts.push({
        correction_id: s.id,
        entity_id: s.entity_id,
        key: s.key,
        value: s.value,
        seen_on: s.as_of,
        record_id: won.id,
        record_value: won.value,
        record_as_of: latest,
        third_value: !!s.base_value_hash,
      });
  }
  return out;
}
