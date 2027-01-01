// The pure merge of part claims: entry maps from several sources become one part per entry key.
// Order of strength: rung (own confirmed, plan confirmed, own recorded, plan recorded, own guess,
// plan guess, estimator), then the one order (strength, dated before undated, newest `as_of`, pack precedence), then the value and id,
// so the result never depends on input order.
import {
  type Confidence,
  type Method,
  mergePatches,
  methodRank,
  methodStrength,
  type Part,
  type PartialPart,
  Placement,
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
  /** The day of the leading claim, kept only when it says how the part was checked (a photo or a visit). */
  as_of?: string;
}

export interface MergeIssue {
  code: "conflict" | "invalid_part";
  key: string;
  message: string;
  /** A dropped part that a confirmed claim (`surveyed`, `measured`, `observed_photo`, `seen`) describes. */
  confirmed?: boolean;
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
  const m = methodStrength(a.claim.method) - methodStrength(b.claim.method);
  if (m) return m;
  if (a.claim.as_of !== b.claim.as_of) {
    if (!a.claim.as_of) return 1;
    if (!b.claim.as_of) return -1;
    return a.claim.as_of < b.claim.as_of ? 1 : -1;
  }
  if (a.claim.precedence !== b.claim.precedence) return b.claim.precedence - a.claim.precedence;
  const va = json(a.patch);
  const vb = json(b.patch);
  if (va !== vb) return va < vb ? -1 : 1;
  return a.claim.id < b.claim.id ? -1 : a.claim.id > b.claim.id ? 1 : 0;
}

const tied = (a: Entry, b: Entry) =>
  a.rung === b.rung &&
  methodStrength(a.claim.method) === methodStrength(b.claim.method) &&
  a.claim.as_of === b.claim.as_of &&
  a.claim.precedence === b.claim.precedence;

const isPlain = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

const isAgrees = (v: unknown): v is { agrees: string } => {
  if (!isPlain(v)) return false;
  const keys = Object.keys(v);
  return keys.length === 1 && keys[0] === "agrees" && typeof v.agrees === "string" && v.agrees !== "";
};

const PLACE = ["u", "v", "w", "h"] as const;

/** The patch with the entry's key as its `id`, and the kind a placement-only patch borrows. `null` when the id disagrees. */
function withId(patch: PartialPart, key: string, kind: string | undefined): PartialPart | null {
  const p = patch as Record<string, unknown>;
  if (p.id !== undefined && p.id !== key) return null;
  return { ...p, id: key, ...(p.kind === undefined && kind ? { kind } : {}) } as PartialPart;
}

/**
 * One entry's ranked patches (strongest first) with the id from its key and the kind a placement-only patch
 * borrows, as `mergeParts` reads them. `null` when a patch in the leading run names another id or holds a
 * kindless patch that is more than placement.
 */
export function normalizeEntry(
  patches: readonly (PartialPart | Record<string, unknown> | null)[],
  key: string,
): (PartialPart | null)[] | null {
  let kind: string | undefined;
  for (const p of patches) {
    if (p === null) break;
    if ((p as Record<string, unknown>).kind !== undefined) {
      kind = (p as Record<string, unknown>).kind as string;
      break;
    }
  }
  const out: (PartialPart | null)[] = [];
  let lead: string | undefined;
  for (const p of patches) {
    if (p === null) {
      out.push(null);
      break;
    }
    const raw = p as Record<string, unknown>;
    if (raw.kind === undefined && !Placement.safeParse(raw).success) return null;
    if (lead !== undefined && ((raw.kind as string | undefined) ?? kind) !== lead) break;
    const next = withId(p as PartialPart, key, kind);
    if (!next) return null;
    lead = next.kind;
    out.push(next);
  }
  return out;
}

/** The method a claim counts as for provenance: a capped plan claim shows the weaker of its method and its cap. */
function effectiveMethod(c: Pick<PartsClaimIn, "method" | "origin" | "cap">): Method {
  if (c.origin === "plan" && c.cap !== undefined && c.cap > tierOf(c.method))
    return c.cap === 1 ? "recorded" : "estimated";
  return c.method;
}

/** Fields the strongest tied claims set to different values ("(present)" when some say null and some a patch). */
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

/** Per field: the strongest tied claims that set it must agree, however far down the field is set. */
function fieldDisagreements(used: Entry[]): string[] {
  const out: string[] = [];
  const keys = new Set(used.flatMap((e) => Object.keys(e.patch as object)));
  for (const k of keys) {
    const setting = used.filter((e) => (e.patch as Record<string, unknown>)[k] !== undefined);
    const first = setting[0];
    if (!first) continue;
    const seen = new Set(
      setting.filter((e) => tied(e, first)).map((e) => json((e.patch as Record<string, unknown>)[k])),
    );
    if (seen.size > 1) out.push(k);
  }
  return out;
}

