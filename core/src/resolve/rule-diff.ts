// What the evidence order changes: for every key on every thing, the fact that wins under the order before
// strength, date and pack rank were weighed together, against the fact that wins now. Read-only; it writes nothing.
import { METHODS, type Method } from "@opentown/contracts";
import type { Sql } from "../db";
import { geometryCounts } from "../db/intervals";
import { storedTrueDate } from "../true-date";
import { reviewCorrections } from "./corrections";
import {
  type ClaimRow,
  loadClaims,
  loadPins,
  reviewedHouses,
  reviewOptions,
  spokenSources,
  townSettings,
  withoutRetired,
} from "./index";
import { type Candidate, pick } from "./pick";
import { type WeighRow, type WeighRules, weighAll } from "./weigh";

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

type DiffRow = Candidate & { entity_id: string; key: string; stated_method?: Method };

const label = (c: Candidate | undefined) => (c ? (c.source_key ?? "(no source)") : "(none)");

/**
 * Every fact that switches, grouped by key and pair of sources, in a fixed order. The old side is each key
 * picked alone by the order before, with the method as stored and only a pin by hand; the new side is the
 * real weighing (one source for parts, the build year, doubt, a correction weighed as `seen`, the owner's word).
 * A fact that disappears or appears counts too, as `(none)`.
 */
export function ruleDiff(
  rows: DiffRow[],
  pins: ReadonlyMap<string, string>,
  nameOf: (entityId: string) => string,
  byEntry: ReadonlySet<string> = new Set(),
  rules: WeighRules = {},
): Switch[] {
  const groups = new Map<string, DiffRow[]>();
  for (const r of rows) {
    const g = `${r.entity_id}\u0000${r.key}`;
    const list = groups.get(g) ?? [];
    list.push(r);
    groups.set(g, list);
  }
  const now = weighAll(rows as WeighRow[], pins, byEntry, rules);
  const out = new Map<string, Switch>();
  for (const [g, list] of groups) {
    const [entity, key] = g.split("\u0000") as [string, string];
    if (byEntry.has(key)) continue;
    const old = [...list]
      .map((r) => ({ ...r, method: r.stated_method ?? r.method, pinned: pins.get(g) === r.id }))
      .sort(compareLegacy)[0]!;
    const oldWinner = old.asserted_absent ? undefined : old;
    const won = now.get(entity)?.get(key);
    const newWinner = won && !won.asserted_absent ? won : undefined;
    if (oldWinner?.id === newWinner?.id) continue;
    note(out, key, label(oldWinner), label(newWinner), nameOf(entity));
  }
  return sorted(out);
}

function note(out: Map<string, Switch>, key: string, from: string, to: string, name: string) {
  const k = `${key}\u0000${from}\u0000${to}`;
  const s = out.get(k) ?? { key, from, to, count: 0, examples: [] };
  s.count++;
  if (s.examples.length < 3 && !s.examples.includes(name)) s.examples.push(name);
  out.set(k, s);
}

const sorted = (out: Map<string, Switch>): Switch[] =>
  [...out.values()].sort(
    (a, b) => a.key.localeCompare(b.key) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
  );

/** The outlines that switch: the order before against the one order, on every (thing, role). */
export function outlineSwitches(
  rows: (Candidate & { entity_id: string; role: string })[],
  nameOf: (entityId: string) => string,
  /** Things whose outline resolve keeps as it is (a finished house): never a switch. */
  kept?: ReadonlySet<string>,
): Switch[] {
  const groups = new Map<string, (Candidate & { entity_id: string; role: string })[]>();
  for (const r of rows) {
    const g = `${r.entity_id}\u0000${r.role}`;
    groups.set(g, [...(groups.get(g) ?? []), r]);
  }
  const out = new Map<string, Switch>();
  for (const list of groups.values()) {
    if (kept?.has(list[0]!.entity_id)) continue;
    const old = [...list].sort(compareLegacy)[0]!;
    const now = pick(list)!;
    if (old.id !== now.id) note(out, `outline.${old.role}`, label(old), label(now), nameOf(old.entity_id));
  }
  return sorted(out);
}

/** The switches for one town as it stands now. Reads the claims once; writes nothing. */
export async function ruleDiffReport(sql: Sql, townId: string): Promise<Switch[]> {
  const settings = await townSettings(sql, townId);
  const pins = await loadPins(sql, townId);
  const all: ClaimRow[] = await loadClaims(sql, townId, false);
  const kept = withoutRetired(all, reviewCorrections(all, reviewOptions(pins, spokenSources(settings))));
  const ents = await sql<{ id: string; stable_key: string }[]>`
    SELECT id, stable_key FROM entities WHERE town_id = ${townId}`;
  const names = new Map(ents.map((e) => [e.id, e.stable_key] as const));
  const nameOf = (id: string) => names.get(id) ?? id;
  const byEntry = new Set(
    (await sql<{ key: string }[]>`SELECT key FROM attribute_defs WHERE merge = 'by_entry'`).map((r) => r.key),
  );
  const rules = { reviewed: reviewedHouses(settings, names) };
  const outlines = await sql<(Candidate & { entity_id: string; role: string })[]>`
    SELECT g.id, g.entity_id, g.role, g.id::text AS value, g.method, g.confidence, tp.precedence,
      to_char(${storedTrueDate(sql, "g", "v")}, 'YYYY-MM-DD') AS as_of, s.key AS source_key, false AS asserted_absent
    FROM geometry_claims g
    JOIN entities e ON e.id = g.entity_id AND e.town_id = ${townId} AND e.valid_to_window IS NULL
    JOIN pack_versions v ON v.id = g.pack_version_id AND v.status <> 'revoked'
    JOIN town_packs tp ON tp.town_id = ${townId} AND tp.pack_id = v.pack_id AND tp.enabled AND ${geometryCounts(sql, "g", "tp")}
    LEFT JOIN sources s ON s.id = g.source_id`;
  // A finished house keeps its outline: resolve never replaces it, so it is never a switch.
  const finished = new Set(
    (
      await sql<{ id: string }[]>`
        SELECT DISTINCT m.entity_id AS id FROM resolved m JOIN entities e ON e.id = m.entity_id AND e.town_id = ${townId}
        WHERE m.key = 'house.model' OR (m.key = 'house.description' AND m.value ->> 'approved' = 'true')`
    ).map((r) => r.id),
  );
  return [
    ...ruleDiff(kept, pins, nameOf, byEntry, rules),
    ...outlineSwitches(outlines, nameOf, finished),
  ].sort((a, b) => a.key.localeCompare(b.key) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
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
