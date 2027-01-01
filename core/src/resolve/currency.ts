// The pure rules that keep an older fact from hiding a newer one: what counts as made before a house
// stood, which newer weaker facts put a current one in doubt, and which facts come from one source
// together. No database here; resolve and publish feed these and write what they answer.
import { type Method, methodStrength, type TrueDatePrecision } from "@opentown/contracts";
import { sameValue } from "./corrections";
import { type Candidate, compare, pick, type Winner } from "./pick";

/** Strengths `surveyed` to `recorded`: these are the ones a house's build year can put in doubt. */
const RECORDED_STRENGTH = methodStrength("recorded");

/**
 * The last day of the span a stored date starts: a year or a month counts as its last day. A range
 * stores only its first day, so the end must be given (`until`); without it the first day stands.
 */
export function lastDayOf(asOf: string, precision: TrueDatePrecision = "day", until?: string | null): string {
  if (precision === "range" && until) return until;
  const [y, m, d] = asOf.split("-").map(Number) as [number, number | undefined, number | undefined];
  if (precision === "year") return `${y}-12-31`;
  if (precision === "month") {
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
  obs: { method: string; as_of: string | null; precision?: TrueDatePrecision; until?: string | null },
  builtYear: number | null,
): boolean {
  if (!obs.as_of || builtYear === null) return false;
  if (methodStrength(obs.method) > RECORDED_STRENGTH) return false;
  // A season whose end is not known may reach into the build year: it is never called wholly before.
  if (obs.precision === "range" && !obs.until) return false;
  return lastDayOf(obs.as_of, obs.precision, obs.until) < `${builtYear}-01-01`;
}

export interface EraCandidate extends Candidate {
  precision?: TrueDatePrecision;
  until?: string | null;
}

export interface EraVerdict {
  winner: Winner | null;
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
  !!a.asserted_absent === !!b.asserted_absent && (a.asserted_absent || sameValue(a.value, b.value));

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
      // An undated rival whose source changed it after the day the winner is known from.
      const edited = o.as_of ? null : (o.edited_on ?? null);
      const known = winner.as_of ?? winner.edited_on ?? null;
      if (edited && known && edited > known) return { o, why: "source_changed" as const, day: edited };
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
  /** The kind of the pack the claim came in, and the method it was stated with before any correction was weighed as `seen`. */
  pack_kind?: string;
  stated_method?: Method;
}

/**
 * Parts of one whole come from one source together: the strongest source that has every part any
 * source has (else the one with most parts). A source is as strong as its weakest part. Estimates are
 * never a source: the source is chosen among the other claims, and a part it lacks is filled from the
 * estimates (the strongest of them). Returns the winning claim per part; a part set by hand (pinned)
 * overrides only that part. A standing correction (a claim from a corrections pack) is not a source: it replaces
 * only its own part of the chosen set, when its stated method is at least as strong as the claim it replaces.
 */
export function pickTogether(claims: PartClaim[], scope?: { incarnation: string }): Map<string, Winner> {
  if (scope) claims = claims.filter((c) => c.incarnation == null || c.incarnation === scope.incarnation);
  else if (new Set(claims.map((c) => c.incarnation).filter((i) => i != null)).size > 1)
    throw new Error("pickTogether: claims from more than one incarnation; pass the incarnation");
  const parts = [...new Set(claims.map((c) => c.part))].sort();
  // The source is chosen without the standing corrections; they are applied to the chosen set afterwards.
  const chosenFrom = claims.some((c) => !isCorrection(c) && !c.pinned)
    ? claims.filter((c) => !isCorrection(c))
    : claims;
  const bySource = new Map<string, Map<string, PartClaim[]>>();
  const estimates = claims.filter((c) => !c.pinned && c.method === "estimated");
  for (const c of chosenFrom) {
    if (
      c.pinned ||
      (c.method === "estimated" && chosenFrom.some((o) => !o.pinned && o.method !== "estimated"))
    )
      continue;
    // A claim naming no source rests on its pack; with no pack either it stands alone.
    const s = sourceOf(c) ?? `claim:${c.id}`;
    let m = bySource.get(s);
    if (!m) bySource.set(s, (m = new Map()));
    m.set(c.part, [...(m.get(c.part) ?? []), c]);
  }
  const out = new Map<string, Winner>();
  const ranked = [...bySource]
    .map(([source, m]) => {
      const lead = [...m].map(([part, list]) => [part, pick(list)!] as const);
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
    if (!out.has(part)) {
      const est = pick(estimates.filter((c) => c.part === part));
      if (est) out.set(part, est);
    }
    const hand = pick(
      claims.filter((c) => c.part === part && c.pinned),
      scope,
    );
    if (hand) out.set(part, hand);
  }
  // A standing correction replaces only its own part, when its stated method is at least as strong as the claim it
  // replaces (between equals, not older than it), or when no source gave that part.
  for (const part of parts) {
    const w = out.get(part);
    if (w?.pinned) continue;
    const fixes = claims.filter((c) => {
      if (c.part !== part || !isCorrection(c)) return false;
      const stated = c.stated_method ?? c.method;
      if (!w) return true;
      const diff = methodStrength(stated) - methodStrength(w.method);
      // Between equals a dated claim is not replaced by an undated or an older one.
      return diff < 0 || (diff === 0 && (!w.as_of || (!!c.as_of && c.as_of >= w.as_of)));
    });
    const fix = pick(fixes);
    if (fix && fix.id !== w?.id) out.set(part, fix);
  }
  return out;
}

export const isCorrection = (c: PartClaim) => c.pack_kind === "corrections" && !c.pinned;

/** A roof below its eave is never published: the eave is the lowest the top can be. */
export const roofAboveEave = (eaveM: number | null, topM: number | null): boolean =>
  eaveM === null || topM === null || topM >= eaveM;

/** Keys whose parts come from one source together: the strongest source that has every part any has. */
export const SOURCE_GROUPS: Record<string, string[]> = {
  height: ["height.base_elevation_m", "height.eave_elevation_m", "height.top_elevation_m"],
  address: ["address.street", "address.number", "address.number_label", "address.label"],
};

/** A word or direction that only means something beside the value it follows: kept unless its own source says another value for it. */
export const FOLLOWS: Record<string, string> = {
  "wall.color_word": "wall.color",
  "wall.siding_word": "wall.material",
  "roof.ridge_bearing_deg": "roof.form",
};

/**
 * True when a follower's own source (with no source, its own pack) gives a standing value for the followed key
 * that says something else than the winner. A source that gives none contradicts nothing.
 */
export function contradicted(
  follower: Candidate,
  primaryWinner: Candidate,
  primaryClaims: Candidate[],
): boolean {
  const src = sourceOf(follower);
  if (!src) return false;
  const own = pick(
    primaryClaims.filter((c) => sourceOf(c) === src && c.incarnation === follower.incarnation),
  );
  if (!own || own.asserted_absent) return false;
  return !sameValue(own.value, primaryWinner.value);
}

/** The source a claim rests on, or null when it names none. */
export const sourceOf = (c: Candidate): string | null =>
  c.source_key ?? c.source_id ?? (c.pack ? `pack:${c.pack}` : null);
