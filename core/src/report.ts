// The list for a person: houses whose outline or facts are older than the house (to be replaced by newer
// aerial photos or laser scans; marked when the house carries a hand-set fact), a newer outline a finished
// house keeps out of its shape, a hand-set top replaced because it sat below the eave, corrections a newer
// town record disagrees with, and corrections the town has caught up with. Read-only: it edits nothing.
import type { Sql } from "./db";
import { claimCounts, linkCounts } from "./db/intervals";
import { reviewedHouses, spokenSources, townReview, townSettings } from "./resolve";
import { SEEDER_DERIVED, SEEDER_ESTIMATES } from "./resolve/seeders";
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

/** A top set by hand that sits below the eave, so the published top is another value. */
export interface ReplacedTop {
  stable_key: string;
  key: string;
  /** What the person set. */
  set_value: number;
  /** What is published instead. */
  value: number;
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
  replaced_tops: ReplacedTop[];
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
  const replaced_tops = await sql<ReplacedTop[]>`
    SELECT e.stable_key, r.key, (r.flags->>'set_value')::float8 AS set_value, (r.value #>> '{}')::float8 AS value
    FROM resolved r JOIN entities e ON e.id = r.entity_id AND e.town_id = ${townId}
    WHERE r.flags->>'why' = 'below_eave' ORDER BY e.stable_key, r.key`;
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
    replaced_tops,
    competing_outlines,
    conflicts: review.conflicts.map((c) => line(c, { town_value: c.record_value })).sort(byKey),
    retired: review.retired.map((c) => line(c, { note: c.note })).sort(byKey),
  };
}

// ---------------------------------------------------------------------------------------------
// The scorecard: how clean the joined town is
// ---------------------------------------------------------------------------------------------

/**
 * The links whose absence is a miss, and which end must have one. `from`: every from-thing needs a link
 * of the relation (a building on a parcel). `to`: every to-thing needs one pointing at it (an address
 * some building contains). `same_as` is left out: a thing with no twin is not a miss.
 */
const NEEDS_LINK: Record<string, "from" | "to"> = {
  on_parcel: "from",
  address_of: "from",
  part_of: "from",
  contains: "to",
  has_record: "to",
};

export interface ScoreLine {
  /** How many miss or are in dispute. */
  count: number;
  /** Out of how many: the total of the kind, of the links of the relation, or of the values of the key. */
  of: number;
  /** Only when the town's packs name an attribute to split this kind by (`scorecard.split_by`): count per value. */
  by_kind?: Record<string, number>;
}

export interface Scorecard {
  town: string;
  /** Things that stand now and are not suppressed, by kind of thing, for every kind the town's layers declare. */
  totals: Record<string, number>;
  /** Every count under its name: `unjoined:SUBJECT:REL:OTHER`, `disputed_link:REL`, `disputed_value:KEY`. */
  counts: Record<string, ScoreLine>;
}

