// Weighs every claim of a town into one winner per (entity, key): the one evidence order, then the rules that
// keep an old fact from hiding a newer one (`currency.ts`), and the parts of one whole that come from one source.
// Pure: rows in, winners and their doubt flags out.
import type { Method, TrueDatePrecision } from "@opentown/contracts";
import {
  contradicted,
  doubtOn,
  FOLLOWS,
  isCorrection,
  madeBeforeBuilt,
  type PartClaim,
  pickTogether,
  roofAboveEave,
  SOURCE_GROUPS,
  sourceOf,
  weighByEra,
} from "./currency";
import { type EntriesWinner, mergeEntries } from "./entries";
import { type Candidate, pick, type Winner } from "./pick";

export interface WeighRow extends Candidate {
  entity_id: string;
  key: string;
  /** How much of a span the fact's date stands for (a year, a month); day when the layer says nothing. */
  precision?: TrueDatePrecision;
  /** The owner's own word: set by hand. */
  spoken?: boolean;
  /** The kind of the pack the claim came in (`corrections`, `contribution`, ...). */
  pack_kind?: string;
  /** The method the claim was stored with, before a correction was weighed as `seen`. */
  stated_method?: Method;
}

export interface WeighRules {
  /** Houses named as reviewed: their pre-build facts may rank below later ones. `"*"` names every house. */
  reviewed?: (entityId: string) => boolean;
}

const BUILT = "built.year";
const OUTBUILDING = "structure.kind";
const TOP = "height.top_elevation_m";
const EAVE = "height.eave_elevation_m";

const num = (w: Winner | EntriesWinner | undefined): number | null =>
  w && !w.asserted_absent && typeof w.value === "number" ? w.value : null;

export function weighAll(
  rows: WeighRow[],
  pins: ReadonlyMap<string, string>,
  byEntry: ReadonlySet<string> = new Set(),
  rules: WeighRules = {},
): Map<string, Map<string, Winner | EntriesWinner>> {
  const groups = new Map<string, WeighRow[]>();
  for (const r of rows) {
    const g = `${r.entity_id}\u0000${r.key}`;
    let list = groups.get(g);
    if (!list) groups.set(g, (list = []));
    list.push({ ...r, pinned: r.spoken || pins.get(g) === r.id });
  }
  const entityOf = (g: string) => g.split("\u0000")[0]!;
  // The year the present house was built, and whether the thing is an outbuilding, read first.
  const builtYear = new Map<string, number>();
  const outbuildings = new Set<string>();
  for (const [g, list] of groups) {
    if (g.endsWith(`\u0000${BUILT}`)) {
      const v = num(pick(list) ?? undefined);
      if (v !== null && Number.isInteger(v)) builtYear.set(entityOf(g), v);
    } else if (g.endsWith(`\u0000${OUTBUILDING}`) && pick(list)?.value === "outbuilding")
      outbuildings.add(entityOf(g));
  }
  const out = new Map<string, Map<string, Winner | EntriesWinner>>();
  const byEntity = new Map<string, Map<string, WeighRow[]>>();
  for (const [g, list] of groups) {
    const [entity, key] = g.split("\u0000") as [string, string];
    let m = byEntity.get(entity);
    if (!m) byEntity.set(entity, (m = new Map()));
    m.set(key, list);
  }
  for (const [entity, keys] of byEntity) {
    const built = outbuildings.has(entity) ? null : (builtYear.get(entity) ?? null);
    const reviewed = rules.reviewed?.(entity) ?? false;
    const won = new Map<string, Winner | EntriesWinner>();
    const grouped = new Set(Object.values(SOURCE_GROUPS).flat());
    const era = (key: string, list: WeighRow[]) =>
      key === BUILT || byEntry.has(key) ? null : weighByEra(list, built, reviewed);
    for (const [key, list] of keys) {
      if (byEntry.has(key)) {
        const w = mergeEntries(list) ?? pick(list)!;
        won.set(key, w);
        continue;
      }
      if (grouped.has(key)) continue;
      const v = era(key, list);
      const w = v ? v.winner! : pick(list)!;
      won.set(key, withDoubt(w, list, v?.flagged ? built : null));
    }
    // The parts of one whole come from one source together.
    for (const parts of Object.values(SOURCE_GROUPS)) {
      const claims: PartClaim[] = [];
      for (const key of parts) for (const c of keys.get(key) ?? []) claims.push({ ...c, part: key });
      if (!claims.length) continue;
      const chosen = pickTogether(reviewed ? afterBuilt(claims, built) : claims);
      for (const [key, w] of chosen) {
        const list = keys.get(key)!;
        const old = !w.pinned && madeBeforeBuilt(w, built);
        won.set(key, withDoubt(w, list, old ? built : null));
      }
    }
    // A word or direction that follows a value stays unless its own source says another value for it.
    for (const [dep, primary] of Object.entries(FOLLOWS)) {
      const p = won.get(primary);
      const d = won.get(dep);
      if (!p || !d || p.asserted_absent || d.pinned) continue;
      const src = sourceOf(p);
      if (src && sourceOf(d) === src) continue;
      const claims = keys.get(dep) ?? [];
      const primaries = keys.get(primary) ?? [];
      const own = src ? claims.filter((c) => sourceOf(c) === src) : [];
      const fit = own.length
        ? own
        : contradicted(d, p, primaries)
          ? claims.filter((c) => c.id !== d.id && !c.pinned && !contradicted(c, p, primaries))
          : null;
      if (fit === null) continue;
      const v = fit.length ? weighByEra(fit, built, reviewed) : null;
      if (v?.winner) won.set(dep, withDoubt(v.winner, claims, v.flagged ? built : null));
      else won.delete(dep);
    }
    // A roof below its eave is never published: the top is replaced by an estimate no lower than the eave.
    const eave = num(won.get(EAVE));
    const top = won.get(TOP);
    if (top && !roofAboveEave(eave, num(top))) {
      const fit = (keys.get(TOP) ?? []).filter(
        (c) =>
          c.method === "estimated" && !c.asserted_absent && typeof c.value === "number" && c.value >= eave!,
      );
      const estimate = fit.length ? pick(fit) : null;
      // A top set by hand that was not used says so, also when an estimate that clears the eave takes its place.
      won.set(
        TOP,
        estimate
          ? top.pinned
            ? {
                ...estimate,
                flags: { ...estimate.flags, why: "below_eave", set_value: (top as Winner).value },
              }
            : estimate
          : atEave(top, eave!),
      );
    }
    out.set(entity, won);
  }
  return out;
}

