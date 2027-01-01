// The list for a person: houses whose outline or facts are older than the house (to be replaced by newer
// aerial photos or laser scans; marked when the house carries a hand-set fact), a newer outline a finished
// house keeps out of its shape, corrections a newer town record disagrees with, and corrections
// the town has caught up with. Read-only: it edits nothing.
import type { Sql } from "./db";
import { reviewedHouses, spokenSources, townReview, townSettings } from "./resolve";
import { storedTrueDate } from "./true-date";

export interface FlaggedOutline {
  stable_key: string;
  outline_recorded: string;
  built_year: number;
  outline_source: string | null;
  /** The house is named as reviewed: an older outline ranks below a later one when there is one. */
  reviewed: boolean;
  /** The house carries a fact set by hand or spoken by the owner. */
  hand_set: boolean;
}

/** A fact made before the house was built, kept and flagged. */
export interface FlaggedFact {
  stable_key: string;
  key: string;
  built_year: number;
  reviewed: boolean;
  hand_set: boolean;
}

/** A house with an approved model or description keeps its outline; this newer one competes with it. */
export interface CompetingOutline {
  stable_key: string;
  kept_recorded: string | null;
  newer_recorded: string | null;
  newer_source: string | null;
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
  facts: FlaggedFact[];
  competing_outlines: CompetingOutline[];
  conflicts: CorrectionLine[];
  retired: CorrectionLine[];
}

export async function flaggedReport(sql: Sql, townId: string): Promise<FlaggedReport> {
  const settings = await townSettings(sql, townId);
  const spoken = [...spokenSources(settings)];
  const keys = new Map(
    (
      await sql<
        { id: string; stable_key: string }[]
      >`SELECT id, stable_key FROM entities WHERE town_id = ${townId}`
    ).map((e) => [e.id, e.stable_key] as const),
  );
  const reviewed = reviewedHouses(settings, keys);
  const handSet = (
    col: string,
  ) => sql`(EXISTS (SELECT 1 FROM resolution_pins p WHERE p.entity_id = ${sql(col)})
    OR EXISTS (SELECT 1 FROM resolved h WHERE h.entity_id = ${sql(col)} AND h.source_key = ANY(${spoken}::text[])))`;
  const outlineRows = await sql<(Omit<FlaggedOutline, "reviewed"> & { id: string })[]>`
    SELECT e.id, e.stable_key, rg.flags->>'geometry_as_of' AS outline_recorded,
      (rg.flags->>'built_year')::int AS built_year, rg.source_key AS outline_source,
      ${handSet("e.id")} AS hand_set
    FROM resolved_geometry rg JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId}
    WHERE rg.flags->>'currency' = 'possibly_outdated' ORDER BY e.stable_key`;
  const outlines: FlaggedOutline[] = outlineRows.map(({ id, ...o }) => ({ ...o, reviewed: reviewed(id) }));
  const factRows = await sql<(Omit<FlaggedFact, "reviewed"> & { id: string })[]>`
    SELECT e.id, e.stable_key, r.key, (r.flags->>'built_year')::int AS built_year, ${handSet("e.id")} AS hand_set
    FROM resolved r JOIN entities e ON e.id = r.entity_id AND e.town_id = ${townId}
    WHERE r.flags->>'why' = 'before_built' ORDER BY e.stable_key, r.key`;
  const facts: FlaggedFact[] = factRows.map(({ id, ...f }) => ({ ...f, reviewed: reviewed(id) }));
  const competing_outlines = await sql<CompetingOutline[]>`
    SELECT e.stable_key, to_char(${storedTrueDate(sql, "kept", "kv")}, 'YYYY-MM-DD') AS kept_recorded,
      rg.flags->'newer_outline'->>'geometry_as_of' AS newer_recorded, rg.flags->'newer_outline'->>'source' AS newer_source
    FROM resolved_geometry rg JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId}
    JOIN geometry_claims kept ON kept.id = rg.geometry_claim_id JOIN pack_versions kv ON kv.id = kept.pack_version_id
    WHERE rg.flags ? 'newer_outline' ORDER BY e.stable_key`;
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
    facts,
    competing_outlines,
    conflicts: review.conflicts.map((c) => line(c, { town_value: c.record_value })).sort(byKey),
    retired: review.retired.map((c) => line(c, { note: c.note })).sort(byKey),
  };
}
