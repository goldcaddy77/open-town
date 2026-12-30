// Stage 3: credit only the delta. Each incoming (key, value) is weighed against the claim that wins
// today, using the same `pick()` and `sameValue()` the rest of the system uses. The same value, or a
// claim that does not strictly outrank the winner, writes nothing and takes no credit from whoever
// said it first. Only a key nobody has claimed, or a claim that strictly outranks the winner, is kept.
import { METHODS, methodRank } from "@opentown/contracts";
import { sameValue } from "../resolve/corrections";
import { type Candidate, pick } from "../resolve/pick";
import type { ExistingClaim, FieldDrop, IncomingAttr } from "./types";

export type FieldVerdict =
  | { verdict: "insert"; as: "net_new" | "refinement" }
  | { verdict: "drop"; reason: FieldDrop["reason"] };

/** An unknown method (a pack saying something outside the vocabulary) ranks weakest, never strongest. */
const safeRank = (m: IncomingAttr["method"]): number => {
  const r = methodRank(m);
  return r < 0 ? METHODS.length : r;
};

/** Negative when `a` is the stronger claim by (method, precedence, as_of); zero when equally strong. */
export function rankCmp(
  a: { method: IncomingAttr["method"]; precedence: number; as_of: string | null },
  b: { method: IncomingAttr["method"]; precedence: number; as_of: string | null },
): number {
  const m = safeRank(a.method) - safeRank(b.method);
  if (m) return m;
  if (a.precedence !== b.precedence) return b.precedence - a.precedence;
  if (a.as_of === b.as_of) return 0;
  if (!a.as_of) return 1;
  if (!b.as_of) return -1;
  return a.as_of < b.as_of ? 1 : -1;
}

/** Weigh one incoming field against the claims already on one entity incarnation. */
export function judgeField(
  entityId: string,
  key: string,
  inc: IncomingAttr,
  existing: ExistingClaim[],
): FieldVerdict {
  const onKey = existing.filter((c) => c.key === key);
  if (!onKey.length) return { verdict: "insert", as: "net_new" };
  const toCand = (c: ExistingClaim): Candidate & { incarnation: string } => ({
    id: c.id,
    value: c.value,
    method: c.method,
    confidence: "medium",
    precedence: c.precedence,
    as_of: c.as_of,
    source_key: null,
    pinned: c.pinned,
    incarnation: entityId,
  });
  const cands = onKey.map(toCand);
  const win = pick(cands, { incarnation: entityId })!;
  if (sameValue(win.value, inc.value)) return { verdict: "drop", reason: "identical" };
  if (win.pinned) return { verdict: "drop", reason: "pinned" };
  const c = rankCmp(inc, win);
  if (c === 0) return { verdict: "drop", reason: "equal_rank_conflict" };
  if (c > 0) return { verdict: "drop", reason: "lower_rank" };
  const probe: Candidate & { incarnation: string } = {
    id: "\uffff-incoming",
    value: inc.value,
    method: inc.method,
    confidence: "medium",
    precedence: inc.precedence,
    as_of: inc.as_of,
    source_key: null,
    incarnation: entityId,
  };
  const after = pick([...cands, probe], { incarnation: entityId })!;
  return after.id === probe.id
    ? { verdict: "insert", as: "refinement" }
    : { verdict: "drop", reason: "lower_rank" };
}

export interface FeatureOutcome {
  /** What happened to the feature as a whole. */
  outcome: "net_new" | "refinement" | "duplicate" | "trample_attempt";
  inserted: { key: string; as: "net_new" | "refinement" }[];
  dropped: { key: string; reason: FieldDrop["reason"] }[];
  /** Fields that tried to replace a stronger or pinned claim, whatever else the feature added. */
  trample_attempts: number;
}

/** A feature matched to an existing entity: which of its fields are kept, and what that makes it. */
export function judgeFeature(
  entityId: string,
  attrs: Record<string, IncomingAttr>,
  existing: ExistingClaim[],
): FeatureOutcome {
  const inserted: FeatureOutcome["inserted"] = [];
  const dropped: FeatureOutcome["dropped"] = [];
  for (const key of Object.keys(attrs).sort()) {
    const v = judgeField(entityId, key, attrs[key]!, existing);
    if (v.verdict === "insert") inserted.push({ key, as: v.as });
    else dropped.push({ key, reason: v.reason });
  }
  const outcome = inserted.length
    ? "refinement"
    : dropped.some((d) => d.reason !== "identical")
      ? "trample_attempt"
      : "duplicate";
  const trample_attempts = dropped.filter((d) => d.reason !== "identical").length;
  return { outcome, inserted, dropped, trample_attempts };
}