interface Unjoined {
  name: string;
  subject: string;
  rel: string;
  other: string;
  /** The subject is the from-end of the link (`on_parcel`), or the to-end (`contains`). */
  end: "from" | "to";
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/**
 * A thing stands when it is not ended, not suppressed, still has a current fact (an outline, or a current
 * claim of a pack that is not a seeder, for a kind with no outline) and no resolved fact says it is gone.
 * A record its source dropped keeps its row here with both columns null, but loses its outline and claims.
 * A current claim of any other enabled pack keeps a thing standing, so a thing its own source dropped still
 * counts (and is unjoined) while a hand-kept or key pack still speaks of it: some source still does.
 */
const standingEntity = (
  sql: Sql,
  e: string,
) => sql`(${sql(e)}.valid_to_window IS NULL AND ${sql(e)}.suppressed_by IS NULL
  AND (EXISTS (SELECT 1 FROM resolved_geometry sg WHERE sg.entity_id = ${sql(e)}.id)
    OR EXISTS (SELECT 1 FROM claims sc
      JOIN pack_versions scv ON scv.id = sc.pack_version_id AND scv.status <> 'revoked'
      JOIN packs sp ON sp.id = scv.pack_id AND sp.name <> ALL(${[SEEDER_DERIVED, SEEDER_ESTIMATES]}::text[])
      JOIN town_packs stp ON stp.pack_id = scv.pack_id AND stp.town_id = ${sql(e)}.town_id AND stp.enabled
      WHERE sc.entity_id = ${sql(e)}.id AND ${claimCounts(sql, "sc", "stp")}))
  AND NOT EXISTS (SELECT 1 FROM resolved sr WHERE sr.entity_id = ${sql(e)}.id AND sr.value = 'false'::jsonb
    AND sr.key IN ('thing.present', 'building.standing')))`;

/** The ids of the things that stand, worked out once per query as a CTE named `standing`. */
const standingCte = (sql: Sql, townId: string) => sql`standing AS MATERIALIZED (
  SELECT e.id FROM entities e WHERE e.town_id = ${townId} AND ${standingEntity(sql, "e")})`;
const isStanding = (sql: Sql, e: string) => sql`${sql(e)}.id IN (SELECT id FROM standing)`;

/** What the town's packs declare: the kinds of their layers, the links those layers make, the attributes they define. */
async function declared(sql: Sql, townId: string) {
  const layers = await sql<{ entity_kind: string; links: { rel: string; to_kind: string }[] | null }[]>`
    SELECT DISTINCT l.entity_kind, l.mapping->'links' AS links
    FROM layers l JOIN town_packs tp ON tp.active_version_id = l.pack_version_id AND tp.town_id = ${townId} AND tp.enabled
    JOIN pack_versions v ON v.id = l.pack_version_id AND v.status <> 'revoked'`;
  const kinds = new Set<string>();
  const unjoined = new Map<string, Unjoined>();
  const rels = new Set<string>();
  for (const l of layers) {
    kinds.add(l.entity_kind);
    for (const link of l.links ?? []) {
      kinds.add(link.to_kind);
      rels.add(link.rel);
      const end = NEEDS_LINK[link.rel];
      if (!end) continue;
      const subject = end === "from" ? l.entity_kind : link.to_kind;
      const other = end === "from" ? link.to_kind : l.entity_kind;
      const name = `unjoined:${subject}:${link.rel}:${other}`;
      unjoined.set(name, { name, subject, rel: link.rel, other, end });
    }
  }
  const keys = await sql<{ key: string }[]>`
    SELECT DISTINCT d.key FROM attribute_defs d JOIN town_packs tp ON tp.pack_id = d.defined_by_pack_id
    AND tp.town_id = ${townId} AND tp.enabled`;
  return {
    kinds: [...kinds].sort(byText),
    unjoined: [...unjoined.values()].sort((a, b) => byText(a.name, b.name)),
    rels: [...rels].sort(byText),
    attributeKeys: keys.map((k) => k.key).sort(byText),
  };
}

/**
 * The links that count now, the same test the resolver uses (`currentLinks` in resolve): an active, enabled
 * pack version, not retracted, and a `contains` only while the resolved outlines still hold the target.
 * Kept here, not shared, so the resolver's own file (and its code fingerprint) stays as it is.
 */
const standingLinks = (sql: Sql, townId: string) => sql`
  SELECT l.from_entity_id AS "from", l.to_entity_id AS "to", l.rel, l.confidence FROM entity_links l
  JOIN pack_versions lv ON lv.id = l.pack_version_id AND lv.status <> 'revoked'
  JOIN town_packs tp ON tp.town_id = ${townId} AND tp.pack_id = lv.pack_id AND tp.enabled AND ${linkCounts(sql, "l", "tp")}
  JOIN entities fe ON fe.id = l.from_entity_id AND fe.town_id = ${townId} AND ${isStanding(sql, "fe")}
  JOIN entities te ON te.id = l.to_entity_id AND te.town_id = ${townId} AND ${isStanding(sql, "te")}
  WHERE l.rel <> 'contains' OR EXISTS (
    SELECT 1 FROM resolved_geometry ga JOIN resolved_geometry gb ON ST_Contains(ga.geom, gb.geom)
    WHERE ga.entity_id = l.from_entity_id AND gb.entity_id = l.to_entity_id)`;

/** The subject things with no standing link of the relation to or from a standing thing of the other kind. */
const unjoinedWhere = (sql: Sql, townId: string, u: Unjoined) => sql`
  e.town_id = ${townId} AND e.kind = ${u.subject} AND ${isStanding(sql, "e")}
  AND NOT EXISTS (
    SELECT 1 FROM links l JOIN entities o ON o.id = ${u.end === "from" ? sql`l."to"` : sql`l."from"`}
      AND o.kind = ${u.other}
    WHERE ${u.end === "from" ? sql`l."from"` : sql`l."to"`} = e.id AND l.rel = ${u.rel})`;

/**
 * One scorecard, or with `only` just the count of that name. Read-only. The standing links are read once for
 * all the unjoined counts, and once more for the links; the live table sizes are not known here, and it is
 * run by hand.
 */
export async function scorecard(sql: Sql, townId: string, only?: string): Promise<Scorecard> {
  const d = await declared(sql, townId);
  const settings = await townSettings(sql, townId);
  const splitBy = (settings["scorecard.split_by"] ?? {}) as Record<string, string>;
  const totalRows = await sql<{ kind: string; n: number }[]>`
    WITH ${standingCte(sql, townId)}
    SELECT e.kind, count(*)::int AS n FROM entities e
    WHERE e.town_id = ${townId} AND ${isStanding(sql, "e")} AND e.kind IN ${sql(d.kinds.length ? d.kinds : [""])}
    GROUP BY e.kind`;
  const totals: Record<string, number> = {};
  for (const k of d.kinds) totals[k] = totalRows.find((r) => r.kind === k)?.n ?? 0;

  const counts: Record<string, ScoreLine> = {};
  const wanted = (prefix: string) => !only || only.startsWith(`${prefix}:`);
  const unjoined = d.unjoined.filter((u) => !only || u.name === only);
  if (unjoined.length) {
    const parts = unjoined.map(
      (u) =>
        sql`SELECT ${u.name}::text AS name, ${
          splitBy[u.subject]
            ? sql`(SELECT r.value #>> '{}' FROM resolved r WHERE r.entity_id = e.id AND r.key = ${splitBy[u.subject]!})`
            : sql`NULL::text`
        } AS part, count(*)::int AS n FROM entities e WHERE ${unjoinedWhere(sql, townId, u)} GROUP BY 2`,
    );
    const union = parts.reduce((acc, p) => sql`${acc} UNION ALL ${p}`);
    const rows = await sql<{ name: string; part: string | null; n: number }[]>`
      WITH ${standingCte(sql, townId)}, links AS MATERIALIZED (${standingLinks(sql, townId)}) ${union}`;
    for (const u of unjoined) {
      const mine = rows.filter((r) => r.name === u.name);
      const line: ScoreLine = { count: mine.reduce((n, r) => n + r.n, 0), of: totals[u.subject] ?? 0 };
      const split = splitBy[u.subject];
      if (split) {
        // Every value the attribute has among the kind's standing things, 0 where none miss, and always `unknown`.
        const values = await sql<{ part: string | null }[]>`
          WITH ${standingCte(sql, townId)}
          SELECT DISTINCT r.value #>> '{}' AS part FROM resolved r
          JOIN entities e ON e.id = r.entity_id AND e.town_id = ${townId} AND e.kind = ${u.subject} AND ${isStanding(sql, "e")}
          WHERE r.key = ${split}`;
        const by: Record<string, number> = { unknown: 0 };
        for (const v of values) by[v.part ?? "unknown"] = 0;
        for (const r of mine) by[r.part ?? "unknown"] = (by[r.part ?? "unknown"] ?? 0) + r.n;
        line.by_kind = Object.fromEntries(Object.entries(by).sort(([a], [b]) => byText(a, b)));
      }
      counts[u.name] = line;
    }
  }

  if (wanted("disputed_link")) {
    const linkRows = await sql<{ rel: string; n: number; disputed: number }[]>`
      WITH ${standingCte(sql, townId)}, links AS (${standingLinks(sql, townId)})
      SELECT rel, count(*)::int AS n, (count(*) FILTER (WHERE confidence = 'disputed'))::int AS disputed
      FROM links GROUP BY rel`;
    for (const rel of d.rels) {
      const r = linkRows.find((x) => x.rel === rel);
      counts[`disputed_link:${rel}`] = { count: r?.disputed ?? 0, of: r?.n ?? 0 };
    }
  }

  if (wanted("disputed_value")) {
    const valueRows = await sql<{ key: string; n: number; disputed: number }[]>`
      WITH ${standingCte(sql, townId)}
      SELECT r.key, count(*)::int AS n, (count(*) FILTER (WHERE r.confidence = 'disputed'))::int AS disputed
      FROM resolved r JOIN entities e ON e.id = r.entity_id AND e.town_id = ${townId} AND ${isStanding(sql, "e")}
      GROUP BY r.key`;
    for (const key of [...new Set([...d.attributeKeys, ...valueRows.map((r) => r.key)])].sort(byText)) {
      const r = valueRows.find((x) => x.key === key);
      counts[`disputed_value:${key}`] = { count: r?.disputed ?? 0, of: r?.n ?? 0 };
    }
  }
  const sorted: Record<string, ScoreLine> = {};
  for (const k of Object.keys(counts).sort(byText)) sorted[k] = counts[k]!;
  return {
    town: townId,
    totals,
    counts: only ? Object.fromEntries(Object.entries(sorted).filter(([k]) => k === only)) : sorted,
  };
}

/**
 * The stable keys behind one count, in order, at most `limit`. A disputed link reads `FROM -> TO`. Null when
 * the town's scorecard has no count of that name. Read-only.
 */
export async function scorecardKeys(
  sql: Sql,
  townId: string,
  name: string,
  limit: number,
): Promise<{ keys: string[]; count: number } | null> {
  const line = (await scorecard(sql, townId, name)).counts[name];
  if (!line) return null;
  const cut = name.indexOf(":");
  const kind = name.slice(0, cut);
  // What follows the first ":" (a relation, or an attribute key that may hold ":" itself).
  const rest = name.slice(cut + 1);
  let keys: string[] = [];
  if (kind === "unjoined") {
    const u = (await declared(sql, townId)).unjoined.find((x) => x.name === name)!;
    keys = (
      await sql<{ stable_key: string }[]>`
        WITH ${standingCte(sql, townId)}, links AS (${standingLinks(sql, townId)})
        SELECT e.stable_key FROM entities e WHERE ${unjoinedWhere(sql, townId, u)}
        ORDER BY e.stable_key LIMIT ${limit}`
    ).map((r) => r.stable_key);
  } else if (kind === "disputed_link") {
    keys = (
      await sql<{ from_key: string; to_key: string }[]>`
        WITH ${standingCte(sql, townId)}, links AS (${standingLinks(sql, townId)})
        SELECT f.stable_key AS from_key, t.stable_key AS to_key FROM links l
        JOIN entities f ON f.id = l."from" JOIN entities t ON t.id = l."to"
        WHERE l.rel = ${rest} AND l.confidence = 'disputed' ORDER BY f.stable_key, t.stable_key LIMIT ${limit}`
    ).map((r) => `${r.from_key} -> ${r.to_key}`);
  } else {
    keys = (
      await sql<{ stable_key: string }[]>`
        WITH ${standingCte(sql, townId)}
        SELECT e.stable_key FROM resolved r
        JOIN entities e ON e.id = r.entity_id AND e.town_id = ${townId} AND ${isStanding(sql, "e")}
        WHERE r.key = ${rest} AND r.confidence = 'disputed' ORDER BY e.stable_key LIMIT ${limit}`
    ).map((r) => r.stable_key);
  }
  return { keys, count: line.count };
}

/** The scorecard as a short table for a person. */
export function formatScorecard(card: Scorecard): string {
  const names = Object.keys(card.counts);
  const w = Math.max(...names.map((n) => n.length), 5);
  const out = [`scorecard for ${card.town}`, "", "things that stand:"];
  for (const [k, n] of Object.entries(card.totals)) out.push(`  ${k}  ${n}`);
  out.push("", `${"count".padEnd(w)}  miss  of  share`);
  for (const [name, l] of Object.entries(card.counts)) {
    const share = l.of ? `${((100 * l.count) / l.of).toFixed(1)}%` : "-";
    out.push(`${name.padEnd(w)}  ${l.count}  ${l.of}  ${share}`);
    for (const [k, n] of Object.entries(l.by_kind ?? {})) out.push(`${"".padEnd(w)}    ${k}: ${n}`);
  }
  return `${out.join("\n")}\n`;
}
