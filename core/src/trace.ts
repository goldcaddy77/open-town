// Where every current fact came from: a source, or the facts it was worked out from.
// `opentown trace` prints the counts by kind and lists what is missing; publish refuses when a
// current fact has neither. Reads only.
import type { Sql } from "./db";
import { linkCounts } from "./db/intervals";
import { SEEDER_DERIVED, SEEDER_ESTIMATES } from "./resolve/seeders";
import { storedTrueDate } from "./true-date";

/** What an estimate's note says once it names its inputs: `<why>; inputs: <what>`. */
export const INPUTS_MARK = "; inputs: ";
const INPUTS_LIKE = `%${INPUTS_MARK}%`;

/**
 * A current fact is untraced when it has no source, no named inputs and the resolver wrote it. A claim a
 * pack declares in its own manifest without a source is credited to that pack version (`claims.pack_version_id`).
 * Needs `c` (claims) and `cp` (the pack of the claim's version, left-joined) and `d` (a derivation row, or none).
 */
const UNTRACED = (sql: Sql) => sql`(c.source_id IS NULL AND d.child_claim_id IS NULL
  AND (c.note IS NULL OR c.note NOT LIKE ${INPUTS_LIKE})
  AND (cp.name IS NULL OR cp.name IN (${SEEDER_DERIVED}, ${SEEDER_ESTIMATES})))`;

/** One outline an estimate was worked out from. The link table holds facts only, so the note names it. */
export interface OutlineInput {
  stable_key: string;
  role: string;
  geometry_claim_id: string;
}

/**
 * The note of an estimate with its inputs named: how many recorded facts it came from, each outline
 * by thing, role and claim, or exactly that it used nothing about this building.
 */
export function noteWithInputs(note: string, factCount: number, outlines: OutlineInput[]): string {
  if (note.includes(INPUTS_MARK)) return note;
  const parts = [
    ...(factCount ? [`${factCount} fact${factCount === 1 ? "" : "s"} (see claim_derivations)`] : []),
    ...outlines.map((o) => `outline of ${o.stable_key}, role ${o.role}, claim ${o.geometry_claim_id}`),
  ];
  return `${note}${INPUTS_MARK}${parts.length ? parts.join("; ") : "nothing about this building, a usual value for the area"}`;
}

/** The estimate method and version a claim was written by: what `recipe_version` holds. */
export const estimateRecipe = (key: string, codeVersion: string) => `estimate:${key}@${codeVersion}`;

export interface TraceLine {
  kind: string;
  facts: number;
  with_source: number;
  with_license: number;
  with_true_date: number;
  with_unknown_date: number;
  with_inputs: number;
  untraced: number;
}

export interface Untraced {
  kind: string;
  key: string;
  facts: number;
}

/**
 * `resolved` rows are the current facts. A fact is traced when it has a source, named inputs, or a note
 * that says its inputs. About 640 thousand rows in the live town; run by hand and once per publish, a
 * full read of `resolved` with one index probe per row (`claim_derivations_child`).
 */
export async function traceReport(
  sql: Sql,
  townId: string,
): Promise<{ lines: TraceLine[]; untraced: Untraced[]; untracedTotal: number }> {
  const lines = await sql<TraceLine[]>`
    SELECT e.kind, count(*)::int AS facts,
      count(c.source_id)::int AS with_source,
      count(s.license_id)::int AS with_license,
      count(${storedTrueDate(sql, "c", "cv")})::int AS with_true_date,
      count(*) FILTER (WHERE ${storedTrueDate(sql, "c", "cv")} IS NULL)::int AS with_unknown_date,
      count(*) FILTER (WHERE d.child_claim_id IS NOT NULL OR c.note LIKE ${INPUTS_LIKE})::int AS with_inputs,
      count(*) FILTER (WHERE ${UNTRACED(sql)})::int AS untraced
    FROM resolved r JOIN entities e ON e.id = r.entity_id AND e.town_id = ${townId}
    JOIN claims c ON c.id = r.claim_id
    LEFT JOIN pack_versions cv ON cv.id = c.pack_version_id LEFT JOIN packs cp ON cp.id = cv.pack_id
    LEFT JOIN sources s ON s.id = c.source_id
    LEFT JOIN LATERAL (SELECT child_claim_id FROM claim_derivations WHERE child_claim_id = c.id LIMIT 1) d ON true
    GROUP BY e.kind ORDER BY e.kind`;
  // The second read of `resolved` only when the first found something to list.
  if (!lines.some((l) => l.untraced > 0)) return { lines, untraced: [], untracedTotal: 0 };
  const untraced = await untracedFacts(sql, townId, 200);
  return { lines, untraced: untraced.rows, untracedTotal: untraced.total };
}

