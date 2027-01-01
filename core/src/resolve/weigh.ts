// Weighs every claim of a town into one winner per (entity, key): the one evidence order, then the rules that
// keep an old fact from hiding a newer one (`currency.ts`), and the parts of one whole that come from one source.
// Pure: rows in, winners and their doubt flags out.
import type { TrueDatePrecision } from "@opentown/contracts";
import {
  doubtOn,
  FOLLOWS,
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
      const chosen = pickTogether(reviewed ? withoutSupersededSources(claims, built) : claims);
      for (const [key, w] of chosen) {
        const list = keys.get(key)!;
        const old = !w.pinned && madeBeforeBuilt(w, built);
        won.set(key, withDoubt(w, list, old ? built : null));
      }
    }
    // A word or direction that follows a value shows only from that value's own source.
    for (const [dep, primary] of Object.entries(FOLLOWS)) {
      const p = won.get(primary);
      const d = won.get(dep);
      if (!p || !d || p.asserted_absent || d.pinned) continue;
      const src = sourceOf(p);
      if (src && sourceOf(d) === src) continue;
      const own = src ? (keys.get(dep) ?? []).filter((c) => sourceOf(c) === src) : [];
      const w = own.length ? pick(own) : null;
      if (w) won.set(dep, w);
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
      won.set(TOP, (fit.length ? pick(fit) : null) ?? atEave(top, eave!));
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
 * Once the house is reviewed, a source whose claims were made before it was built gives way only whole:
 * when one later, dated, non-estimated source covers every part the old source gives. Otherwise the old
 * source's set stays together (and is flagged). An estimated or undated claim never pushes one out.
 */
function withoutSupersededSources(claims: PartClaim[], built: number | null): PartClaim[] {
  const real = claims.filter((c) => !c.pinned && c.method !== "estimated");
  const oldOf = (c: PartClaim) => madeBeforeBuilt(c, built);
  const bySource = new Map<string, PartClaim[]>();
  for (const c of real) {
    const s = sourceOf(c) ?? `claim:${c.id}`;
    bySource.set(s, [...(bySource.get(s) ?? []), c]);
  }
  const drop = new Set<string>();
  const later = (list: PartClaim[]) => new Set(list.filter((c) => c.as_of && !oldOf(c)).map((c) => c.part));
  for (const [s, list] of bySource) {
    if (!list.some(oldOf)) continue;
    const need = new Set(list.map((c) => c.part));
    const covers = (ol: PartClaim[]) => {
      const parts = later(ol);
      return [...need].every((p) => parts.has(p));
    };
    const others = [...bySource].filter(([o]) => o !== s);
    if (others.some(([, ol]) => covers(ol))) for (const c of list) drop.add(c.id);
    // The old set stays together: a later source that covers only some of its parts cannot take over.
    else
      for (const [, ol] of others)
        if (ol.some((c) => c.as_of && !oldOf(c))) for (const c of ol) drop.add(c.id);
  }
  return claims.filter((c) => !drop.has(c.id));
}

/** A top raised to the eave: an estimate standing on the eave, for a top that fell below it. */
export const atEave = (top: Winner | EntriesWinner, eaveM: number): Winner => ({
  ...(top as Winner),
  value: eaveM,
  method: "estimated",
  confidence: "low",
  pinned: false,
  disputed: false,
  flags: undefined,
});
