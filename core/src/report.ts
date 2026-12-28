// The list for a person: houses whose outline is older than the house (to be replaced by newer
// aerial photos or laser scans), corrections a newer town record disagrees with, and corrections
// the town has caught up with. Read-only: it edits nothing.
import type { Sql } from "./db";
import { townReview } from "./resolve";

export interface FlaggedOutline {
  stable_key: string;
  outline_recorded: string;
  built_year: number;
  outline_source: string | null;
}

export interface CorrectionLine {
  stable_key: string;
  key: string;
  seen_value: unknown;
  seen_on: string;
  seen_by: string | null;
  why: string | null;
  /** Set for a conflict: what the newer town record says. */
  town_value?: unknown;
  town_as_of: string;
  note?: string;
}

export interface FlaggedReport {
  outlines: FlaggedOutline[];
  conflicts: CorrectionLine[];
  retired: CorrectionLine[];
}

export async function flaggedReport(sql: Sql, townId: string): Promise<FlaggedReport> {
  const outlines = await sql<FlaggedOutline[]>`
    SELECT e.stable_key, rg.flags->>'geometry_as_of' AS outline_recorded,
      (rg.flags->>'built_year')::int AS built_year, rg.source_key AS outline_source
    FROM resolved_geometry rg JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId}
    WHERE rg.flags->>'currency' = 'possibly_outdated' ORDER BY e.stable_key`;
  const review = await townReview(sql, townId);
  const ids = [...review.conflicts, ...review.retired].map((c) => c.correction_id);
  const info = new Map(
    ids.length
      ? (
          await sql<{ id: string; stable_key: string; who: string | null; why: string | null }[]>`
          SELECT c.id, e.stable_key, s.title AS who, c.note AS why FROM claims c
          JOIN entities e ON e.id = c.entity_id LEFT JOIN sources s ON s.id = c.source_id
          WHERE c.id IN ${sql(ids)}`
        ).map((r) => [r.id, r] as const)
      : [],
  );
  const line = (
    c: (typeof review.conflicts)[number] | (typeof review.retired)[number],
    extra: Partial<CorrectionLine>,
  ): CorrectionLine => {
    const i = info.get(c.correction_id);
    return {
      stable_key: i?.stable_key ?? "",
      key: c.key,
      seen_value: c.value,
      seen_on: c.seen_on,
      seen_by: i?.who ?? null,
      why: i?.why ?? null,
      town_as_of: c.record_as_of,
      ...extra,
    };
  };
  const byKey = (a: CorrectionLine, b: CorrectionLine) =>
    a.stable_key.localeCompare(b.stable_key) || a.key.localeCompare(b.key);
  return {
    outlines,
    conflicts: review.conflicts.map((c) => line(c, { town_value: c.record_value })).sort(byKey),
    retired: review.retired.map((c) => line(c, { note: c.note })).sort(byKey),
  };
}
