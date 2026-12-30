// History pools for the town pyramid. A state is one geometry with the `[born_seq, died_seq)` interval it
// held for (uint32 world-event numbers, `LIVE_SEQ` while it still holds). LOD 0 keeps every state; LOD 1 and
// LOD 2 keep one state per epoch (a stretch of world events at one era level) and at most a fixed number of
// them, so a coarse blob never grows with the number of edits. Pure.
import { LIVE_SEQ } from "@opentown/contracts";

export interface HistoryState {
  born_seq: number;
  /** Absent while the state still holds. */
  died_seq?: number;
}

/** The newest states a coarse blob keeps per entity. */
export const HISTORY_CAP: Record<0 | 1 | 2, number> = { 0: Number.POSITIVE_INFINITY, 1: 4, 2: 2 };

const diedOf = (s: HistoryState) => s.died_seq ?? LIVE_SEQ;

/** States ordered by birth, with an empty interval dropped; a state born at or after its death never held. */
export function orderedStates<T extends HistoryState>(states: readonly T[]): T[] {
  return states
    .filter((s) => s.born_seq < diedOf(s))
    .sort((a, b) => a.born_seq - b.born_seq || diedOf(a) - diedOf(b));
}

/**
 * One state per epoch: for each stretch `[epochs[i], epochs[i + 1])` the latest state that held in it, standing
 * for the whole stretch (cut where its entity ended). The first stretch also takes everything before the first epoch start. Neighbouring stretches
 * that settle on the same state become one interval again.
 */
export function epochSegments<T extends HistoryState>(
  states: readonly T[],
  epochStarts: readonly number[],
): T[] {
  const list = orderedStates(states);
  if (!list.length) return [];
  const starts = [...new Set([0, ...epochStarts])].sort((a, b) => a - b);
  const out: { state: T; born: number; died: number }[] = [];
  for (let i = 0; i < starts.length; i++) {
    const lo = starts[i]!;
    const hi = i + 1 < starts.length ? starts[i + 1]! : LIVE_SEQ;
    let pick: T | undefined;
    let first: T | undefined;
    for (const s of list)
      if (s.born_seq < hi && diedOf(s) > lo) {
        pick = s;
        first ??= s;
      }
    if (!pick) continue;
    // The state standing at the end of the stretch stands for all of it, so no interval is left uncovered; only the
    // first one starts when its entity did.
    const born = out.length ? lo : Math.max(lo, first!.born_seq);
    const died = Math.min(hi, diedOf(pick));
    const last = out[out.length - 1];
    if (last && last.state === pick && last.died === born) last.died = died;
    else out.push({ state: pick, born, died });
  }
  return out.map((o) => ({
    ...o.state,
    born_seq: o.born,
    died_seq: o.died === LIVE_SEQ ? undefined : o.died,
  }));
}

/**
 * At most `cap` of the newest states. The oldest one kept reaches back over the ones dropped, so the entity
 * still has a state at every world event it had before, only a coarser one.
 */
export function capStates<T extends HistoryState>(states: readonly T[], cap: number): T[] {
  const list = orderedStates(states);
  if (list.length <= cap) return list;
  const keep = list.slice(list.length - cap);
  keep[0] = { ...keep[0]!, born_seq: list[0]!.born_seq };
  return keep;
}

/** The states a blob of this LOD carries for one entity. */
export function statesForLod<T extends HistoryState>(
  lod: 0 | 1 | 2,
  states: readonly T[],
  epochStarts: readonly number[],
): T[] {
  if (lod === 0) return orderedStates(states);
  return capStates(epochSegments(states, epochStarts), HISTORY_CAP[lod]);
}

/** The world-event numbers where the era level changes: the epoch starts. */
export function epochStartsOf(events: readonly { seq: number; era_level: number }[]): number[] {
  const out: number[] = [];
  let level: number | undefined;
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.era_level !== level) out.push(e.seq);
    level = e.era_level;
  }
  return out;
}