/** The winner with the doubt on it: kept from before the house, or a newer weaker fact that disagrees. */
function withDoubt(w: Winner | EntriesWinner, list: WeighRow[], olderThanBuilt: number | null): Winner {
  const doubt = doubtOn(w, list);
  if (olderThanBuilt === null && !doubt) return w as Winner;
  const flags: Record<string, unknown> = { currency: "possibly_outdated" };
  if (olderThanBuilt !== null) {
    flags.why = "before_built";
    flags.built_year = olderThanBuilt;
  }
  if (doubt) {
    const rival = list.find((c) => c.id === doubt.newer_id);
    flags.why = flags.why ?? doubt.why;
    flags.newer_value = doubt.newer_value;
    flags.newer_source = rival?.source_key ?? null;
  }
  return { ...(w as Winner), flags };
}

/**
 * The claims a reviewed house's whole is chosen from. When the source that would win was made before the house was
 * built, a later source takes its place only if it alone gives every part the old one gives: a later source with some
 * of the parts would mix two houses. An estimate or an undated claim is never that later source. Without one, every
 * claim stays in, so the old source's parts stay together and are flagged.
 */
function afterBuilt(all: PartClaim[], built: number | null): PartClaim[] {
  // A standing correction is not a source: it is left in and applied to whichever set is chosen. One made before
  // the house was built goes with the old house, so it stays only when the old source's set stays.
  const claims = all.filter((c) => !isCorrection(c));
  // A pre-build correction is dropped only when another claim that is not one gives its part; alone, it stays.
  const given = new Set(
    all.filter((c) => !(isCorrection(c) && madeBeforeBuilt(c, built))).map((c) => c.part),
  );
  const goesWithOld = (c: PartClaim) => isCorrection(c) && madeBeforeBuilt(c, built) && given.has(c.part);
  const notBefore = all.filter((c) => !goesWithOld(c));
  const old = [...pickTogether(claims.filter((c) => !c.pinned))].filter(([, w]) => madeBeforeBuilt(w, built));
  if (!old.length) return notBefore;
  const oldSource = sourceOf(old[0]![1]);
  const needed = new Set(claims.filter((c) => !c.pinned && sourceOf(c) === oldSource).map((c) => c.part));
  const later = claims.filter(
    (c) => !c.pinned && c.method !== "estimated" && c.as_of && !madeBeforeBuilt(c, built) && sourceOf(c),
  );
  const whole = new Set(
    [...new Set(later.map(sourceOf))].filter((s) =>
      [...needed].every((part) => later.some((c) => c.part === part && sourceOf(c) === s)),
    ),
  );
  if (!whole.size) return all;
  return all.filter(
    (c) =>
      (isCorrection(c) && !goesWithOld(c)) ||
      c.pinned ||
      c.method === "estimated" ||
      (later.includes(c) && whole.has(sourceOf(c))),
  );
}

/** A top raised to the eave: an estimate standing on the eave, for a top that fell below it. */
export const atEave = (top: Winner | EntriesWinner, eaveM: number): Winner => ({
  ...(top as Winner),
  value: eaveM,
  method: "estimated",
  confidence: "low",
  pinned: false,
  disputed: false,
  // A top set by hand that was not used says so; any other top leaves no flag.
  flags: top.pinned ? { why: "below_eave", set_value: (top as Winner).value } : undefined,
});
