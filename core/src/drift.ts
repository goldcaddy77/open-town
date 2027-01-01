// How a source differs from what the town already holds. For each attribute key, a source's values are set
// beside the standing facts that are as strong as the source or stronger (another pack's, same thing, same key):
// for numbers the middle of the differences, for words the share that disagree. `check-pack` shows the table;
// `sync` holds a layer whose source is past the limit it declares.

import type { LayerSpec } from "@opentown/contracts";
import { evidenceOrderSql, strengthSql } from "@opentown/contracts";
import type { Sql } from "./db";
import { claimCounts } from "./db/intervals";
import { storedTrueDateText } from "./true-date";

export interface Drift {
  key: string;
  /** How many of the source's values have a standing fact to be set beside. */
  compared: number;
  /** Numbers: the middle of the absolute differences, in the attribute's unit; null when no number was compared. */
  medianDiff: number | null;
  /** Words (and anything not a number): the share of compared values that disagree; null when none. */
  wordShare: number | null;
}

/** What the database says for one key, before it is made readable. */
export interface DriftRow {
  key: string;
  numbers: number;
  median_diff: number | null;
  words: number;
  words_differ: number;
}

export const toDrift = (r: DriftRow): Drift => ({
  key: r.key,
  compared: r.numbers + r.words,
  medianDiff: r.numbers ? Number(r.median_diff) : null,
  wordShare: r.words ? r.words_differ / r.words : null,
});

/** The reasons a layer is past the limit it declares; empty when it is inside it or declares none. */
export function driftBreaches(drift: Drift[], limit: LayerSpec["drift_limit"]): string[] {
  if (!limit) return [];
  const out: string[] = [];
  for (const d of drift) {
    const most = limit.numbers[d.key];
    if (most !== undefined && d.medianDiff !== null && d.medianDiff > most)
      out.push(
        `${d.key}: the middle difference from standing facts is ${round(d.medianDiff)}, over the limit ${most}`,
      );
    if (limit.word_share !== undefined && d.wordShare !== null && d.wordShare > limit.word_share)
      out.push(
        `${d.key}: ${percent(d.wordShare)} of values disagree with standing facts, over the limit ${percent(limit.word_share)}`,
      );
  }
  return out;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
const percent = (n: number) => `${Math.round(n * 100)}%`;

/** One line per key, for a person. */
export function formatDrift(layer: string, drift: Drift[]): string {
  if (!drift.length) return `layer ${layer}: nothing to set beside standing facts\n`;
  const lines = drift.map((d) => {
    const parts: string[] = [];
    if (d.medianDiff !== null) parts.push(`middle difference ${round(d.medianDiff)}`);
    if (d.wordShare !== null) parts.push(`${percent(d.wordShare)} disagree`);
    return `  ${d.key}: ${d.compared} compared, ${parts.join(", ")}`;
  });
  return `layer ${layer}:\n${lines.join("\n")}\n`;
}

/**
 * Reads, per key, how the staged claims (`stage_claims`, already pointed at their entities) differ from the facts
 * standing on those entities that count now, come from another pack and are as strong as the staged claim or
 * stronger. Reads the staged rows once, each through the (entity, key) index; writes nothing.
 */
export async function readDrift(sql: Sql, townId: string, packId: string): Promise<Drift[]> {
  const rows = await sql<DriftRow[]>`
    SELECT c.key,
      count(*) FILTER (WHERE jsonb_typeof(c.v) = 'number' AND jsonb_typeof(s.value) = 'number')::int AS numbers,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY CASE WHEN jsonb_typeof(c.v) = 'number' AND jsonb_typeof(s.value) = 'number'
        THEN abs((c.v #>> '{}')::numeric - (s.value #>> '{}')::numeric) END) AS median_diff,
      count(*) FILTER (WHERE NOT (jsonb_typeof(c.v) = 'number' AND jsonb_typeof(s.value) = 'number'))::int AS words,
      count(*) FILTER (WHERE NOT (jsonb_typeof(c.v) = 'number' AND jsonb_typeof(s.value) = 'number')
        AND c.vh IS DISTINCT FROM s.value_hash)::int AS words_differ
    FROM stage_claims c
    JOIN LATERAL (
      SELECT x.value, x.value_hash FROM claims x
      JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.status <> 'revoked' AND xv.pack_id <> ${packId}::uuid
      JOIN town_packs tp ON tp.town_id = ${townId} AND tp.pack_id = xv.pack_id AND tp.enabled AND ${claimCounts(sql, "x", "tp")}
      WHERE x.entity_id = c.eid AND x.key = c.key AND NOT x.asserted_absent AND x.value <> 'null'::jsonb
        AND ${sql.unsafe(strengthSql("x.method"))} <= ${sql.unsafe(strengthSql("c.m"))}
      ORDER BY ${sql.unsafe(evidenceOrderSql({ method: "x.method", asOf: storedTrueDateText("x", "xv"), precedence: "tp.precedence" }))}, x.id
      LIMIT 1) s ON true
    WHERE c.eid IS NOT NULL
    GROUP BY c.key ORDER BY c.key`;
  return rows.map(toDrift);
}