/** The kinds and keys of current facts with neither a source nor named inputs, most numerous first. */
export async function untracedFacts(
  sql: Sql,
  townId: string,
  limit: number,
): Promise<{ rows: Untraced[]; total: number }> {
  const rows = await sql<Untraced[]>`
    SELECT e.kind, r.key, count(*)::int AS facts
    FROM resolved r JOIN entities e ON e.id = r.entity_id AND e.town_id = ${townId}
    JOIN claims c ON c.id = r.claim_id
    LEFT JOIN pack_versions cv ON cv.id = c.pack_version_id LEFT JOIN packs cp ON cp.id = cv.pack_id
    LEFT JOIN LATERAL (SELECT child_claim_id FROM claim_derivations WHERE child_claim_id = c.id LIMIT 1) d ON true
    WHERE ${UNTRACED(sql)}
    GROUP BY e.kind, r.key ORDER BY count(*) DESC, e.kind, r.key LIMIT ${limit}`;
  return { rows, total: rows.reduce((n, r) => n + r.facts, 0) };
}

/** Publish stops here: a current fact nobody can trace must not go out. */
export async function assertTraceable(sql: Sql, townId: string): Promise<void> {
  const { rows } = await untracedFacts(sql, townId, 5);
  if (!rows.length) return;
  const sample = rows.map((r) => `${r.kind} ${r.key} (${r.facts})`).join(", ");
  throw new Error(
    `publish refused: current facts with neither a source nor named inputs, e.g. ${sample}; run opentown trace`,
  );
}

/**
 * Links by relation and the pack that wrote them, with the sources of the layers of that pack that declare
 * the linking kind: a link has no source column of its own. Only the links that count now (an active,
 * enabled pack version, not retracted), the same test the resolver uses.
 */
export async function linkTrace(
  sql: Sql,
  townId: string,
): Promise<{ rel: string; pack: string; version: string; sources: string[]; links: number }[]> {
  return sql`
    SELECT l.rel, p.name AS pack, v.version, count(DISTINCT l.id)::int AS links,
      COALESCE(array_agg(DISTINCT s.key) FILTER (WHERE s.key IS NOT NULL), '{}') AS sources
    FROM entity_links l JOIN entities f ON f.id = l.from_entity_id AND f.town_id = ${townId}
    JOIN pack_versions v ON v.id = l.pack_version_id AND v.status <> 'revoked'
    JOIN packs p ON p.id = v.pack_id
    JOIN town_packs tp ON tp.town_id = ${townId} AND tp.pack_id = v.pack_id AND tp.enabled AND ${linkCounts(sql, "l", "tp")}
    LEFT JOIN layers ly ON ly.pack_version_id = l.pack_version_id AND ly.entity_kind = f.kind
    LEFT JOIN sources s ON s.id = ly.source_id
    GROUP BY l.rel, p.name, v.id, v.version ORDER BY l.rel, p.name, v.version`;
}

export function formatTrace(
  r: Awaited<ReturnType<typeof traceReport>>,
  links: Awaited<ReturnType<typeof linkTrace>>,
): string {
  const head = ["kind", "facts", "source", "license", "true date", "unknown date", "inputs", "untraced"];
  const body = r.lines.map((l) => [
    l.kind,
    l.facts,
    l.with_source,
    l.with_license,
    l.with_true_date,
    l.with_unknown_date,
    l.with_inputs,
    l.untraced,
  ]);
  const w = head.map((h, i) => Math.max(h.length, ...body.map((b) => String(b[i]).length)));
  const row = (cells: (string | number)[]) =>
    cells
      .map((c, i) => String(c).padEnd(w[i]!))
      .join("  ")
      .trimEnd();
  const out = [row(head), ...body.map(row), "", "links, by relation and the pack that wrote them:"];
  for (const l of links)
    out.push(`  ${l.rel}  ${l.links}  ${l.pack}@${l.version}  sources: ${l.sources.join(", ") || "none"}`);
  out.push(
    "",
    r.untraced.length
      ? `untraced facts (${r.untracedTotal} in the first ${r.untraced.length} kinds and keys):`
      : "untraced facts: none",
  );
  for (const u of r.untraced) out.push(`  ${u.kind}  ${u.key}  ${u.facts}`);
  return `${out.join("\n")}\n`;
}
