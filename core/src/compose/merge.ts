// The pure merge of part claims: entry maps from several sources become one part per entry key.
// Order of strength: rung (own confirmed, plan confirmed, own recorded, plan recorded, own guess,
// plan guess, estimator), then method rank, pack precedence, newest `as_of`, then the value and id,
// so the result never depends on input order.
import {
  type Confidence,
  type Method,
  mergePatches,
  methodRank,
  type Part,
  type PartialPart,
} from "@opentown/contracts";

export type Origin = "own" | "plan" | "estimator";
export type Tier = 0 | 1 | 2;

const CONFIRMED: readonly Method[] = ["surveyed", "measured", "observed_photo", "seen"];
const RECORDED: readonly Method[] = ["recorded", "reported"];

/** 0 confirmed, 1 recorded, 2 guess. */
export const tierOf = (m: Method): Tier => (CONFIRMED.includes(m) ? 0 : RECORDED.includes(m) ? 1 : 2);

export interface PartsClaimIn {
  id: string;
  /** Entry key to a patch, `null` ("not there"), or `{ agrees }` ("checked here"). */
  value: Record<string, unknown>;
  method: Method;
  confidence: Confidence;
  precedence: number;
  as_of: string | null;
  source_key: string | null;
  origin: Origin;
  /** A plan's claims are capped at this tier (the weaker of the reference's and the mirror's). */
  cap?: Tier;
}

export interface MergedPart {
  key: string;
  part: Part;
  /** [method, confidence, source, origin, placement method when weaker]. */
  p: [Method, Confidence, string | null, "own" | "plan", Method?];
}

export interface MergeIssue {
  code: "conflict" | "invalid_part";
  key: string;
  message: string;
}

export interface MergeResult {
  parts: MergedPart[];
  /** Entry keys whose merged result is "not there". */
  removed: string[];
  /** Entry keys with an `agrees` claim, with the hash it names. */
  checked: Record<string, string[]>;
  issues: MergeIssue[];
}

/** The rung, 1 (strongest) to 7. The estimator is always last. */
export function rung(c: Pick<PartsClaimIn, "method" | "origin" | "cap">): number {
  if (c.origin === "estimator") return 7;
  let tier = tierOf(c.method);
  if (c.origin === "plan" && c.cap !== undefined && c.cap > tier) tier = c.cap;
  return tier * 2 + (c.origin === "plan" ? 2 : 1);
}

const json = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? sortKeys(x) : x));
const sortKeys = (o: object) =>
  Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

interface Entry {
  claim: PartsClaimIn;
  patch: PartialPart | null;
  rung: number;
}

function compare(a: Entry, b: Entry): number {
  if (a.rung !== b.rung) return a.rung - b.rung;
  const m = methodRank(a.claim.method) - methodRank(b.claim.method);
  if (m) return m;
  if (a.claim.precedence !== b.claim.precedence) return b.claim.precedence - a.claim.precedence;
  if (a.claim.as_of !== b.claim.as_of) {
    if (!a.claim.as_of) return 1;
    if (!b.claim.as_of) return -1;
    return a.claim.as_of < b.claim.as_of ? 1 : -1;
  }
  const va = json(a.patch);
  const vb = json(b.patch);
  if (va !== vb) return va < vb ? -1 : 1;
  return a.claim.id < b.claim.id ? -1 : a.claim.id > b.claim.id ? 1 : 0;
}

const tied = (a: Entry, b: Entry) =>
  a.rung === b.rung &&
  methodRank(a.claim.method) === methodRank(b.claim.method) &&
  a.claim.precedence === b.claim.precedence;

const isAgrees = (v: unknown): v is { agrees: string } =>
  !!v && typeof v === "object" && "agrees" in v && typeof (v as { agrees: unknown }).agrees === "string";

const PLACE = ["u", "v", "w", "h"] as const;

/** Fields the strongest tied claims set to different values (a null counts as the field "kind"). */
function disagreements(top: Entry[]): string[] {
  const out = new Set<string>();
  const nulls = top.filter((e) => e.patch === null).length;
  if (nulls && nulls < top.length) out.add("(present)");
  const patches = top.filter((e) => e.patch !== null).map((e) => e.patch as Record<string, unknown>);
  const keys = new Set(patches.flatMap((p) => Object.keys(p)));
  for (const k of keys) {
    const seen = new Set(patches.filter((p) => p[k] !== undefined).map((p) => json(p[k])));
    if (seen.size > 1) out.add(k);
  }
  return [...out].sort();
}

export function mergeParts(claims: readonly PartsClaimIn[]): MergeResult {
  const byKey = new Map<string, Entry[]>();
  const checked: Record<string, string[]> = {};
  for (const claim of claims) {
    const r = rung(claim);
    for (const [key, v] of Object.entries(claim.value)) {
      if (isAgrees(v)) {
        (checked[key] ??= []).push(v.agrees);
        continue;
      }
      let list = byKey.get(key);
      if (!list) byKey.set(key, (list = []));
      list.push({ claim, patch: v as PartialPart | null, rung: r });
    }
  }
  for (const k of Object.keys(checked)) checked[k]!.sort();

  const parts: MergedPart[] = [];
  const removed: string[] = [];
  const issues: MergeIssue[] = [];

  for (const key of [...byKey.keys()].sort()) {
    const sorted = byKey.get(key)!.sort(compare);
    const top = sorted.filter((e) => tied(e, sorted[0]!));
    const bad = top.length > 1 ? disagreements(top) : [];
    if (bad.length)
      issues.push({
        code: "conflict",
        key,
        message: `equally strong claims disagree on ${bad.join(", ")}`,
      });

    if (sorted[0]!.patch === null) {
      removed.push(key);
      continue;
    }
    // The claims that count: down to the first null or change of kind.
    const used: Entry[] = [];
    for (const e of sorted) {
      if (e.patch === null || (used[0] && e.patch.kind !== used[0].patch!.kind)) break;
      used.push(e);
    }
    const merged = mergePatches(sorted.map((e) => e.patch));
    if (!merged.part) {
      issues.push({
        code: "invalid_part",
        key,
        message: "error" in merged ? `dropped: ${merged.error}` : "dropped",
      });
      continue;
    }
    const lead = used[0]!.claim;
    const existence = lead.method;
    const placer = used.find((e) => PLACE.some((f) => (e.patch as Record<string, unknown>)[f] !== undefined));
    const placed = placer && placer.claim.method !== existence ? placer.claim.method : undefined;
    const conf: Confidence = bad.length ? "disputed" : lead.confidence;
    const p: MergedPart["p"] = [existence, conf, lead.source_key, lead.origin === "plan" ? "plan" : "own"];
    if (placed) p.push(placed);
    parts.push({ key, part: merged.part, p });
  }
  return { parts, removed, checked, issues };
}