export function mergeParts(claims: readonly PartsClaimIn[]): MergeResult {
  const byKey = new Map<string, Entry[]>();
  const agrees = new Map<string, string[]>();
  const issues: MergeIssue[] = [];
  for (const claim of claims) {
    const r = rung(claim);
    for (const [key, v] of Object.entries(claim.value)) {
      if (isAgrees(v)) {
        let hashes = agrees.get(key);
        if (!hashes) agrees.set(key, (hashes = []));
        hashes.push(v.agrees);
        continue;
      }
      if (v !== null && !isPlain(v)) {
        issues.push({
          code: "invalid_part",
          key,
          message: "dropped: entry is not a patch or null",
          ...(r <= 2 ? { confirmed: true } : {}),
        });
        continue;
      }
      let list = byKey.get(key);
      if (!list) byKey.set(key, (list = []));
      list.push({ claim, patch: v as PartialPart | null, rung: r });
    }
  }
  const checked: Record<string, string[]> = {};
  for (const k of [...agrees.keys()].sort()) checked[k] = agrees.get(k)!.sort();

  const parts: MergedPart[] = [];
  const removed: string[] = [];

  for (const key of [...byKey.keys()].sort()) {
    const sorted = byKey.get(key)!.sort(compare);
    const confirmed = sorted.some((e) => e.rung <= 2);
    const drop = (message: string) =>
      issues.push({ code: "invalid_part", key, message, ...(confirmed ? { confirmed: true } : {}) });
    // The id is the entry's key; a placement with no kind takes the strongest kind given for the entry.
    let kind: string | undefined;
    for (const e of sorted) {
      if (e.patch === null) break;
      if (e.patch.kind !== undefined) {
        kind = e.patch.kind;
        break;
      }
    }
    // Only the claims that count are checked: down to the first null or change of kind, as `used` below.
    let bad1: string | undefined;
    let leadKind: string | undefined;
    for (const e of sorted) {
      if (e.patch === null) break;
      const raw = e.patch as Record<string, unknown>;
      if (raw.kind === undefined && !Placement.safeParse(raw).success) {
        bad1 ??= `dropped: a patch with no kind holds more than placement (u, v, w, h)`;
        break;
      }
      const own = (raw.kind as string | undefined) ?? kind;
      if (leadKind !== undefined && own !== leadKind) break;
      const next = withId(e.patch, key, kind);
      if (!next) {
        bad1 ??= `dropped: id ${String(raw.id)} differs from its key ${key}`;
        break;
      }
      leadKind = next.kind;
      e.patch = next;
    }
    if (bad1 !== undefined) {
      drop(bad1);
      continue;
    }
    const top = sorted.filter((e) => tied(e, sorted[0]!));
    // The claims that count: down to the first null or change of kind.
    const used: Entry[] = [];
    for (const e of sorted) {
      if (e.patch === null || (used[0] && e.patch.kind !== used[0].patch!.kind)) break;
      used.push(e);
    }
    const bad = [
      ...new Set([...(top.length > 1 ? disagreements(top) : []), ...fieldDisagreements(used)]),
    ].sort();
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
    if (kind === undefined) {
      drop("dropped: no claim for this entry gives its kind");
      continue;
    }
    const merged = mergePatches(sorted.map((e) => e.patch));
    if (!merged.part) {
      drop("error" in merged ? `dropped: ${merged.error}` : "dropped");
      continue;
    }
    const lead = used[0]!.claim;
    const existence = effectiveMethod(lead);
    // Placement: the weakest method among the claims that set each of u, v, w, h on the merged part.
    let weakest: Method | undefined;
    for (const f of PLACE) {
      if ((merged.part as Record<string, unknown>)[f] === undefined) continue;
      const winner = used.find((e) => (e.patch as Record<string, unknown>)[f] !== undefined);
      if (!winner) continue;
      const m = effectiveMethod(winner.claim);
      if (!weakest || methodStrength(m) > methodStrength(weakest)) weakest = m;
    }
    const placed = weakest && methodStrength(weakest) > methodStrength(existence) ? weakest : undefined;
    const conf: Confidence = bad.length ? "disputed" : lead.confidence;
    const p: MergedPart["p"] = [existence, conf, lead.source_key, lead.origin === "plan" ? "plan" : "own"];
    if (placed) p.push(placed);
    const dated = lead.as_of && (existence === "observed_photo" || existence === "seen");
    parts.push({ key, part: merged.part, p, ...(dated ? { as_of: lead.as_of! } : {}) });
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  issues.sort((a, b) => cmp(a.key, b.key) || cmp(a.code, b.code) || cmp(a.message, b.message));
  return { parts, removed, checked, issues };
}
