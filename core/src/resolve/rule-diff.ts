// What the evidence order changes: for every key on every thing, the fact that wins under the order before
// strength, date and pack rank were weighed together, against the fact that wins now. Read-only; it writes nothing.
import { METHODS } from "@opentown/contracts";
import type { Sql } from "../db";
import { reviewCorrections } from "./corrections";
import {
  type ClaimRow,
  loadClaims,
  loadPins,
  reviewOptions,
  spokenSources,
  townSettings,
  withoutRetired,
} from "./index";
import { type Candidate, pick } from "./pick";

/** The name a town gives this list when it says it has looked at it: `--reviewed` or a pack's `rule_diff.reviewed`. */
export const RULE_DIFF_REVIEW_ID = "rule-diff:evidence-order";

const methodIndex = (m: string) => {
  const i = (METHODS as readonly string[]).indexOf(m);
  return i < 0 ? METHODS.length : i;
};

/** The order before: a pin, the method (each method its own step), the pack rank, the newest date, the value, the id. */
export function compareLegacy(a: Candidate, b: Candidate): number {
  if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
  const m = methodIndex(a.method) - methodIndex(b.method);
  if (m) return m;
  if (a.precedence !== b.precedence) return b.precedence - a.precedence;
  if (a.as_of !== b.as_of) {
    if (!a.as_of) return 1;
    if (!b.as_of) return -1;
    return a.as_of < b.as_of ? 1 : -1;
  }
  const va = a.asserted_absent ? "absent" : JSON.stringify(a.value);
  const vb = b.asserted_absent ? "absent" : JSON.stringify(b.value);
  if (va !== vb) return va < vb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export interface Switch {
  key: string;
  /** The source that shows today, and the one that would show under the new order. */
  from: string;
  to: string;
  /** How many things switch between this pair of sources on this key, and the first few by name. */
  count: number;
  examples: string[];
}

/** Every fact that switches, grouped by key and pair of sources, in a fixed order. */
export function ruleDiff(
  rows: (Candidate & { entity_id: string; key: string })[],
  pins: ReadonlyMap<string, string>,
  nameOf: (entityId: string) => string,
): Switch[] {
  const groups = new Map<string, (Candidate & { entity_id: string; key: string })[]>();
  for (const r of rows) {
    const g = `${r.entity_id}\u0000${r.key}`;
    const list = groups.get(g) ?? [];
    list.push({ ...r, pinned: pins.get(g) === r.id });
    groups.set(g, list);
  }
  const out = new Map<string, Switch>();
  for (const list of groups.values()) {
    const old = [...list].sort(compareLegacy)[0]!;
    const now = pick(list)!;
    if (old.id === now.id) continue;
    const from = old.source_key ?? "(no source)";
    const to = now.source_key ?? "(no source)";
    const k = `${old.key}\u0000${from}\u0000${to}`;
    const s = out.get(k) ?? { key: old.key, from, to, count: 0, examples: [] };
    s.count++;
    const name = nameOf(old.entity_id);
    if (s.examples.length < 3 && !s.examples.includes(name)) s.examples.push(name);
    out.set(k, s);
  }
  return [...out.values()].sort(
    (a, b) => a.key.localeCompare(b.key) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
  );
}

/** The switches for one town as it stands now. Reads the claims once; writes nothing. */
export async function ruleDiffReport(sql: Sql, townId: string): Promise<Switch[]> {
  const settings = await townSettings(sql, townId);
  const pins = await loadPins(sql, townId);
  const all: ClaimRow[] = await loadClaims(sql, townId, false);
  const kept = withoutRetired(all, reviewCorrections(all, reviewOptions(pins, spokenSources(settings))));
  const names = new Map(
    (
      await sql<
        { id: string; stable_key: string }[]
      >`SELECT id, stable_key FROM entities WHERE town_id = ${townId}`
    ).map((e) => [e.id, e.stable_key] as const),
  );
  return ruleDiff(kept, pins, (id) => names.get(id) ?? id);
}

export function formatRuleDiff(town: string, switches: Switch[]): string {
  if (!switches.length) return `${town}: no fact changes under the new order\n`;
  const lines = [`${town}: ${switches.reduce((n, s) => n + s.count, 0)} facts change under the new order`];
  for (const s of switches)
    lines.push(
      `  ${s.key}: ${s.from} -> ${s.to}: ${s.count} (${s.examples.join(", ")}${s.count > s.examples.length ? ", ..." : ""})`,
    );
  return `${lines.join("\n")}\n`;
}

/** True when the list is named as reviewed, in a pack's settings or by a flag. */
export const ruleDiffReviewed = (settings: Record<string, unknown>, flags: ReadonlySet<string>): boolean => {
  const v = settings["rule_diff.reviewed"];
  return flags.has(RULE_DIFF_REVIEW_ID) || (Array.isArray(v) && v.includes(RULE_DIFF_REVIEW_ID));
};
