// The pure rules that keep an older fact from hiding a newer one: what counts as made before a house
// stood, which newer weaker facts put a current one in doubt, and which facts come from one source
// together. No database here; resolve and publish feed these and write what they answer.
import { methodStrength, type TrueDatePrecision } from "@opentown/contracts";
import { type Candidate, compare, pick } from "./pick";

/** Strengths `surveyed` to `recorded`: these are the ones a house's build year can put in doubt. */
const RECORDED_STRENGTH = methodStrength("recorded");

/** The last day of the span a stored date starts: a year or a month counts as its last day. */
export function lastDayOf(asOf: string, precision: TrueDatePrecision = "day"): string {
  const [y, m, d] = asOf.split("-").map(Number) as [number, number | undefined, number | undefined];
  if (precision === "year") return `${y}-12-31`;
  if (precision === "month" || precision === "range") {
    const last = new Date(Date.UTC(y, m ?? 12, 0)).getUTCDate();
    return `${y}-${String(m ?? 12).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
  }
  return `${y}-${String(m ?? 1).padStart(2, "0")}-${String(d ?? 1).padStart(2, "0")}`;
}

/**
 * True when an observation of strength `surveyed` to `recorded` was made wholly before the present
 * house was built: its last day falls before the first day of the build year. A year or a season counts
 * as its last day, so a record of the build year itself is never before.
 */
export function madeBeforeBuilt(
  obs: { method: string; as_of: string | null; precision?: TrueDatePrecision },
  builtYear: number | null,
): boolean {
  if (!obs.as_of || builtYear === null) return false;
  if (methodStrength(obs.method) > RECORDED_STRENGTH) return false;
  return lastDayOf(obs.as_of, obs.precision) < `${builtYear}-01-01`;
}

export interface EraCandidate extends Candidate {
  precision?: TrueDatePrecision;
}

export interface EraVerdict {
  winner: Candidate | null;
  /** The winner was made before the present house and nothing after it exists: it stays, flagged. */
  flagged: boolean;
  /** Candidates left out of the running because they predate the house. */
  ranked_below: string[];
}

/**
 * Weighs the claims on one key once the house's build year is reviewed. An observation made wholly
 * before the house ranks below anything that came after; when it is the only one it stays, flagged.
 * A hand-set claim (pinned) is never moved. Before the build year is reviewed, `reviewed` is false:
 * nothing changes rank and an older winner is only flagged.
 */
export function weighByEra(
  cands: EraCandidate[],
  builtYear: number | null,
  reviewed: boolean,
  scope?: { incarnation: string },
): EraVerdict {
  const old = (c: EraCandidate) => !c.pinned && madeBeforeBuilt(c, builtYear);
  const live = cands.filter((c) => !old(c));
  const pool = reviewed && live.length ? live : cands;
  const winner = pick(pool, scope);
  return {
    winner,
    flagged: !!winner && old(winner as EraCandidate),
    ranked_below: reviewed && live.length ? cands.filter(old).map((c) => c.id) : [],
  };
}

export interface Doubt {
  /** The newer, weaker claim that disagrees with the current value. */
  newer_value: unknown;
  newer_id: string;
  /** Why: a newer weaker claim, or an undated current value whose source value changed since. */
  why: "newer_weaker" | "source_changed";
}

const same = (a: Candidate, b: Candidate) =>
  (a.asserted_absent ? "absent" : JSON.stringify(a.value)) ===
  (b.asserted_absent ? "absent" : JSON.stringify(b.value));

/**
 * `possibly_outdated` with the newer value: a claim weaker than the current winner, dated after it,
 * that says something else; or, when the winner has no date, a weaker claim whose source edit day is
 * later than the winner's (the value changed at the source since). The newest such claim is named.
 */
export function doubtOn(winner: Candidate, others: Candidate[]): Doubt | null {
  const rivals = others
    .filter((o) => o.id !== winner.id && !winner.pinned && !same(o, winner))
    .filter((o) => methodStrength(o.method) > methodStrength(winner.method))
    .map((o) => {
      if (o.as_of && winner.as_of && o.as_of > winner.as_of)
        return { o, why: "newer_weaker" as const, day: o.as_of };
      const edited = o.edited_on ?? null;
      if (!winner.as_of && edited && edited > (winner.edited_on ?? ""))
        return { o, why: "source_changed" as const, day: edited };
      return null;
    })
    .filter((x): x is { o: Candidate; why: Doubt["why"]; day: string } => !!x)
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : compare(a.o, b.o)));
  const top = rivals[0];
  return top ? { newer_value: top.o.value, newer_id: top.o.id, why: top.why } : null;
}

export interface PartClaim extends Candidate {
  /** The part of a whole this claim says (`base`, `eave`, `top`; `street`, `number`). */
  part: string;
}

/**
 * Parts of one whole come from one source together: the strongest source that has every part any
 * source has (else the one with most parts). A source is as strong as its weakest part. Returns the
 * winning claim per part; a part set by hand (pinned) overrides only that part.
 */
export function pickTogether(claims: PartClaim[], scope?: { incarnation: string }): Map<string, Candidate> {
  const parts = [...new Set(claims.map((c) => c.part))].sort();
  const bySource = new Map<string, Map<string, PartClaim[]>>();
  for (const c of claims) {
    if (c.pinned) continue;
    const s = c.source_key ?? "";
    let m = bySource.get(s);
    if (!m) bySource.set(s, (m = new Map()));
    m.set(c.part, [...(m.get(c.part) ?? []), c]);
  }
  const out = new Map<string, Candidate>();
  const ranked = [...bySource]
    .map(([source, m]) => {
      const lead = [...m].map(([part, list]) => [part, pick(list, scope)!] as const);
      const weakest = [...lead]
        .map(([, w]) => w)
        .sort(compare)
        .at(-1)!;
      return { source, lead, weakest };
    })
    .sort(
      (a, b) =>
        b.lead.length - a.lead.length || compare(a.weakest, b.weakest) || (a.source < b.source ? -1 : 1),
    );
  const best = ranked[0];
  if (best) for (const [part, w] of best.lead) out.set(part, w);
  for (const part of parts) {
    const hand = pick(
      claims.filter((c) => c.part === part && c.pinned),
      scope,
    );
    if (hand) out.set(part, hand);
  }
  return out;
}

/** A roof below its eave is never published: the eave is the lowest the top can be. */
export const roofAboveEave = (eaveM: number | null, topM: number | null): boolean =>
  eaveM === null || topM === null || topM >= eaveM;
