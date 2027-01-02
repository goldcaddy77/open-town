// Resolve: claims from a town's active pack versions to one winning value per (entity, key) and
// one geometry per (entity, role), plus derived values, estimates and the generic checks.
// Derive and estimate output are derived data: written as claims of a seeder pack version keyed by
// a fingerprint of their inputs and code, so a rule fix re-derives everywhere and nothing is edited.

import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Confidence,
  type DeriveRule,
  evidenceOrderSql,
  type Method,
  type PackManifest,
  PlanSize,
  projector,
  type TrueDatePrecision,
} from "@opentown/contracts";
import { cutArea, picksEntities } from "../areas";
import { HOUSE_CLAIM_KEYS, type HouseClaimRow, type PlanSource } from "../compose/estimate-house";
import type { Sql } from "../db";
import {
  claimCounts,
  claimOpen,
  GEOMETRY_COUNTS_TEXT,
  geometryCounts,
  lazyEvent,
  linkCounts,
  sha256Hex,
  stableStringify,
} from "../db/intervals";
import { type EstimateInput, estimate, type PoleInput } from "../estimators";
import { diffEstimates, type EstimateState, estimateId } from "../estimators/diff";
import { pointInRing } from "../estimators/entrances";
import { ringCentre, roadBearing, snapFront } from "../estimators/front";
import type { AddressPoint, HomeRecord } from "../estimators/homes";
import { isStreetThing, placeTown, type TownRoad } from "../estimators/road-place";
import { loadRedactor } from "../privacy/redactions";
import { readThingClaims } from "../publish/corrections";
import { sourceRefs, standingSources, withheldOf } from "../terms";
import { estimateRecipe, INPUTS_MARK, noteWithInputs, type OutlineInput } from "../trace";
import { newestDate, storedPrecisionText, storedTrueDate, storedTrueDateText } from "../true-date";
import {
  type CorrectionReview,
  isSpoken,
  type ReviewClaim,
  type ReviewOptions,
  reviewCorrections,
  weighedMethod,
} from "./corrections";
import { type EraCandidate, madeBeforeBuilt, weighByEra } from "./currency";
import type { EntriesWinner } from "./entries";
import { GONE_KEYS, GONE_NOTE, settleGone } from "./gone";
import { boxOf, Grid } from "./grid";
import { joinLabels, sameStreet } from "./join";
import { compare, type Winner } from "./pick";
import { buildRoadGrid, nearRoads, type RoadRow } from "./roads";
import { isSeederPack, mergeSettings, SEEDER_DERIVED, SEEDER_ESTIMATES } from "./seeders";
import { type WeighRow, type WeighRules, weighAll } from "./weigh";

export interface ResolveResult {
  runId: string;
  entities: number;
  values: number;
  /** Resolved rows written because their value changed, and rows deleted because nothing resolves them any more. */
  written: number;
  removed: number;
  flagged: number;
  /** Corrections the town has caught up with, left out of the values. */
  retired: number;
  /** Corrections a newer town record disagrees with: kept, and listed for a person. */
  conflicts: number;
}

/** The house composer and its contract are part of what an estimate was made with. */
const CODE_DIRS = ["compose"];
const CODE_OUTSIDE = ["../../contracts/src/house.ts", "../../contracts/src/blocks.ts"];
const CODE_FILES = [
  "areas.ts",
  "trace.ts",
  "true-date.ts",
  "resolve/index.ts",
  "resolve/pick.ts",
  "resolve/join.ts",
  "resolve/grid.ts",
  "resolve/roads.ts",
  "resolve/corrections.ts",
  "resolve/seeders.ts",
  "resolve/entries.ts",
  "resolve/gone.ts",
  "estimators/index.ts",
  "estimators/diff.ts",
  "estimators/homes.ts",
  "estimators/entrances.ts",
  "estimators/road-place.ts",
  "estimators/parts.ts",
  "estimators/poles.ts",
  "estimators/wires.ts",
  "estimators/front.ts",
];
export function codeFingerprint(): string {
  const h = createHash("sha256");
  for (const f of CODE_FILES) h.update(readFileSync(join(import.meta.dir, "..", f)));
  for (const d of CODE_DIRS)
    for (const f of readdirSync(join(import.meta.dir, "..", d)).sort())
      if (f.endsWith(".ts")) h.update(f).update(readFileSync(join(import.meta.dir, "..", d, f)));
  for (const f of CODE_OUTSIDE) h.update(readFileSync(join(import.meta.dir, "..", f)));
  return h.digest("hex");
}

export interface ClaimRow {
  id: string;
  entity_id: string;
  key: string;
  value: unknown;
  method: Method;
  confidence: Confidence;
  as_of: string | null;
  /** The day the source last edited the record: when a correction is reviewed, never what the fact's date is. */
  edited_on?: string | null;
  pack_kind?: string;
  precedence: number;
  source_key: string | null;
  source_id: string | null;
  pack: string;
  /** The source says there is no such thing. */
  asserted_absent: boolean;
  /** A list's own "gone" for the thing: weighed by date against every observation, never by strength. */
  gone?: boolean;
  value_hash?: string | null;
  base_value_hash?: string | null;
  /** How much of a span the fact's date stands for: a year, a month; a day when the layer says nothing. */
  precision?: TrueDatePrecision;
  /** The owner's own word: a correction from a source the town names as spoken. Set by hand. */
  spoken?: boolean;
  /** The method the claim was stored with, before a correction by anyone but the owner was weighed as `seen`. */
  stated_method?: Method;
}

async function activeVersions(sql: Sql, townId: string) {
  return sql<
    { id: string; precedence: number; name: string; content_sha256: string; manifest: PackManifest }[]
  >`
    SELECT v.id, tp.precedence, p.name, v.content_sha256, v.manifest
    FROM town_packs tp JOIN pack_versions v ON v.id = tp.active_version_id JOIN packs p ON p.id = tp.pack_id
    WHERE tp.town_id = ${townId} AND tp.enabled AND v.status <> 'revoked'
    ORDER BY p.name`;
}

export async function townSettings(sql: Sql, townId: string): Promise<Record<string, unknown>> {
  const versions = await activeVersions(sql, townId);
  // Core defaults first, then every other pack's settings by ascending precedence: the town wins.
  return mergeSettings(versions);
}

/** The refs of the sources that share a key with another pack's source and differ in what may be published: `pack:key`. */
async function qualifiedRefs(sql: Sql, townId: string): Promise<Map<string, string>> {
  const standing = await standingSources(sql, townId);
  const key = new Map(standing.map((r) => [r.id, r.key]));
  return new Map([...sourceRefs(standing)].filter(([id, ref]) => ref !== key.get(id)));
}

export async function loadClaims(sql: Sql, townId: string, excludeSeeders: boolean): Promise<ClaimRow[]> {
  const refs = await qualifiedRefs(sql, townId);
  const rows = await sql<ClaimRow[]>`
    SELECT c.id, c.entity_id, c.key, c.value, c.method, c.confidence, to_char(${storedTrueDate(sql, "c", "v")}, 'YYYY-MM-DD') AS as_of,
      to_char(CASE WHEN p.name = ${SEEDER_DERIVED} THEN GREATEST(s.source_updated_at, (
          SELECT max(ps.source_updated_at) FROM claim_derivations d
          JOIN claims pc ON pc.id = d.parent_claim_id JOIN sources ps ON ps.id = pc.source_id
          WHERE d.child_claim_id = c.id)) ELSE s.source_updated_at END AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS edited_on,
      tp.precedence, s.key AS source_key, c.source_id, p.name AS pack, p.kind AS pack_kind, c.asserted_absent,
      c.value_hash, c.base_value_hash, ${sql.unsafe(storedPrecisionText("c", "v"))} AS precision,
      (c.note = ${GONE_NOTE} AND c.key IN ${sql([...GONE_KEYS])} AND c.value = 'false'::jsonb) AS gone
    FROM claims c
    JOIN entities e ON e.id = c.entity_id AND e.town_id = ${townId} AND e.valid_to_window IS NULL
    JOIN pack_versions v ON v.id = c.pack_version_id AND v.status <> 'revoked'
    JOIN town_packs tp ON tp.town_id = ${townId} AND tp.pack_id = v.pack_id AND tp.enabled AND ${claimCounts(sql, "c", "tp")}
    JOIN packs p ON p.id = v.pack_id
    LEFT JOIN sources s ON s.id = c.source_id
    WHERE NOT (${excludeSeeders} AND p.kind = 'core' AND (p.name = ${SEEDER_DERIVED} OR p.name = ${SEEDER_ESTIMATES}))
      AND (p.name <> ${SEEDER_ESTIMATES} OR (${CURRENT_ESTIMATE_CLAIM(sql)}))`;
  if (refs.size)
    for (const r of rows) if (r.source_id && refs.has(r.source_id)) r.source_key = refs.get(r.source_id)!;
  // A correction the owner speaks keeps its method and is set by hand; anyone else's is weighed as seen.
  const spoken = spokenSources(await townSettings(sql, townId));
  for (const r of rows) {
    r.stated_method = r.method;
    r.spoken = isSpoken(r.source_key, spoken);
    r.method = weighedMethod(r.method, r.pack_kind, isSpoken(r.source_key, spoken));
  }
  return await withGoneSettled(sql, townId, rows);
}

/**
 * Applies the gone rule (see `settleGone`). The outlines' dates are read only for the things that have a
 * gone fact, in batches, and a pin on the key is looked up only when there is one.
 */
async function withGoneSettled(sql: Sql, townId: string, rows: ClaimRow[]): Promise<ClaimRow[]> {
  const ids = [...new Set(rows.filter((r) => r.gone).map((r) => r.entity_id))];
  if (!ids.length) return rows;
  const outlines = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 5000) {
    const found = await sql<{ entity_id: string; seen: string }[]>`
      SELECT g.entity_id, to_char(max(${storedTrueDate(sql, "g", "v")}), 'YYYY-MM-DD') AS seen
      FROM geometry_claims g
      JOIN pack_versions v ON v.id = g.pack_version_id AND v.status <> 'revoked'
      JOIN town_packs tp ON tp.town_id = ${townId} AND tp.pack_id = v.pack_id AND tp.enabled AND ${geometryCounts(sql, "g", "tp")}
      WHERE g.entity_id = ANY(${ids.slice(i, i + 5000)}::uuid[])
      GROUP BY g.entity_id`;
    for (const f of found) if (f.seen) outlines.set(f.entity_id, f.seen);
  }
  const pins = new Set((await loadPins(sql, townId)).values());
  return settleGone(rows, outlines, pins);
}

/**
 * Estimates are written only when they change, so a (entity, key) can hold several estimate claims:
 * the newest is the one that counts, and a withdrawal (a null value) leaves none.
 */
const CURRENT_ESTIMATE_CLAIM = (
  sql: Sql,
) => sql`c.value <> 'null'::jsonb AND (c.asserted_seq IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM claims n WHERE n.entity_id = c.entity_id AND n.key = c.key
      AND n.pack_version_id = c.pack_version_id
      AND (n.created_at, n.id) > (c.created_at, c.id)))`;

/**
 * What the town's estimates say now, per (entity, key), for the diff: the rows the active version wrote
 * without an interval, and every estimate interval still open, whichever version holds it (the history
 * backfill folds a fact that outlasted many versions into the row of the first).
 */
async function currentEstimates(
  sql: Sql,
  townId: string,
  versionId: string,
): Promise<Map<string, EstimateState>> {
  const rows = await sql<
    { entity_id: string; key: string; value: unknown; method: string; confidence: string; traced: boolean }[]
  >`
    SELECT c.entity_id, c.key, c.value, c.method, c.confidence,
      COALESCE(c.note LIKE ${`%${INPUTS_MARK}%`} AND c.recipe_version LIKE 'estimate:%', false) AS traced FROM claims c
    JOIN pack_versions v ON v.id = c.pack_version_id AND v.status <> 'revoked'
    JOIN packs p ON p.id = v.pack_id AND p.name = ${SEEDER_ESTIMATES}
    JOIN entities e ON e.id = c.entity_id AND e.town_id = ${townId}
    WHERE ${CURRENT_ESTIMATE_CLAIM(sql)}
      AND ((c.asserted_seq IS NULL AND c.pack_version_id = ${versionId}) OR (c.asserted_seq IS NOT NULL AND ${claimOpen(sql, "c")}))`;
  return new Map(
    rows.map(
      (r) =>
        [
          estimateId(r.entity_id, r.key),
          { value: r.value, method: r.method, confidence: r.confidence, traced: r.traced },
        ] as const,
    ),
  );
}

/** The outlines the entities stand on, by thing, role and claim: what an estimate's note names. */
async function outlinesOf(sql: Sql, ids: string[]): Promise<Map<string, OutlineInput[]>> {
  const out = new Map<string, OutlineInput[]>();
  for (let i = 0; i < ids.length; i += 5000) {
    const rows = await sql<(OutlineInput & { entity_id: string })[]>`
      SELECT rg.entity_id, e.stable_key, rg.role, rg.geometry_claim_id::text AS geometry_claim_id
      FROM resolved_geometry rg JOIN entities e ON e.id = rg.entity_id
      WHERE rg.entity_id = ANY(${ids.slice(i, i + 5000)}::uuid[]) ORDER BY rg.entity_id, rg.role`;
    for (const r of rows) out.set(r.entity_id, [...(out.get(r.entity_id) ?? []), r]);
  }
  return out;
}

/**
 * Closes the open estimate intervals the run replaces or withdraws, at the run's one event.
 * Returns the (entity, key) pairs it closed.
 */
async function closeEstimates(
  sql: Sql,
  townId: string,
  versionId: string,
  changed: { entity_id: string; key: string }[],
  seq: () => Promise<string>,
  replacedIds: string[] = [],
): Promise<Set<string>> {
  const closed = new Set<string>();
  if (!changed.length) return closed;
  for (let i = 0; i < changed.length; i += 5000) {
    const b = changed.slice(i, i + 5000);
    const open = await sql<{ id: string; entity_id: string; key: string }[]>`
      SELECT c.id, c.entity_id, c.key FROM claims c
      JOIN pack_versions v ON v.id = c.pack_version_id AND v.status <> 'revoked'
      JOIN packs p ON p.id = v.pack_id AND p.name = ${SEEDER_ESTIMATES}
      JOIN entities e ON e.id = c.entity_id AND e.town_id = ${townId}
      JOIN unnest(${b.map((r) => r.entity_id)}::uuid[], ${b.map((r) => r.key)}::text[]) AS t(e, k)
        ON t.e = c.entity_id AND t.k = c.key
      WHERE c.asserted_seq IS NOT NULL AND ${claimOpen(sql, "c")}`;
    if (!open.length) continue;
    const at = await seq();
    for (const r of open) {
      closed.add(estimateId(r.entity_id, r.key));
      replacedIds.push(r.id);
    }
    await sql`INSERT INTO claim_retractions (claim_id, retracted_seq, reason, pack_version_id)
      SELECT id, ${at}::bigint, 'estimate changed', ${versionId}::uuid FROM unnest(${open.map((r) => r.id)}::uuid[]) AS t(id)
      ON CONFLICT (claim_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
        pack_version_id = EXCLUDED.pack_version_id`;
  }
  return closed;
}

/**
 * Deletes the estimates a run replaced, once the resolved rows no longer name them. A guess that something
 * still points at (a pin) stays, closed. The cleanup switch is on for this transaction only, and only a
 * claim of the estimates pack passes the append-only guard (see 0003_estimate_cleanup.sql).
 */
export async function dropReplacedEstimates(tx: Sql, ids: readonly string[]): Promise<number> {
  if (!ids.length) return 0;
  await tx`SELECT set_config('opentown.estimate_cleanup', 'on', true)`;
  let dropped = 0;
  for (let i = 0; i < ids.length; i += 5000) {
    const gone = await tx`DELETE FROM claims c WHERE c.id = ANY(${ids.slice(i, i + 5000)}::uuid[])
      AND NOT EXISTS (SELECT 1 FROM resolved r WHERE r.claim_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM resolution_pins x WHERE x.claim_id = c.id)
      RETURNING c.id`;
    dropped += gone.length;
  }
  await tx`SELECT set_config('opentown.estimate_cleanup', 'off', true)`;
  return dropped;
}

/** The claims that count: a correction the town has caught up with is left out. */
export function withoutRetired(rows: ClaimRow[], review: CorrectionReview): ClaimRow[] {
  if (!review.retired.length) return rows;
  const gone = new Set(review.retired.map((r) => r.correction_id));
  return rows.filter((r) => !gone.has(r.id));
}

/** A copy laid over a resolved value: the better-ranked one wins. By-entry keys are rebuilt from raw claims instead. */
function overlay(own: Winner | undefined, copy: Winner): Winner {
  if (!own) return copy;
  return compare(copy, own) < 0 ? copy : own;
}

function resolveAll(
  rows: WeighRow[],
  pins: Map<string, string>,
  byEntry: ReadonlySet<string> = new Set(),
  rules: WeighRules = {},
): Map<string, Map<string, Winner | EntriesWinner>> {
  return weighAll(rows, pins, byEntry, rules);
}

/**
 * Lays the kept seen values and corrections over the town-only base values. A home with one is weighed again, all
 * its claims (the derived copies too), by the function the final pass uses, and its whole map is replaced by the
 * result: the estimates read what the final pass settles on, keys it dropped included. Returns those homes.
 */
export function layerSeen(
  base: Map<string, Map<string, Winner | EntriesWinner>>,
  kept: WeighRow[],
  derived: WeighRow[],
  pins: Map<string, string>,
  byEntry: ReadonlySet<string>,
  rules: WeighRules,
): Set<string> {
  const entities = new Set(kept.filter((r) => r.method === "seen").map((r) => r.entity_id));
  if (!entities.size) return entities;
  const settled = resolveAll(
    [...kept, ...derived].filter((r) => entities.has(r.entity_id)),
    pins,
    byEntry,
    rules,
  );
  for (const entity of entities) base.set(entity, settled.get(entity) ?? new Map());
  return entities;
}

/** The sources a town names as the owner's own word: what they say stays until they change it. */
export function spokenSources(settings: Record<string, unknown>): ReadonlySet<string> {
  const v = settings["corrections.spoken_sources"];
  return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
}

/**
 * Houses a town has named as reviewed (`era.reviewed_houses`, stable keys, or `"*"` for all): only for these
 * may a fact made before the house was built rank below one made after. A town's build year can be the year of a renovation.
 */
export function reviewedHouses(
  settings: Record<string, unknown>,
  stableKeyOf: ReadonlyMap<string, string>,
): (entityId: string) => boolean {
  const v = settings["era.reviewed_houses"];
  if (v === "*") return () => true;
  const named = new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return (id) => named.has(stableKeyOf.get(id) ?? "");
}

/** Creates (or finds) the seeder pack version for this fingerprint and makes it the town's active one. */
async function seederVersion(
  sql: Sql,
  townId: string,
  name: string,
  fingerprint: string,
): Promise<{ id: string; fresh: boolean }> {
  const version = `0.0.0-${townId}.${fingerprint.slice(0, 16)}`;
  const [p] = await sql<
    { id: string }[]
  >`INSERT INTO packs (name, kind, title) VALUES (${name}, 'core', ${name})
    ON CONFLICT (name) DO UPDATE SET title = EXCLUDED.title RETURNING id`;
  const [existing] = await sql<
    { id: string }[]
  >`SELECT id FROM pack_versions WHERE pack_id = ${p!.id} AND version = ${version}`;
  let id = existing?.id;
  if (!id) {
    const manifest = { name, version, kind: "core", title: name, generated: true };
    const [v] = await sql<
      { id: string }[]
    >`INSERT INTO pack_versions (pack_id, version, manifest, manifest_sha256, content_sha256, status)
      VALUES (${p!.id}, ${version}, ${sql.json(manifest)}, ${fingerprint}, ${fingerprint}, 'active') RETURNING id`;
    id = v!.id;
  }
  await sql`INSERT INTO town_packs (town_id, pack_id, active_version_id, precedence) VALUES (${townId}, ${p!.id}, ${id}, 0)
    ON CONFLICT (town_id, pack_id) DO UPDATE SET active_version_id = EXCLUDED.active_version_id`;
  return { id, fresh: !existing };
}

/**
 * The town's derived values: the version the town has active is reused while its fingerprint holds;
 * any other fingerprint (a new one, or one seen before) is fresh, so the open rows are reconciled
 * against what this fingerprint derives and a return to an earlier state restores it.
 */
async function derivedVersion(
  sql: Sql,
  townId: string,
  fingerprint: string,
): Promise<{ id: string; fresh: boolean }> {
  const [current] = await sql<{ id: string; content_sha256: string }[]>`
    SELECT v.id, v.content_sha256 FROM town_packs tp JOIN packs p ON p.id = tp.pack_id
    JOIN pack_versions v ON v.id = tp.active_version_id
    WHERE tp.town_id = ${townId} AND p.name = ${SEEDER_DERIVED} AND v.status = 'active'`;
  if (current?.content_sha256 === fingerprint) return { id: current.id, fresh: false };
  const v = await seederVersion(sql, townId, SEEDER_DERIVED, fingerprint);
  return { id: v.id, fresh: true };
}

/**
 * The town's estimates live in one pack version that outlasts code and input changes: a run writes
 * only the differences into it. The fingerprint it last ran with is kept on the version, and a new
 * town (or a town still on a fingerprint-named version) keeps using the version it has.
 */
async function estimatesVersion(
  sql: Sql,
  townId: string,
  fingerprint: string,
): Promise<{ id: string; fresh: boolean }> {
  const [current] = await sql<{ id: string; content_sha256: string }[]>`
    SELECT v.id, v.content_sha256 FROM town_packs tp JOIN packs p ON p.id = tp.pack_id
    JOIN pack_versions v ON v.id = tp.active_version_id
    WHERE tp.town_id = ${townId} AND p.name = ${SEEDER_ESTIMATES} AND v.status = 'active'`;
  if (!current) return seederVersion(sql, townId, SEEDER_ESTIMATES, fingerprint);
  if (current.content_sha256 === fingerprint) return { id: current.id, fresh: false };
  await sql`UPDATE pack_versions SET manifest_sha256 = ${fingerprint}, content_sha256 = ${fingerprint} WHERE id = ${current.id}`;
  return { id: current.id, fresh: true };
}

interface ClaimOut {
  entity_id: string;
  key: string;
  value: unknown;
  method: Method;
  confidence: Confidence;
  note?: string;
  source_id?: string | null;
  as_of?: string | null;
  parents?: string[];
  base_hash?: string;
  /** The method and version that wrote it; the call's `recipe` when absent. */
  recipe?: string;
}

/**
 * Writes derived or estimated claims, each with the edges to the claims it came from. Returns the ids
 * written, in order. `recipe` names the code that produced them.
 */
async function writeClaims(
  sql: Sql,
  versionId: string,
  rows: ClaimOut[],
  recipe: string,
  seq?: () => Promise<string>,
) {
  const ids = rows.map(() => randomUUID());
  if (!rows.length) return ids;
  for (let i = 0; i < rows.length; i += 5000) {
    const b = rows.slice(i, i + 5000);
    const at = seq ? await seq() : null;
    await sql`INSERT INTO claims (id, entity_id, key, value, pack_version_id, method, confidence, note, source_id, as_of,
        value_hash, base_value_hash, recipe_version, asserted_seq, source_namespace, external_id)
      SELECT id, e, k, v::jsonb, ${versionId}::uuid, m, c, n, src, d, opentown_value_hash(v::jsonb), bh, COALESCE(rc, ${recipe}), ${at}::bigint,
        'resolve', ${seq ? "resolve" : null}
      FROM unnest(${ids.slice(i, i + 5000)}::uuid[], ${b.map((r) => r.entity_id)}::uuid[], ${b.map((r) => r.key)}::text[], ${b.map((r) => JSON.stringify(r.value))}::text[],
        ${b.map((r) => r.method)}::text[], ${b.map((r) => r.confidence)}::text[], ${b.map((r) => r.note ?? null)}::text[],
        ${b.map((r) => r.source_id ?? null)}::uuid[], ${b.map((r) => r.as_of ?? null)}::date[], ${b.map((r) => r.base_hash ?? null)}::text[], ${b.map((r) => r.recipe ?? null)}::text[])
        AS t(id, e, k, v, m, c, n, src, d, bh, rc)`;
  }
  const edges = rows.flatMap((r, i) => (r.parents ?? []).map((p) => [p, ids[i]!] as const));
  for (let i = 0; i < edges.length; i += 10000) {
    const b = edges.slice(i, i + 10000);
    await sql`INSERT INTO claim_derivations (parent_claim_id, child_claim_id)
      SELECT p, c FROM unnest(${b.map((e) => e[0])}::uuid[], ${b.map((e) => e[1])}::uuid[]) AS t(p, c)
      ON CONFLICT DO NOTHING`;
  }
  return ids;
}

/**
 * Writes the derived values of a new fingerprint as intervals. A value the town's derived pack already
 * holds open (same entity, key, value, method and confidence) is not written again; one it holds that
 * the new run no longer derives is closed by a retraction row at the same seq.
 */
async function writeDerived(
  sql: Sql,
  townId: string,
  versionId: string,
  all: ClaimOut[],
  recipe: string,
): Promise<{ written: number; retracted: number; ids: (string | null)[] }> {
  // Two rules may derive the same fact for one entity: it is one row.
  const seen = new Map<string, number>();
  const rows: ClaimOut[] = [];
  const slot = all.map((r) => {
    const k = stableStringify([r.entity_id, r.key, r.value, r.method, r.confidence]);
    let at = seen.get(k);
    if (at === undefined) {
      at = rows.push(r) - 1;
      seen.set(k, at);
    } else if (r.parents?.length) {
      const have = rows[at]!;
      rows[at] = {
        ...have,
        as_of: newestDate([have.as_of, r.as_of]),
        parents: [...new Set([...(have.parents ?? []), ...r.parents])],
      };
    }
    return at;
  });
  await sql`DROP TABLE IF EXISTS pg_temp.stage_derived`;
  await sql`CREATE TEMP TABLE stage_derived (i int, vh text, e uuid, k text, m text, c text, d date) ON COMMIT DROP`;
  for (let i = 0; i < rows.length; i += 5000) {
    const b = rows.slice(i, i + 5000);
    await sql`INSERT INTO stage_derived (i, vh, e, k, m, c, d)
      SELECT i, opentown_value_hash(v::jsonb), e, k, m, c, d
      FROM unnest(${b.map((_, j) => i + j)}::int[], ${b.map((r) => JSON.stringify(r.value))}::text[], ${b.map((r) => r.entity_id)}::uuid[],
        ${b.map((r) => r.key)}::text[], ${b.map((r) => r.method)}::text[], ${b.map((r) => r.confidence)}::text[],
        ${b.map((r) => r.as_of ?? null)}::date[]) AS t(i, v, e, k, m, c, d)`;
  }
  await sql`CREATE INDEX ON stage_derived (e, k, vh)`;
  const open = sql`
    SELECT x.id FROM claims x
    JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.status <> 'revoked'
    JOIN pack_versions nv ON nv.id = ${versionId}::uuid AND nv.pack_id = xv.pack_id
    JOIN entities ex ON ex.id = x.entity_id AND ex.town_id = ${townId}
    WHERE x.asserted_seq IS NOT NULL AND x.source_namespace = 'resolve'
      AND ${claimOpen(sql, "x")}`;
  // Rows already open that the new run repeats, with the same date, are kept; the others are retracted.
  // A derived fact takes the newest date of the facts it came from, so a newer date closes it and opens it again.
  const keep = await sql<{ i: number }[]>`
    SELECT s.i FROM stage_derived s WHERE EXISTS (
      SELECT 1 FROM claims x WHERE x.id IN (${open}) AND x.entity_id = s.e AND x.key = s.k
        AND x.value_hash = s.vh AND x.method = s.m AND x.confidence = s.c AND x.as_of IS NOT DISTINCT FROM s.d)`;
  const kept = new Set(keep.map((r) => r.i));
  const closing = await sql<{ n: number; same_value: number }[]>`
    SELECT count(*)::int AS n,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM stage_derived s WHERE x.entity_id = s.e AND x.key = s.k
        AND x.value_hash = s.vh AND x.method = s.m AND x.confidence = s.c))::int AS same_value
    FROM claims x WHERE x.id IN (${open}) AND NOT EXISTS (
      SELECT 1 FROM stage_derived s WHERE x.entity_id = s.e AND x.key = s.k
        AND x.value_hash = s.vh AND x.method = s.m AND x.confidence = s.c AND x.as_of IS NOT DISTINCT FROM s.d)`;
  // Only dates moved (every row opened again closes one of the same value): no beat of the town's story, so it is not shown.
  const dateOnly =
    closing[0]!.n > 0 &&
    closing[0]!.same_value === closing[0]!.n &&
    rows.length - kept.size === closing[0]!.n;
  const seq = lazyEvent(sql, {
    townId,
    kind: "estimator_update",
    title: "derived values",
    packVersionId: versionId,
    visible: !dateOnly,
  });
  const fresh = rows.filter((_, i) => !kept.has(i));
  // The real id of the open claim for each value, whether kept or just written: estimates and
  // corrections name these as parents.
  const idsOf = async () => {
    const found = await sql<{ i: number; id: string }[]>`
      SELECT DISTINCT ON (s.i) s.i, x.id FROM stage_derived s
      JOIN claims x ON x.entity_id = s.e AND x.key = s.k AND x.value_hash = s.vh AND x.method = s.m AND x.confidence = s.c
        AND x.as_of IS NOT DISTINCT FROM s.d
      WHERE x.id IN (${open})`;
    const byRow = new Map(found.map((f) => [f.i, f.id]));
    return { byRow, ids: slot.map((i) => byRow.get(i) ?? null) };
  };
  // A kept claim whose winning parents changed gets the new edges too, so an erasure cascade finds it.
  const linkKept = async () => {
    const { byRow, ids } = await idsOf();
    const edges = [...kept].flatMap((i) => {
      const id = byRow.get(i);
      return id ? (rows[i]!.parents ?? []).map((p) => [p, id] as const) : [];
    });
    for (let i = 0; i < edges.length; i += 10000) {
      const b = edges.slice(i, i + 10000);
      await sql`INSERT INTO claim_derivations (parent_claim_id, child_claim_id)
        SELECT p, c FROM unnest(${b.map((e) => e[0])}::uuid[], ${b.map((e) => e[1])}::uuid[]) AS t(p, c)
        ON CONFLICT DO NOTHING`;
    }
    return ids;
  };
  if (!fresh.length && !closing[0]!.n) return { written: 0, retracted: 0, ids: await linkKept() };
  const at = await seq();
  const r = await sql`INSERT INTO claim_retractions (claim_id, retracted_seq, reason, pack_version_id)
    SELECT x.id, ${at}::bigint, 'no longer derived', ${versionId}::uuid FROM claims x WHERE x.id IN (${open}) AND NOT EXISTS (
      SELECT 1 FROM stage_derived s WHERE x.entity_id = s.e AND x.key = s.k
        AND x.value_hash = s.vh AND x.method = s.m AND x.confidence = s.c AND x.as_of IS NOT DISTINCT FROM s.d)
    ON CONFLICT (claim_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
      pack_version_id = EXCLUDED.pack_version_id`;
  await writeClaims(sql, versionId, fresh, recipe, seq);
  // A pin on a derived fact that was closed and opened again with a newer date moves to the new one.
  await sql`UPDATE resolution_pins p SET claim_id = n.id
    FROM claim_retractions rr JOIN claims o ON o.id = rr.claim_id, claims n
    WHERE p.claim_id = o.id AND rr.retracted_seq = ${at}::bigint
      AND n.entity_id = o.entity_id AND n.key = o.key AND n.value_hash = o.value_hash AND n.method = o.method
      AND n.confidence = o.confidence AND n.source_namespace = o.source_namespace AND n.asserted_seq = ${at}::bigint
      AND n.pack_version_id = ${versionId}::uuid`;
  return { written: fresh.length, retracted: r.count, ids: await linkKept() };
}

const STREET_KEY = "address.street";

/** The street name a record's value carries, as text. */
const streetOf = (base: Map<string, Map<string, Winner>>, id: string, key: string) => {
  const v = base.get(id)?.get(key)?.value;
  return typeof v === "string" && v.trim() ? v : null;
};

/** Buildings whose joined records sit on more than one street: the corners. */
export function cornerBuildings(
  rules: DeriveRule[],
  kinds: Map<string, string>,
  links: { from: string; to: string; rel: string }[],
  base: Map<string, Map<string, Winner>>,
): string[] {
  const joined = new Set(
    rules.filter((r) => r.rule === "join_distinct").map((r) => `${r.via}\u0000${r.entity_kind}`),
  );
  const streets = new Map<string, Set<string>>();
  for (const l of links) {
    if (!joined.has(`${l.rel}\u0000${kinds.get(l.from)}`)) continue;
    const st = streetOf(base, l.to, STREET_KEY);
    if (!st) continue;
    let set = streets.get(l.from);
    if (!set) streets.set(l.from, (set = new Set()));
    set.add(st.trim().toUpperCase().replace(/\s+/g, " "));
  }
  return [...streets].filter(([, set]) => set.size > 1).map(([id]) => id);
}

/**
 * For each building, the name of the street it faces: the nearest road's name. A corner building
 * joins only the address points on this street, so its title stays short.
 */
async function facingStreets(
  sql: Sql,
  townId: string,
  roadKinds: string[],
  base: Map<string, Map<string, Winner>>,
  ids: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length || !roadKinds.length) return out;
  const rows = await sql<{ id: string; road: string | null }[]>`
    SELECT b.id::text AS id, (
      SELECT rg.entity_id::text FROM resolved_geometry rg
      JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind IN ${sql(roadKinds)}
      ORDER BY rg.geom <-> fp.geom LIMIT 1) AS road
    FROM unnest(${ids}::uuid[]) AS b(id)
    JOIN LATERAL (SELECT geom FROM resolved_geometry WHERE entity_id = b.id AND role = 'footprint' LIMIT 1) fp ON true`;
  for (const r of rows) {
    const name = r.road ? streetOf(base, r.road, "road.name") : null;
    if (name) out.set(r.id, name);
  }
  return out;
}

/** What the estimators see: values that exist. A key settled as absent is simply not there. */
function withoutAbsent(base: Map<string, Map<string, Winner>>): Map<string, Map<string, Winner>> {
  return new Map(
    [...base].map(([e, m]) => [e, new Map([...m].filter(([, w]) => !w.asserted_absent))] as const),
  );
}

export function applyDerive(
  rules: DeriveRule[],
  kinds: Map<string, string>,
  links: { from: string; to: string; rel: string }[],
  base: Map<string, Map<string, Winner>>,
  /** The street each building faces, where known (see `facingStreets`). */
  facing: Map<string, string> = new Map(),
) {
  const out: {
    entity_id: string;
    key: string;
    value: unknown;
    method: Method;
    confidence: Confidence;
    note?: string;
    source_id?: string | null;
    as_of?: string | null;
    edited_on?: string | null;
    /** The claims this value was copied or joined from, and a hash of their values. */
    parents?: string[];
    base_hash?: string;
  }[] = [];
  for (const rule of rules) {
    const targets = new Map<string, string[]>();
    for (const l of links)
      if (
        l.rel === rule.via &&
        kinds.get(l.from) === rule.entity_kind &&
        (!rule.to_kind || kinds.get(l.to) === rule.to_kind)
      ) {
        let t = targets.get(l.from);
        if (!t) targets.set(l.from, (t = []));
        t.push(l.to);
      }
    const strong = rule.strength === "source";
    for (const [from, linked] of targets) {
      const tos = [...new Set(linked)];
      // One record describes one home: with two or more linked, the entity keeps what it has.
      if (rule.rule === "sole" && tos.length !== 1) continue;
      // A derived copy only fills a gap; a copy as strong as its source competes with what is there.
      if (!strong && base.get(from)?.has(rule.key)) continue;
      let cands = tos
        .map((t) => ({ t, w: base.get(t)?.get(rule.from_key) }))
        .filter((c): c is { t: string; w: Winner } => !!c.w && !c.w.asserted_absent);
      // A corner building joins only the points on the street it faces (when any are).
      const front = rule.rule === "join_distinct" ? facing.get(from) : undefined;
      if (front) {
        const onFront = cands.filter((c) => {
          const st = streetOf(base, c.t, STREET_KEY);
          return st !== null && sameStreet(st, front);
        });
        if (onFront.length) cands = onFront;
      }
      const vals = cands
        .map((c) => c.w)
        // Strongest first, then by value, so the copy never depends on link order.
        .sort(compare);
      if (!vals.length) continue;
      const distinct = new Set(vals.map((w) => JSON.stringify(w.value)));
      const join = rule.rule === "join_distinct" && vals.every((w) => typeof w.value === "string");
      const disputed = (!join && distinct.size > 1) || vals.some((w) => w.disputed);
      out.push({
        entity_id: from,
        key: rule.key,
        value: join ? joinLabels(vals.map((w) => w.value as string)) : vals[0]!.value,
        method: strong ? vals[0]!.method : "derived",
        confidence: disputed ? "disputed" : vals[0]!.confidence,
        note: `${rule.rule} over ${vals.length} ${rule.via} link(s)${strong ? ", as strong as its source" : ""}`,
        // A derived value keeps the source it came from: for credit, and for licence checks.
        source_id: vals[0]!.source_id ?? null,
        // ...and the newest of the dates of the records it was joined from, so a newer town record can be told from an older one.
        as_of: newestDate(vals.map((w) => w.as_of)),
        edited_on: newestDate(vals.map((w) => w.edited_on)),
        parents: [...new Set(vals.map((w) => w.id).filter(Boolean))],
        base_hash: sha256Hex(stableStringify(vals.map((w) => [w.id, w.value]))),
      });
    }
  }
  return out;
}

/** A person's pinned choices, keyed `entity\0key`, each naming the claim that shows. */
export async function loadPins(sql: Sql, townId: string): Promise<Map<string, string>> {
  return new Map(
    (
      await sql<{ entity_id: string; key: string; claim_id: string }[]>`
      SELECT p.entity_id, p.key, p.claim_id FROM resolution_pins p JOIN entities e ON e.id = p.entity_id WHERE e.town_id = ${townId}`
    ).map((p) => [`${p.entity_id}\u0000${p.key}`, p.claim_id] as const),
  );
}

/** The pins as review options: a pinned correction is never retired, a pinned record always wins. */
export function reviewOptions(
  pins: ReadonlyMap<string, string>,
  spoken: ReadonlySet<string> = new Set(),
): ReviewOptions {
  return {
    spoken_sources: spoken,
    resolution_pins: [...pins].sort().map(([k, claim_id]) => {
      const [entity_id, key] = k.split("\u0000") as [string, string];
      return { entity_id, key, claim_id, incarnation: entity_id };
    }),
  };
}

/** The review of what has been seen against the town's records, as resolve would make it now. */
export async function townReview(sql: Sql, townId: string): Promise<CorrectionReview> {
  const spoken = spokenSources(await townSettings(sql, townId));
  return reviewCorrections(
    await loadClaims(sql, townId, false),
    reviewOptions(await loadPins(sql, townId), spoken),
  );
}

/**
 * The raw claims on the house keys that the estimate step composes from: the town's own claims without the
 * seeders', a correction the town has caught up with left out, and nothing from a source forbidden to publish.
 */
export async function houseClaimsOf(sql: Sql, townId: string): Promise<HouseClaimRow[]> {
  const retired = new Set((await townReview(sql, townId)).retired.map((r) => r.correction_id));
  const forbidden = await forbiddenSources(sql, townId);
  return (await loadClaims(sql, townId, true))
    .filter(
      (r) =>
        !retired.has(r.id) &&
        (HOUSE_CLAIM_KEYS as readonly string[]).includes(r.key) &&
        !(r.source_id && forbidden.has(r.source_id)),
    )
    .map((r) => ({
      entity_id: r.entity_id,
      key: r.key,
      id: r.id,
      value: r.value,
      method: r.method,
      confidence: r.confidence,
      precedence: r.precedence,
      as_of: r.as_of,
      source_key: r.source_key,
    }));
}

export async function resolveTown(
  sql: Sql,
  townId: string,
  log?: (m: string) => void,
): Promise<ResolveResult> {
  const versions = await activeVersions(sql, townId);
  const settings = await townSettings(sql, townId);
  const code = codeFingerprint();
  const inputs = createHash("sha256")
    .update(
      JSON.stringify(
        versions.filter((v) => !isSeederPack(v.name)).map((v) => [v.name, v.content_sha256, v.precedence]),
      ),
    )
    .update(JSON.stringify(settings))
    // Links feed derived values and homes: a sync that linked after an earlier resolve re-derives.
    .update(await linksFingerprint(sql, townId))
    // A retraction or an erasure changes what the seeders derive from, with no pack version to say so.
    .update(await withdrawalsFingerprint(sql, townId))
    .digest("hex");
  const [run] = await sql<
    { id: string }[]
  >`INSERT INTO resolve_runs (town_id, inputs_fingerprint, code_fingerprint)
    VALUES (${townId}, ${inputs}, ${code}) RETURNING id`;
  let pins = await loadPins(sql, townId);
  const entityRows = await sql<
    { id: string; kind: string; stable_key: string }[]
  >`SELECT id, kind, stable_key FROM entities WHERE town_id = ${townId}`;
  const kinds = new Map(entityRows.map((r) => [r.id, r.kind] as const));
  const weighRules: WeighRules = {
    reviewed: reviewedHouses(settings, new Map(entityRows.map((r) => [r.id, r.stable_key] as const))),
  };
  const spoken = spokenSources(settings);

  const byEntry: ReadonlySet<string> = new Set(
    (await sql<{ key: string }[]>`SELECT key FROM attribute_defs WHERE merge = 'by_entry'`).map((r) => r.key),
  );

  await resolveGeometry(sql, townId, run!.id);
  await placeOnRoads(sql, townId, versions, settings, pins, byEntry, log);

  // The estimates this run replaced: a replaced guess is not a fact, so it is not kept as history.
  const replacedEstimateIds: string[] = [];
  // Seeders: derived values, then estimates, each only when their fingerprint is new.
  const fp = createHash("sha256").update(code).update(inputs).digest("hex");
  // A seeder version and its claims are written together: a crash between them would leave a
  // version that looks current with no claims, and its values would never be written.
  await sql.begin(async (txRaw) => {
    const tx = txRaw as unknown as Sql;
    const derived = await derivedVersion(tx, townId, fp);
    const estimates = await estimatesVersion(tx, townId, fp);
    if (derived.fresh || estimates.fresh) {
      const rows = await loadClaims(tx, townId, true);
      // Derived values come from the town's records alone: what someone has seen is laid over them.
      const base = resolveAll(
        rows.filter((r) => r.method !== "seen"),
        pins,
        byEntry,
        weighRules,
      );
      const rules = versions.flatMap((v) => v.manifest.derive ?? []);
      const links = await currentLinks(tx, townId);
      const corners = cornerBuildings(rules, kinds, links, base);
      const facing = await facingStreets(tx, townId, roadKindsOf(versions), base, corners);
      // A value the town has erased is never derived or estimated again.
      const redactor = await loadRedactor(tx, townId);
      const d = applyDerive(rules, kinds, links, base, facing).filter(
        (r) => !redactor.claimBlockedAt(r.entity_id, r.key, r.value),
      );
      // Reconciling is a no-op when nothing changed, and yields the real id of every derived claim.
      const w = await writeDerived(tx, townId, derived.id, d, code.slice(0, 16));
      if (w.retracted) pins = await loadPins(tx, townId);
      if (derived.fresh) log?.(`derived: ${w.written} written, ${w.retracted} retracted`);
      const dIds = w.ids;
      // A seen value the town has caught up with is retired; the rest still count for the estimates.
      const derivedRows: ReviewClaim[] = d.map((r, i) => ({
        ...r,
        id: dIds[i] ?? "",
        pack: SEEDER_DERIVED,
        as_of: r.as_of ?? null,
      }));
      const review = reviewCorrections([...rows, ...derivedRows], reviewOptions(pins, spoken));
      // The derived copies as the final pass loads them: the source they came from is named by its key.
      const keyOfSource = new Map<string, string>();
      for (const r of rows) if (r.source_id && r.source_key) keyOfSource.set(r.source_id, r.source_key);
      const derivedClaims: ClaimRow[] = d.map((r, i) => ({
        ...r,
        id: dIds[i] ?? "",
        as_of: r.as_of ?? null,
        precedence: 0,
        source_key: (r.source_id && keyOfSource.get(r.source_id)) || null,
        source_id: r.source_id ?? null,
        pack: SEEDER_DERIVED,
        pack_kind: "core",
        stated_method: r.method,
        asserted_absent: false,
      }));
      const reweighed = layerSeen(
        base,
        withoutRetired(rows, review),
        derivedClaims,
        pins,
        byEntry,
        weighRules,
      );
      for (const [di, r] of d.entries()) {
        // A home weighed again above already holds its derived copies, ranked as the final pass ranks them.
        if (reweighed.has(r.entity_id)) continue;
        let m = base.get(r.entity_id);
        if (!m) base.set(r.entity_id, (m = new Map()));
        const copy: Winner = {
          ...r,
          id: dIds[di] ?? "",
          as_of: r.as_of ?? null,
          precedence: 0,
          source_key: null,
          disputed: r.confidence === "disputed",
        };
        // The same ranking the final pass applies: a copy replaces what is there only if it outranks it.
        m.set(r.key, overlay(m.get(r.key), copy));
      }
      // By-entry keys merge every raw claim in one pass, as the final pass does, so no entry is
      // promoted or resurrected by merging already-merged values.
      if (byEntry.size) {
        const raw: ClaimRow[] = [
          ...withoutRetired(rows, review),
          ...d.map((r, i) => ({
            ...r,
            id: dIds[i] ?? "",
            as_of: r.as_of ?? null,
            precedence: 0,
            source_key: null,
            source_id: r.source_id ?? null,
            pack: SEEDER_DERIVED,
            asserted_absent: false,
          })),
        ].filter((r) => byEntry.has(r.key));
        for (const [e, em] of resolveAll(raw, pins, byEntry, weighRules)) {
          let m = base.get(e);
          if (!m) base.set(e, (m = new Map()));
          for (const [k, w] of em) m.set(k, w);
        }
      }
      if (estimates.fresh) {
        // `house` is public and carries no source of its own, so a forbidden source's claim never goes in.
        const forbidden = await forbiddenSources(tx, townId);
        const houseClaims = withoutRetired(rows, review).filter(
          (r) =>
            (HOUSE_CLAIM_KEYS as readonly string[]).includes(r.key) &&
            !(r.source_id && forbidden.has(r.source_id)),
        );
        const input = await estimateInput(
          tx,
          townId,
          versions,
          withoutAbsent(base),
          settings,
          houseClaims,
          forbidden,
        );
        // A town whose packs do not define a key (the house keys, say) has nothing to write it under.
        const defined = new Set(
          (await tx<{ key: string }[]>`SELECT key FROM attribute_defs`).map((r) => r.key),
        );
        const e = estimate(input).filter(
          (c) => defined.has(c.key) && !redactor.claimBlockedAt(c.entity_id, c.key, c.value),
        );
        // Only what changed since the last run is written; the rest still counts from earlier rows.
        const { write, unchanged } = diffEstimates(await currentEstimates(tx, townId, estimates.id), e);
        // One event for the run: the intervals it closes end at it and the ones it opens start at it.
        const at = lazyEvent(tx, {
          townId,
          kind: "estimator_update",
          title: "estimates",
          packVersionId: estimates.id,
        });
        const closed = await closeEstimates(tx, townId, estimates.id, write, at, replacedEstimateIds);
        // An estimate names what it was worked out from (`inputs`): the claims it read are its parents,
        // and an outline it read is named in its note, since the link table holds claims only.
        const wonClaim = (entity: string, key: string) => {
          const w = base.get(entity)?.get(key);
          return w?.id ? [w] : [];
        };
        const outlines = await outlinesOf(tx, [
          ...new Set(write.flatMap((c) => ("inputs" in c ? c.inputs.outlines : []))),
        ]);
        const out = write.map((c) => {
          if (c.value === null || !("inputs" in c))
            return { ...c, method: "estimated" as const, confidence: "low" as const };
          const all = [
            ...c.inputs.keys.flatMap((k) => (k === c.key ? [] : wonClaim(c.entity_id, k))),
            ...c.inputs.things.flatMap((t) =>
              [...(base.get(t) ?? [])].filter(([, w]) => w.id).map(([, w]) => w),
            ),
          ];
          // A claim read twice is one parent; ordered so the hash never depends on read order.
          const seen = [...new Map(all.map((w) => [w.id, w])).values()].sort((x, y) =>
            x.id < y.id ? -1 : x.id > y.id ? 1 : 0,
          );
          return {
            ...c,
            method: ("method" in c && c.method) || ("estimated" as const),
            confidence: ("confidence" in c && c.confidence) || ("low" as const),
            parents: seen.map((w) => w.id),
            base_hash: sha256Hex(stableStringify(seen.map((w) => [w.id, w.value]))),
            note: noteWithInputs(
              "note" in c ? c.note : "",
              seen.length,
              c.inputs.outlines.flatMap((id) => outlines.get(id) ?? []),
            ),
            recipe: estimateRecipe(c.key, code.slice(0, 16)),
          };
        });
        // A changed estimate is a new interval. A withdrawal of an interval is its closing alone; only a
        // row written before intervals (no seq) is hidden by a null row that follows it.
        await writeClaims(
          tx,
          estimates.id,
          out.filter((c) => c.value !== null),
          code.slice(0, 16),
          at,
        );
        await writeClaims(
          tx,
          estimates.id,
          out.filter((c) => c.value === null && !closed.has(estimateId(c.entity_id, c.key))),
          code.slice(0, 16),
        );
        log?.(
          `estimates: ${e.length} values for ${input.buildings.length} buildings, ${write.length} written, ${unchanged} unchanged`,
        );
      }
    }
  });

  // Final pass over everything, seeders included.
  const allRows = await loadClaims(sql, townId, false);
  const review = reviewCorrections(allRows, reviewOptions(pins, spoken));
  const winners = resolveAll(withoutRetired(allRows, review), pins, byEntry, weighRules);
  let values = 0;
  let written = 0;
  let removed = 0;
  // Only the rows whose value changed are written: the new values wait in a temporary table, the rows that are no
  // longer resolved are deleted, and the rest are written when they differ from what is stored. The town's
  // resolved table holds hundreds of thousands of rows and one correction changes a handful of them.
  await sql.begin(async (tx) => {
    await tx`CREATE TEMP TABLE stage_resolved (entity_id uuid NOT NULL, key text NOT NULL, claim_id uuid NOT NULL,
      value jsonb NOT NULL, method text NOT NULL, confidence text NOT NULL, source_key text, entries jsonb, flags jsonb) ON COMMIT DROP`;
    const flat: { e: string; k: string; w: Winner }[] = [];
    // A winning "absent" claim settles the key as empty: nothing is resolved for it.
    for (const [e, m] of winners) for (const [k, w] of m) if (!w.asserted_absent) flat.push({ e, k, w });
    values = flat.length;
    for (let i = 0; i < flat.length; i += 5000) {
      const b = flat.slice(i, i + 5000);
      await tx`INSERT INTO stage_resolved (entity_id, key, claim_id, value, method, confidence, source_key, entries, flags)
        SELECT e, k, c, v::jsonb, m, cf, s, en::jsonb, fl::jsonb
        FROM unnest(${b.map((r) => r.e)}::uuid[], ${b.map((r) => r.k)}::text[], ${b.map((r) => r.w.id)}::uuid[],
          ${b.map((r) => JSON.stringify(r.w.value))}::text[], ${b.map((r) => r.w.method)}::text[],
          ${b.map((r) => r.w.confidence)}::text[], ${b.map((r) => r.w.source_key)}::text[],
          ${b.map((r) => ("entries" in r.w ? JSON.stringify(r.w.entries) : null))}::text[],
          ${b.map((r) => (r.w.flags ? JSON.stringify(r.w.flags) : null))}::text[]) AS t(e, k, c, v, m, cf, s, en, fl)`;
    }
    await tx`CREATE UNIQUE INDEX ON stage_resolved (entity_id, key)`;
    await tx`ANALYZE stage_resolved`;
    const gone =
      await tx`DELETE FROM resolved r USING entities e WHERE e.id = r.entity_id AND e.town_id = ${townId}
      AND NOT EXISTS (SELECT 1 FROM stage_resolved s WHERE s.entity_id = r.entity_id AND s.key = r.key)`;
    removed = gone.count;
    // A row that did not change keeps the run that wrote it: nothing reads that run from a resolved row.
    const changed =
      await tx`INSERT INTO resolved (entity_id, key, claim_id, value, method, confidence, source_key, entries, flags, resolve_run_id)
      SELECT entity_id, key, claim_id, value, method, confidence, source_key, entries, flags, ${run!.id}::uuid FROM stage_resolved
      ON CONFLICT (entity_id, key) DO UPDATE SET claim_id = EXCLUDED.claim_id, value = EXCLUDED.value,
        method = EXCLUDED.method, confidence = EXCLUDED.confidence, source_key = EXCLUDED.source_key,
        entries = EXCLUDED.entries, flags = EXCLUDED.flags, resolve_run_id = EXCLUDED.resolve_run_id
      WHERE (resolved.claim_id, resolved.value, resolved.method, resolved.confidence, resolved.source_key, resolved.entries, resolved.flags)
        IS DISTINCT FROM (EXCLUDED.claim_id, EXCLUDED.value, EXCLUDED.method, EXCLUDED.confidence, EXCLUDED.source_key, EXCLUDED.entries, EXCLUDED.flags)`;
    written = changed.count;
    await dropReplacedEstimates(tx as unknown as Sql, replacedEstimateIds);
  });
  log?.(`resolved: ${values} values, ${written} written, ${removed} removed`);
  const flagged = await currencyCheck(sql, townId);
  await cardPhotoCheck(sql, townId, log);
  await sql`UPDATE resolve_runs SET finished_at = now() WHERE id = ${run!.id}`;
  if (review.retired.length || review.conflicts.length)
    log?.(
      `corrections: ${review.retired.length} retired, ${review.conflicts.length} in conflict with a newer town record`,
    );
  return {
    runId: run!.id,
    entities: winners.size,
    values,
    written,
    removed,
    flagged,
    retired: review.retired.length,
    conflicts: review.conflicts.length,
  };
}

/** The geometry claims that count, for one town: the rows `resolveGeometry` ranks by the one order. */
const GEOMETRY_CANDIDATES = `FROM geometry_claims g
       JOIN entities e ON e.id = g.entity_id AND e.town_id = $1 AND e.valid_to_window IS NULL
       JOIN pack_versions v ON v.id = g.pack_version_id AND v.status <> 'revoked'
       JOIN town_packs tp ON tp.town_id = $1 AND tp.pack_id = v.pack_id AND tp.enabled AND ${GEOMETRY_COUNTS_TEXT("g", "tp")}
       LEFT JOIN sources s ON s.id = g.source_id`;

/** The one order as the outline query states it: strength, dated before undated, newest, pack rank, claim id. */
const GEOMETRY_ORDER = `${evidenceOrderSql({ method: "g.method", asOf: storedTrueDateText("g", "v"), precedence: "tp.precedence" })}, g.id`;

/**
 * Geometry first: it never depends on seeders, and the estimators read it. A house with an approved model or
 * description keeps the outline it had (while that claim still counts); a newer competing outline is
 * recorded on the row as `newer_outline`, for `opentown flagged`, and never stops a publish.
 */
async function resolveGeometry(sql: Sql, townId: string, runId: string) {
  await sql.begin(async (tx) => {
    const kept = await tx<{ entity_id: string; role: string; claim: string }[]>`
      SELECT rg.entity_id, rg.role, rg.geometry_claim_id AS claim
      FROM resolved_geometry rg JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId}
      WHERE EXISTS (SELECT 1 FROM resolved r WHERE r.entity_id = rg.entity_id
        AND (r.key = 'house.model' OR (r.key = 'house.description' AND r.value ->> 'approved' = 'true')))`;
    await tx`DELETE FROM resolved_geometry r USING entities e WHERE e.id = r.entity_id AND e.town_id = ${townId}`;
    const keptJson = JSON.stringify(kept);
    await tx.unsafe(
      `INSERT INTO resolved_geometry (entity_id, role, geometry_claim_id, geom, method, confidence, source_key, resolve_run_id)
       SELECT DISTINCT ON (g.entity_id, g.role) g.entity_id, g.role, g.id, g.geom, g.method, g.confidence, COALESCE($3::text::jsonb ->> s.id::text, s.key), $2::uuid
       ${GEOMETRY_CANDIDATES}
       LEFT JOIN jsonb_to_recordset($4::text::jsonb) AS k(entity_id uuid, role text, claim uuid) ON k.entity_id = g.entity_id AND k.role = g.role
       ORDER BY g.entity_id, g.role, COALESCE(g.id = k.claim, false) DESC, ${GEOMETRY_ORDER}`,
      [
        townId,
        runId,
        JSON.stringify(Object.fromEntries(await qualifiedRefs(tx as unknown as Sql, townId))),
        keptJson,
      ],
    );
    if (kept.length)
      await tx.unsafe(
        `UPDATE resolved_geometry rg SET flags = COALESCE(rg.flags, '{}'::jsonb) || jsonb_build_object('newer_outline',
           jsonb_build_object('claim', top.id, 'geometry_as_of', to_char(top.day, 'YYYY-MM-DD'), 'source', top.source_key))
         FROM (SELECT DISTINCT ON (g.entity_id, g.role) g.entity_id, g.role, g.id, ${storedTrueDateText("g", "v")} AS day,
             COALESCE($2::text::jsonb ->> s.id::text, s.key) AS source_key
           ${GEOMETRY_CANDIDATES}
           WHERE g.entity_id IN (SELECT entity_id FROM jsonb_to_recordset($3::text::jsonb) AS k(entity_id uuid))
           ORDER BY g.entity_id, g.role, ${GEOMETRY_ORDER}) top
         WHERE top.entity_id = rg.entity_id AND top.role = rg.role AND top.id <> rg.geometry_claim_id`,
        [
          townId,
          JSON.stringify(Object.fromEntries(await qualifiedRefs(tx as unknown as Sql, townId))),
          keptJson,
        ],
      );
  });
}

interface OutlineCandidate {
  id: string;
  entity_id: string;
  role: string;
  method: Method;
  confidence: Confidence;
  precedence: number;
  as_of: string | null;
  precision: TrueDatePrecision;
  source_key: string | null;
}

/**
 * The era rule for outlines, and the flag for whatever it leaves: an outline made wholly before the
 * present house was built (`surveyed` to `recorded`, a year or a season counting as its last day, an
 * outbuilding never) ranks below a later one once the house is named as reviewed, and stays, flagged,
 * when it is the only one; before that it stays and is flagged. Returns how many outlines are flagged.
 */
export async function currencyCheck(sql: Sql, townId: string): Promise<number> {
  const settings = await townSettings(sql, townId);
  const keys = new Map(
    (
      await sql<
        { id: string; stable_key: string }[]
      >`SELECT id, stable_key FROM entities WHERE town_id = ${townId}`
    ).map((e) => [e.id, e.stable_key] as const),
  );
  const reviewed = reviewedHouses(settings, keys);
  // Only houses whose winning outline is dated on or before the build year can be in question. A house with
  // an approved model or description keeps its outline: it is flagged, never replaced.
  const near = await sql<
    { entity_id: string; role: string; built: number; current: string; kept: boolean }[]
  >`
    SELECT rg.entity_id, rg.role, (r.value #>> '{}')::int AS built, rg.geometry_claim_id AS current,
      EXISTS (SELECT 1 FROM resolved m WHERE m.entity_id = rg.entity_id
        AND (m.key = 'house.model' OR (m.key = 'house.description' AND m.value ->> 'approved' = 'true'))) AS kept
    FROM resolved_geometry rg
    JOIN geometry_claims g ON g.id = rg.geometry_claim_id
    JOIN pack_versions gv ON gv.id = g.pack_version_id
    JOIN resolved r ON r.entity_id = rg.entity_id AND r.key = 'built.year' AND jsonb_typeof(r.value) = 'number'
    JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId}
    WHERE ${storedTrueDate(sql, "g", "gv")} IS NOT NULL
      AND extract(year FROM ${storedTrueDate(sql, "g", "gv")}) <= (r.value #>> '{}')::int
      AND NOT EXISTS (SELECT 1 FROM resolved k WHERE k.entity_id = rg.entity_id AND k.key = 'structure.kind'
        AND k.value = '"outbuilding"'::jsonb)`;
  if (!near.length) return 0;
  const refs = await qualifiedRefs(sql, townId);
  const info = new Map<string, (typeof near)[number]>(near.map((n) => [`${n.entity_id}\u0000${n.role}`, n]));
  // One write per outline that is flagged or replaced, sent in batches after every verdict is in.
  const writes: {
    entity: string;
    role: string;
    claim: string | null;
    flags: string | null;
    sourceKey: string | null;
  }[] = [];
  let flagged = 0;
  for (let i = 0; i < near.length; i += 2000) {
    const part = near.slice(i, i + 2000);
    const rows = await sql<(OutlineCandidate & { source_id: string | null })[]>`
      SELECT g.id, g.entity_id, g.role, g.method, g.confidence, tp.precedence,
        to_char(${storedTrueDate(sql, "g", "v")}, 'YYYY-MM-DD') AS as_of,
        ${sql.unsafe(storedPrecisionText("g", "v"))} AS precision,
        s.key AS source_key, g.source_id
      FROM geometry_claims g
      JOIN pack_versions v ON v.id = g.pack_version_id AND v.status <> 'revoked'
      JOIN town_packs tp ON tp.town_id = ${townId} AND tp.pack_id = v.pack_id AND tp.enabled AND ${geometryCounts(sql, "g", "tp")}
      LEFT JOIN sources s ON s.id = g.source_id
      WHERE g.entity_id IN ${sql([...new Set(part.map((n) => n.entity_id))])}`;
    const by = new Map<string, EraCandidate[]>();
    for (const r of rows) {
      const k: string = `${r.entity_id}\u0000${r.role}`;
      if (!info.has(k)) continue;
      const source_key = (r.source_id && refs.get(r.source_id)) || r.source_key;
      by.set(k, [...(by.get(k) ?? []), { ...r, source_key, value: r.id, asserted_absent: false }]);
    }
    for (const [k, list] of by) {
      const n = info.get(k)!;
      const verdict = weighByEra(list, n.built, reviewed(n.entity_id));
      const w = verdict.winner;
      if (!w) continue;
      // A kept outline is never replaced: it is flagged when it is itself older than the house.
      const shown = n.kept ? (list.find((c) => c.id === n.current) ?? w) : w;
      const old = n.kept ? madeBeforeBuilt(shown, n.built) : verdict.flagged;
      const flags = old
        ? JSON.stringify({
            currency: "possibly_outdated",
            why: "before_built",
            geometry_as_of: shown.as_of,
            built_year: n.built,
            claims: [shown.id],
          })
        : null;
      const claim = !n.kept && w.id !== n.current ? w.id : null;
      if (flags || claim)
        writes.push({
          entity: n.entity_id,
          role: n.role,
          claim,
          flags,
          sourceKey: claim ? w.source_key : null,
        });
      if (old) flagged++;
    }
  }
  for (let i = 0; i < writes.length; i += 2000) {
    const b = writes.slice(i, i + 2000);
    await sql`
      UPDATE resolved_geometry rg SET
        flags = CASE WHEN t.fl IS NULL THEN rg.flags ELSE COALESCE(rg.flags, '{}'::jsonb) || t.fl::jsonb END,
        geometry_claim_id = COALESCE(g.id, rg.geometry_claim_id), geom = COALESCE(g.geom, rg.geom),
        method = COALESCE(g.method, rg.method), confidence = COALESCE(g.confidence, rg.confidence),
        source_key = CASE WHEN g.id IS NULL THEN rg.source_key ELSE COALESCE(t.sk, rg.source_key) END
      FROM unnest(${b.map((x) => x.entity)}::uuid[], ${b.map((x) => x.role)}::text[], ${b.map((x) => x.claim)}::uuid[],
        ${b.map((x) => x.flags)}::text[], ${b.map((x) => x.sourceKey)}::text[]) AS t(e, r, c, fl, sk)
      LEFT JOIN geometry_claims g ON g.id = t.c
      WHERE rg.entity_id = t.e AND rg.role = t.r`;
  }
  return flagged;
}

/**
 * Where a property card and a confirmed photo disagree on a wall colour or material, the photo wins
 * by rank, but the disagreement is logged, one line per building and key, for Dan to settle. Returns the number of disagreements.
 */
export async function cardPhotoCheck(sql: Sql, townId: string, log?: (m: string) => void): Promise<number> {
  const rows = await sql<{ stable_key: string; key: string; card: unknown; photo: unknown }[]>`
    SELECT DISTINCT e.stable_key, r.key, rec.value AS card, ph.value AS photo
    FROM resolved r
    JOIN entities e ON e.id = r.entity_id AND e.town_id = ${townId}
    JOIN claims rec ON rec.entity_id = r.entity_id AND rec.key = r.key AND rec.method = 'recorded'
    JOIN claims ph ON ph.entity_id = r.entity_id AND ph.key = r.key AND ph.method = 'observed_photo'
    JOIN pack_versions v1 ON v1.id = rec.pack_version_id AND v1.status <> 'revoked'
    JOIN pack_versions v2 ON v2.id = ph.pack_version_id AND v2.status <> 'revoked'
    JOIN town_packs tp1 ON tp1.town_id = ${townId} AND tp1.pack_id = v1.pack_id AND tp1.enabled AND ${claimCounts(sql, "rec", "tp1")}
    JOIN town_packs tp2 ON tp2.town_id = ${townId} AND tp2.pack_id = v2.pack_id AND tp2.enabled AND ${claimCounts(sql, "ph", "tp2")}
    WHERE r.key IN ('wall.color', 'wall.material') AND lower(rec.value #>> '{}') IS DISTINCT FROM lower(ph.value #>> '{}')
    ORDER BY e.stable_key, r.key`;
  for (const x of rows)
    log?.(
      `card and photo disagree on ${x.key} for ${x.stable_key}: card ${JSON.stringify(x.card)}, photo ${JSON.stringify(x.photo)}`,
    );
  return rows.length;
}

/** Entity kinds of the things that stand beside a road: trees, poles and hydrants. */
function streetThingKinds(versions: { manifest: PackManifest }[]): string[] {
  const layers = versions.flatMap((v) => v.manifest.layers ?? []);
  return [...new Set(layers.filter((l) => isStreetThing(l.render)).map((l) => l.entity_kind))];
}

/**
 * Where each road's pavement is drawn, and what stands on it. Runs on the geometry just resolved: the
 * recorded line stays in its claim, and the resolved geometry of a road that was placed carries the
 * drawn line (method `estimated`, or `derived` from a recorded pavement), with `flags.road_place` saying
 * where it came from and the recorded line. A tree, pole or hydrant on the drawn pavement moves beside
 * the curb (`flags.moved_from` keeps the recorded point, method `estimated`) or, too far in, is flagged
 * `left_out` and not published. Everything downstream (walks, wires, the release) reads the drawn place.
 * Entity kinds of recorded pavements come from the town settings `street.pavement_outline_kinds` and
 * `street.pavement_edge_kinds`.
 */
async function placeOnRoads(
  sql: Sql,
  townId: string,
  versions: { manifest: PackManifest }[],
  settings: Record<string, unknown>,
  pins: Map<string, string>,
  byEntry: ReadonlySet<string>,
  log?: (m: string) => void,
) {
  const roadKinds = placedRoadKindsOf(versions);
  if (!roadKinds.length) return;
  const [town] = await sql`SELECT origin_lon, origin_lat FROM towns WHERE id = ${townId}`;
  if (!town || town.origin_lon === null) return;
  const P = projector({ lon: town.origin_lon, lat: town.origin_lat, h_m: 0 });
  const local = (c: number[][]) => c.map(([lon, lat]) => P.toLocal(lon!, lat!, 0).slice(0, 2) as Pt);
  const kindsSetting = (k: string) =>
    Array.isArray(settings[k])
      ? (settings[k] as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
  const layers = versions.flatMap((v) => v.manifest.layers ?? []);
  const parcelKinds = [
    ...new Set(
      layers
        .filter((l) => l.render?.recipe === "building")
        .flatMap((l) => l.links.filter((k) => k.rel === "on_parcel").map((k) => k.to_kind)),
    ),
  ];
  const ringsOf = async (kinds: string[]): Promise<Pt[][]> => {
    if (!kinds.length) return [];
    const out: Pt[][] = [];
    for (const r of await sql<{ geom: string }[]>`
      SELECT ST_AsGeoJSON(ST_Multi(rg.geom)) AS geom FROM resolved_geometry rg
      JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind IN ${sql(kinds)}`) {
      const g = JSON.parse(r.geom) as { type: string; coordinates: number[][][][] };
      // Every ring of a polygon: the holes of a connected pavement hold its inner curbs.
      if (g.type === "MultiPolygon")
        for (const poly of g.coordinates) for (const ring of poly) out.push(local(ring));
    }
    return out;
  };
  const linesOfKinds = async (kinds: string[]): Promise<Pt[][]> => {
    if (!kinds.length) return [];
    const out: Pt[][] = [];
    for (const r of await sql<{ geom: string }[]>`
      SELECT ST_AsGeoJSON(ST_LineMerge(ST_CollectionExtract(ST_Multi(rg.geom), 2))) AS geom FROM resolved_geometry rg
      JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind IN ${sql(kinds)}`) {
      const g = r.geom
        ? (JSON.parse(r.geom) as { type: string; coordinates: number[][] | number[][][] })
        : null;
      if (g?.type === "LineString") out.push(local(g.coordinates as number[][]));
      if (g?.type === "MultiLineString") for (const l of g.coordinates as number[][][]) out.push(local(l));
    }
    return out;
  };
  const defaultWidth = Number(settings["estimate.road_surface_m"]) || 7;
  // The width the final pass resolves: seen values count, retired corrections do not.
  const widthRows = await loadClaims(sql, townId, true);
  const base = resolveAll(
    withoutRetired(widthRows, reviewCorrections(widthRows, reviewOptions(pins, spokenSources(settings)))),
    pins,
    byEntry,
  );
  // What a pack said by hand about a thing, as publish reads it: the winning claim, and when that is from a source
  // forbidden to publish, nothing. A claim it outranked is never heard in its place.
  const forbidden = await forbiddenSources(sql, townId);
  const said = (id: string, key: string) => {
    const w = base.get(id)?.get(key);
    return !w || w.asserted_absent || (w.source_id && forbidden.has(w.source_id)) ? undefined : w;
  };
  const roadRows = await sql<{ id: string; role: string; geom: string }[]>`
    SELECT rg.entity_id AS id, rg.role, ST_AsGeoJSON(ST_LineMerge(ST_CollectionExtract(ST_Multi(rg.geom), 2))) AS geom
    FROM resolved_geometry rg
    JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind IN ${sql(roadKinds)}
    ORDER BY e.stable_key`;
  const roads: (TownRoad & { role: string })[] = [];
  for (const r of roadRows) {
    const g = r.geom
      ? (JSON.parse(r.geom) as { type: string; coordinates: number[][] | number[][][] })
      : null;
    const lines =
      g?.type === "LineString"
        ? [local(g.coordinates as number[][])]
        : g?.type === "MultiLineString"
          ? (g.coordinates as number[][][]).map(local)
          : [];
    const w = base.get(r.id)?.get("road.surface_width_m")?.value;
    const walk = (k: string) => {
      const v = base.get(r.id)?.get(k)?.value;
      return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
    };
    if (lines.length)
      roads.push({
        id: r.id,
        role: r.role,
        lines,
        width_m: typeof w === "number" && Number.isFinite(w) && w > 0 ? w : defaultWidth,
        walk_left_m: walk("road.sidewalk_left_m"),
        walk_right_m: walk("road.sidewalk_right_m"),
      });
  }
  const thingKinds = streetThingKinds(versions);
  const thingRows = thingKinds.length
    ? await sql<{ id: string; role: string; kind: string; hidden: boolean; geom: string }[]>`
        SELECT rg.entity_id AS id, rg.role, e.kind, e.suppressed_by IS NOT NULL AS hidden,
          ST_AsGeoJSON(ST_GeometryN(ST_Multi(rg.geom), 1)) AS geom
        FROM resolved_geometry rg
        JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind IN ${sql(thingKinds)}
        WHERE rg.role = 'point' ORDER BY e.stable_key`
    : [];
  // A thing a pack placed by hand (`thing.offset_m`) or took out (`thing.present` false) is left to that word:
  // the pavement never moves it again or leaves it out.
  const spoken = (id: string) =>
    said(id, "thing.offset_m") !== undefined || said(id, "thing.present")?.value === false;
  // Trees never end within 1 m of each other, also after a move off the road: those a town draws are kept apart.
  const treeKinds = new Set(
    versions
      .flatMap((v) => v.manifest.layers ?? [])
      .filter((l) => l.render?.recipe === "tree")
      .map((l) => l.entity_kind),
  );
  const drawnTree = (r: { id: string; kind: string; hidden: boolean }) =>
    treeKinds.has(r.kind) && !r.hidden && base.get(r.id)?.get("tree.standing")?.value !== false;
  // The facts the town holds about a thing rank it, as the overlap rule of the ingest does.
  const factsOf = (id: string) =>
    [...(base.get(id)?.values() ?? [])].filter((w) => !w.asserted_absent && w.value !== null).length;
  const atOf = (r: { geom: string }) => {
    const c = (JSON.parse(r.geom) as { coordinates: number[] }).coordinates;
    return { at: P.toLocal(c[0]!, c[1]!, 0).slice(0, 2) as Pt, lonlat: [c[0]!, c[1]!] as [number, number] };
  };
  const things = thingRows
    .filter((r) => base.get(r.id)?.get("tree.standing")?.value !== false)
    .filter((r) => !spoken(r.id))
    .map((r) => ({
      id: r.id,
      ...atOf(r),
      ...(drawnTree(r) ? { group: r.kind, facts: factsOf(r.id) } : {}),
    }));
  // Where publish draws a tree a pack placed by hand: the recorded spot plus its offset, also when the tree
  // was joined to another record (a joined tree is drawn only where a pack placed it).
  const fixed = thingRows
    .filter(
      (r) =>
        treeKinds.has(r.kind) &&
        spoken(r.id) &&
        base.get(r.id)?.get("tree.standing")?.value !== false &&
        said(r.id, "thing.present")?.value !== false,
    )
    .map((r) => {
      const by = said(r.id, "thing.offset_m");
      const [east, north] = (by
        ? readThingClaims([{ key: "thing.offset_m", value: by.value }], r.id).claims.offset
        : undefined) ?? [0, 0];
      const [e, n] = atOf(r).at;
      return { group: r.kind, at: [e + east, n + north] as Pt };
    });
  const out = placeTown({
    roads,
    lots: await ringsOf(parcelKinds),
    outlines: await ringsOf(kindsSetting("street.pavement_outline_kinds")),
    edges: await linesOfKinds(kindsSetting("street.pavement_edge_kinds")),
    things,
    fixed,
  });
  const lonlat = (l: Pt[]) => l.map(([e, n]) => P.toLonLat(e, n, 0).slice(0, 2));
  await sql.begin(async (tx) => {
    for (const r of roads) {
      const p = out.roads.get(r.id);
      if (!p) continue;
      const geom = JSON.stringify({ type: "MultiLineString", coordinates: p.lines.map(lonlat) });
      const recorded = JSON.stringify({
        source: p.source,
        shift_m: Math.round(p.shift_m * 100) / 100,
        recorded: r.lines.map(lonlat),
      });
      // A pavement a pack recorded makes the drawn line derived from it; the property lines make it an estimate.
      const method = p.source === "land" ? "estimated" : "derived";
      await tx`UPDATE resolved_geometry SET geom = ST_SetSRID(ST_GeomFromGeoJSON(${geom}), 4326),
        method = ${method}, confidence = ${p.source === "land" ? "low" : "medium"},
        flags = CASE WHEN jsonb_typeof(flags) = 'object' THEN flags ELSE '{}'::jsonb END
          || jsonb_build_object('road_place', ${recorded}::text::jsonb)
        WHERE entity_id = ${r.id} AND role = ${r.role}`;
    }
    for (const t of things) {
      const c = out.things.get(t.id);
      if (!c) continue;
      if (c.status === "moved") {
        const [lon, lat] = P.toLonLat(c.to[0], c.to[1], 0);
        const was = JSON.stringify({ moved_from: t.lonlat, by_m: Math.round(c.by_m * 100) / 100 });
        await tx`UPDATE resolved_geometry SET geom = ST_SetSRID(ST_MakePoint(${lon!}, ${lat!}), 4326),
          method = 'estimated', confidence = 'low',
          flags = CASE WHEN jsonb_typeof(flags) = 'object' THEN flags ELSE '{}'::jsonb END || ${was}::text::jsonb
          WHERE entity_id = ${t.id} AND role = 'point'`;
      } else
        await tx`UPDATE resolved_geometry SET
          flags = CASE WHEN jsonb_typeof(flags) = 'object' THEN flags ELSE '{}'::jsonb END
          || jsonb_build_object('left_out', true)
          WHERE entity_id = ${t.id} AND role = 'point'`;
    }
  });
  const moved = [...out.things.values()].filter((c) => c.status === "moved").length;
  log?.(
    `roads: ${out.roads.size} drawn off their line; things on the pavement: ${moved} moved, ${out.things.size - moved} left out`,
  );
}

/**
 * Entity kinds whose pavement is placed between the lots: every kind drawn as a road, a layer drawn only past the town
 * line among them. Where such a road meets the town's own, the meeting point holds both still, so they join with no step.
 */
export function placedRoadKindsOf(versions: { manifest: PackManifest }[]): string[] {
  const layers = versions.flatMap((v) => v.manifest.layers ?? []);
  return [...new Set(layers.filter((l) => l.render?.recipe === "ribbon").map((l) => l.entity_kind))];
}

/** Entity kinds that are a road to a home's front, a walk, a pole and a wire. */
export function roadKindsOf(versions: { manifest: PackManifest }[]): string[] {
  const layers = versions.flatMap((v) => v.manifest.layers ?? []);
  const ribbons = layers.filter((l) => l.render?.recipe === "ribbon");
  // A layer drawn only past the town line is no road to a walk, a wire or a home's street, unless another layer draws its kind.
  const farOnly = (l: (typeof ribbons)[number]) => l.clip_to_town === false && !l.render?.walkable;
  const near = new Set(ribbons.filter((l) => !farOnly(l)).map((l) => l.entity_kind));
  return [
    ...new Set(ribbons.filter((l) => !farOnly(l) || near.has(l.entity_kind)).map((l) => l.entity_kind)),
  ];
}

/**
 * The ids of every standing source whose facts a public release leaves out: its license forbids republishing in any
 * standing version of its pack, or its pack's active version marks it private copy only.
 */
export async function forbiddenSources(sql: Sql, townId: string): Promise<Set<string>> {
  return withheldOf(await standingSources(sql, townId)).ids;
}

async function estimateInput(
  sql: Sql,
  townId: string,
  versions: { manifest: PackManifest }[],
  base: Map<string, Map<string, Winner>>,
  settings: Record<string, unknown>,
  houseClaims: ClaimRow[],
  forbiddenIds: Set<string>,
): Promise<EstimateInput> {
  const house_claims: HouseClaimRow[] = houseClaims.map((r) => ({
    entity_id: r.entity_id,
    key: r.key,
    id: r.id,
    value: r.value,
    method: r.method,
    confidence: r.confidence,
    precedence: r.precedence,
    as_of: r.as_of,
    source_key: r.source_key,
  }));
  const layers = versions.flatMap((v) => v.manifest.layers ?? []);
  const buildingKinds = [
    ...new Set(layers.filter((l) => l.render?.recipe === "building").map((l) => l.entity_kind)),
  ];
  const roadKinds = roadKindsOf(versions);
  const poleKinds = [
    ...new Set(
      layers
        .filter(
          (l) =>
            l.render?.recipe === "pole" ||
            (l.render?.recipe === "prop" && /^kit:(light-)?pole$/.test(String(l.render.model))),
        )
        .map((l) => l.entity_kind),
    ),
  ];
  if (!buildingKinds.length && !poleKinds.length) return { buildings: [], settings };
  const planRows = await sql<{ id: string; stable_key: string }[]>`
    SELECT id, stable_key FROM entities WHERE town_id = ${townId} AND kind = 'house_plan' ORDER BY stable_key`;
  const plans: PlanSource[] = planRows.map((p) => ({
    entity_id: p.id,
    stable_key: p.stable_key,
    size: sizeOf(base.get(p.id)?.get("plan.size")?.value),
  }));
  const [town] = await sql`SELECT origin_lon, origin_lat FROM towns WHERE id = ${townId}`;
  const P = projector({ lon: town!.origin_lon, lat: town!.origin_lat, h_m: 0 });
  const roadGrid = await roadsGrid(sql, townId, roadKinds, base, P);
  const poles = await polesInput(sql, townId, poleKinds, roadGrid, base, P);
  if (!buildingKinds.length) return { buildings: [], poles, settings, frame: P };
  const withHouse = { house_claims, plans };
  // Footprints in WGS84 (projected exactly below); `front` is only the fallback when no road is within reach.
  const rows = await sql<{ id: string; stable_key: string; ring: string; front: number | null }[]>`
    WITH fp AS (
      SELECT DISTINCT ON (rg.entity_id) rg.entity_id AS id, e.stable_key, ST_GeometryN(ST_Multi(rg.geom), 1) AS geom
      FROM resolved_geometry rg
      JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind IN ${sql(buildingKinds)}
      WHERE rg.role = 'footprint'
    ), roads AS (
      SELECT rg.geom FROM resolved_geometry rg
      JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId}
        AND e.kind IN ${sql(roadKinds.length ? roadKinds : ["-"])}
    )
    SELECT fp.id, fp.stable_key, ST_AsGeoJSON(ST_ExteriorRing(fp.geom)) AS ring,
      (SELECT degrees(ST_Azimuth(ST_Centroid(fp.geom)::geography,
          ST_ClosestPoint(r.geom, ST_Centroid(fp.geom))::geography))
        FROM roads r ORDER BY r.geom <-> fp.geom LIMIT 1) AS front
    FROM fp`;
  const homes = await homesInput(sql, townId, layers, base, P, forbiddenIds);
  const inside = await publishedBuildings(
    sql,
    townId,
    rows.map((r) => r.id),
    layers,
    base,
  );
  const rings = rows.map((r) =>
    (JSON.parse(r.ring).coordinates as [number, number][]).map(
      ([lon, lat]) => P.toLocal(lon, lat, 0).slice(0, 2) as [number, number],
    ),
  );
  const parcelKinds = [
    ...new Set(
      layers
        .filter((l) => l.render?.recipe === "building")
        .flatMap((l) => l.links.filter((k) => k.rel === "on_parcel").map((k) => k.to_kind)),
    ),
  ];
  const site = await siteInput(
    sql,
    townId,
    roadGrid,
    parcelKinds,
    P,
    rows.map((r) => r.id),
    rings,
  );
  return {
    settings,
    frame: P,
    poles,
    ...withHouse,
    buildings: rows.map((r, i) => {
      const ring = rings[i]!;
      const vals: Record<string, unknown> = {};
      const finish: Record<string, unknown> = {};
      for (const [k, w] of base.get(r.id) ?? []) {
        vals[k] = w.value;
        if (!(w.source_id && forbiddenIds.has(w.source_id))) finish[k] = w.value;
      }
      const near = site(i);
      // Raw bearing toward the nearest road, taken in metres; the front snaps to the wall facing it.
      const road = roadBearing(ringCentre(ring), near.roads) ?? r.front;
      return {
        site: near,
        entity_id: r.id,
        stable_key: r.stable_key,
        ring,
        road_bearing_deg: road,
        front_bearing_deg: road === null ? null : (snapFront(ring, road) ?? road),
        values: vals,
        finish_values: finish,
        methods: Object.fromEntries([...(base.get(r.id) ?? [])].map(([k, w]) => [k, w.method])),
        in_published_area: inside(r.id),
        homes: inside(r.id) ? homes(r.id, ring) : undefined,
      };
    }),
  };
}

export const sizeOf = (v: unknown): PlanSource["size"] => {
  const r = PlanSize.safeParse(v);
  return r.success ? r.data : null;
};

/**
 * Whether a building stands inside a published area of the town's active packs, by a point on its
 * surface (the rule publish uses). Every published area is re-cut here from the same
 * selector, as publish does, so a stale outline never decides a building; no published area means no building does.
 */
async function publishedBuildings(
  sql: Sql,
  townId: string,
  ids: string[],
  layers: { key: string; entity_kind: string }[],
  base: Map<string, Map<string, Winner>>,
): Promise<(id: string) => boolean> {
  const areas = await sql<{ id: string; slug: string; selector: { layer: string } }[]>`
    SELECT ca.id, ca.slug, ca.selector FROM coverage_areas ca
    JOIN town_packs tp ON tp.town_id = ca.town_id AND tp.active_version_id = ca.pack_version_id AND tp.enabled
    JOIN pack_versions v ON v.id = ca.pack_version_id AND v.status <> 'revoked'
    WHERE ca.town_id = ${townId} AND ca.published`;
  if (!areas.length) return () => false;
  for (const a of areas) {
    const kind = layers.find((l) => l.key === a.selector.layer)?.entity_kind;
    if (!kind) continue;
    const kindIds = picksEntities(a.selector)
      ? await sql<{ id: string }[]>`SELECT id FROM entities WHERE town_id = ${townId} AND kind = ${kind}`
      : [];
    const cands = kindIds.map((r) => ({
      id: r.id,
      vals: Object.fromEntries([...(base.get(r.id) ?? [])].map(([k, w]) => [k, w.value])),
    }));
    await cutArea(sql, a, cands);
  }
  const inside = new Set<string>();
  for (let i = 0; i < ids.length; i += 5000) {
    const chunk = ids.slice(i, i + 5000);
    const rows = await sql<{ id: string }[]>`
      SELECT DISTINCT rg.entity_id AS id FROM resolved_geometry rg
      JOIN coverage_areas ca ON ca.town_id = ${townId} AND ca.published
      JOIN town_packs tp ON tp.town_id = ca.town_id AND tp.active_version_id = ca.pack_version_id AND tp.enabled
      JOIN pack_versions v ON v.id = ca.pack_version_id AND v.status <> 'revoked'
      WHERE rg.role = 'footprint' AND rg.entity_id IN ${sql(chunk)}
        AND ST_Within(ST_PointOnSurface(rg.geom), ca.area)`;
    for (const r of rows) inside.add(r.id);
  }
  return (id) => inside.has(id);
}

/** Each pole's place in local metres and the roads around it, for estimating which way it faces. */
async function polesInput(
  sql: Sql,
  townId: string,
  poleKinds: string[],
  roadGrid: RoadGrid,
  base: Map<string, Map<string, Winner>>,
  P: ReturnType<typeof projector>,
): Promise<PoleInput[]> {
  if (!poleKinds.length) return [];
  const rows = await sql<{ id: string; stable_key: string; geom: string }[]>`
    SELECT DISTINCT ON (rg.entity_id) rg.entity_id AS id, e.stable_key, ST_AsGeoJSON(ST_GeometryN(ST_Multi(rg.geom), 1)) AS geom
    FROM resolved_geometry rg
    JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind IN ${sql(poleKinds)}
    WHERE rg.role = 'point' AND NOT COALESCE((rg.flags ->> 'left_out')::boolean, false)
    ORDER BY rg.entity_id`;
  if (!rows.length) return [];
  const at = rows.map((r) => {
    const c = (JSON.parse(r.geom) as { coordinates: number[] }).coordinates;
    return P.toLocal(c[0]!, c[1]!, 0).slice(0, 2) as Pt;
  });
  // A point has no outline: a tiny square lets the road lookup of the walks serve poles too.
  const squares = at.map(([x, y]): Pt[] => [
    [x - 0.1, y - 0.1],
    [x + 0.1, y - 0.1],
    [x + 0.1, y + 0.1],
    [x - 0.1, y + 0.1],
    [x - 0.1, y - 0.1],
  ]);
  const site = await siteInput(
    sql,
    townId,
    roadGrid,
    [],
    P,
    rows.map((r) => r.id),
    squares,
  );
  return rows.map((r, i) => {
    const values: Record<string, unknown> = {};
    for (const [k, w] of base.get(r.id) ?? []) values[k] = w.value;
    return { entity_id: r.id, stable_key: r.stable_key, at: at[i]!, roads: site(i).roads, values };
  });
}

/** The roads of the town in local metres on a grid by box, with the widths that put a sidewalk's edge. */
async function roadsGrid(
  sql: Sql,
  townId: string,
  roadKinds: string[],
  base: Map<string, Map<string, Winner>>,
  P: ReturnType<typeof projector>,
) {
  const local = (c: number[][]) => c.map(([lon, lat]) => P.toLocal(lon!, lat!, 0).slice(0, 2) as Pt);
  const rows: RoadRow[] = [];
  if (roadKinds.length)
    for (const r of await sql<{ id: string; stable_key: string; kind: string; geom: string }[]>`
      SELECT rg.entity_id AS id, e.stable_key, e.kind, ST_AsGeoJSON(ST_LineMerge(ST_CollectionExtract(ST_Multi(rg.geom), 2))) AS geom
      FROM resolved_geometry rg
      JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind IN ${sql(roadKinds)}
      ORDER BY e.stable_key, e.kind, rg.entity_id`) {
      const g = r.geom
        ? (JSON.parse(r.geom) as { type: string; coordinates: number[][] | number[][][] })
        : null;
      if (!g) continue;
      const lines =
        g.type === "LineString"
          ? [g.coordinates as number[][]]
          : g.type === "MultiLineString"
            ? (g.coordinates as number[][][])
            : [];
      const w = (k: string) => {
        const v = base.get(r.id)?.get(k)?.value;
        return typeof v === "number" && Number.isFinite(v) ? v : null;
      };
      rows.push({
        id: r.id,
        stable_key: r.stable_key,
        kind: r.kind,
        lines: lines.map(local),
        surface_width_m: w("road.surface_width_m"),
        sidewalk_left_m: w("road.sidewalk_left_m"),
        sidewalk_right_m: w("road.sidewalk_right_m"),
      });
    }
  return buildRoadGrid(rows);
}

type RoadGrid = Awaited<ReturnType<typeof roadsGrid>>;

/** How far around a building its doors and walks look for other buildings, lots and roads. */
const SITE_M = 60;

type Pt = [number, number];

/**
 * For each building (by row): the other footprints, the neighbours' lots and the roads within reach,
 * in local metres, for placing its walk. Lots are the outlines of the parcels buildings stand on
 * (`on_parcel`); a parcel the building is linked to, or stands inside, is its own and not listed.
 * Roads carry the widths that put the sidewalk's edge. Everything is looked up on a grid by box.
 */
async function siteInput(
  sql: Sql,
  townId: string,
  roadGrid: RoadGrid,
  parcelKinds: string[],
  P: ReturnType<typeof projector>,
  ids: string[],
  rings: Pt[][],
) {
  const local = (c: number[][]) => c.map(([lon, lat]) => P.toLocal(lon!, lat!, 0).slice(0, 2) as Pt);
  // Lots: each parcel's outer rings, and which parcels each building is linked to.
  const lots: { id: string; rings: Pt[][]; box: ReturnType<typeof boxOf> }[] = [];
  const lotGrid = new Grid<(typeof lots)[number]>(100);
  const own = new Map<string, Set<string>>();
  if (parcelKinds.length) {
    for (const r of await sql<{ id: string; geom: string }[]>`
      SELECT rg.entity_id AS id, ST_AsGeoJSON(ST_Multi(rg.geom)) AS geom
      FROM resolved_geometry rg
      JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind IN ${sql(parcelKinds)}`) {
      const g = JSON.parse(r.geom) as { type: string; coordinates: number[][][][] };
      if (g.type !== "MultiPolygon") continue;
      const outer = g.coordinates.map((poly) => local(poly[0]!));
      const lot = { id: r.id, rings: outer, box: boxOf(outer.flat()) };
      lots.push(lot);
      lotGrid.add(lot, lot.box);
    }
    for (const l of await currentLinks(sql, townId))
      if (l.rel === "on_parcel") {
        let set = own.get(l.from);
        if (!set) own.set(l.from, (set = new Set()));
        set.add(l.to);
      }
  }
  const boxes = rings.map((r) => boxOf(r));
  const ringGrid = new Grid<number>(100);
  for (const [j, b] of boxes.entries()) ringGrid.add(j, b);
  const centre = rings.map(
    (r) => [r.reduce((t, p) => t + p[0], 0) / r.length, r.reduce((t, p) => t + p[1], 0) / r.length] as Pt,
  );
  return (i: number) => {
    const c = centre[i]!;
    const mine = own.get(ids[i]!);
    const lotsAround = lotGrid
      .near(boxes[i]!, SITE_M)
      .filter((l) => !mine?.has(l.id) && !l.rings.some((r) => pointInRing(c, r)));
    return {
      others: ringGrid
        .near(boxes[i]!, SITE_M + 40)
        .filter((j) => j !== i)
        .map((j) => rings[j]!),
      other_ids: ringGrid
        .near(boxes[i]!, SITE_M + 40)
        .filter((j) => j !== i)
        .map((j) => ids[j]!),
      // The roads whose boxes come within reach of any part of the building, not just its middle.
      roads: nearRoads(roadGrid, boxes[i]!, SITE_M),
      lots: lotsAround.flatMap((l) => l.rings),
      lot_ids: lotsAround.map((l) => l.id),
    };
  };
}

/** How far around a building its neighbours' numbers are read, to tell which way numbers rise. */
const NEIGHBOUR_M = 90;

/**
 * For each building: the per-home records it links to (`has_record`), the address points inside it
 * (`contains`), and the other address points within reach, all from active pack versions.
 */
async function homesInput(
  sql: Sql,
  townId: string,
  layers: PackManifest["layers"],
  base: Map<string, Map<string, Winner>>,
  P: ReturnType<typeof projector>,
  forbidden: Set<string>,
) {
  const links = (await currentLinks(sql, townId)).filter(
    (l) => l.rel === "contains" || l.rel === "has_record",
  );
  // Values from a source whose licence forbids redistribution, or under a key that is not public,
  // never reach the published homes (publish's own filters cannot see inside a composed value).
  const hidden = new Set(
    (await sql<{ key: string }[]>`SELECT key FROM attribute_defs WHERE NOT public`).map((r) => r.key),
  );
  // An address point the town has erased never reaches a homes value, however its label was written.
  const redactor = await loadRedactor(sql, townId);
  const pointKinds = [
    ...new Set(
      layers.flatMap((l) =>
        l.links
          .filter((k) => k.contains && k.to_kind !== "card" && k.to_kind !== "roof_scan")
          .map((k) => k.to_kind),
      ),
    ),
  ];
  const points = new Map<string, { e: number; n: number }>();
  if (pointKinds.length)
    for (const r of await sql<{ id: string; lon: number; lat: number }[]>`
      SELECT rg.entity_id AS id, ST_X(ST_PointOnSurface(rg.geom)) AS lon, ST_Y(ST_PointOnSurface(rg.geom)) AS lat
      FROM resolved_geometry rg JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId}
        AND e.kind IN ${sql(pointKinds)}`) {
      const [e, n] = P.toLocal(r.lon, r.lat, 0);
      points.set(r.id, { e: e!, n: n! });
    }
  const val = (id: string, k: string) => {
    const w = base.get(id)?.get(k);
    if (!w || hidden.has(k) || (w.source_id && forbidden.has(w.source_id))) return undefined;
    return w.value;
  };
  const sourceOf = (id: string, k: string) => base.get(id)?.get(k)?.source_id ?? null;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const numOr = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const address = (id: string): AddressPoint | null => {
    const at = points.get(id);
    if (!at) return null;
    const number_label =
      str(val(id, "address.number_label")) ?? numOr(val(id, "address.number"))?.toString() ?? null;
    const street = str(val(id, "address.street"));
    if (redactor.addressPointBlocked(str(val(id, "address.label")), number_label, street)) return null;
    return { number_label, number: numOr(val(id, "address.number")), street, ...at, entity_id: id };
  };
  // A coarse grid over the address points, for the neighbour search.
  const cell = NEIGHBOUR_M;
  const grid = new Map<string, string[]>();
  for (const [id, p] of points) {
    const k = `${Math.floor(p.e / cell)},${Math.floor(p.n / cell)}`;
    let list = grid.get(k);
    if (!list) grid.set(k, (list = []));
    list.push(id);
  }
  const inside = new Map<string, string[]>();
  const records = new Map<string, string[]>();
  for (const l of links) {
    // Only address points count as "inside"; a card is also contained by its building but is no address.
    if (l.rel === "contains" && !points.has(l.to)) continue;
    const m = l.rel === "contains" ? inside : records;
    let list = m.get(l.from);
    if (!list) m.set(l.from, (list = []));
    list.push(l.to);
  }
  return (id: string, ring: [number, number][]) => {
    const ins = (inside.get(id) ?? []).map(address).filter((a): a is AddressPoint => !!a);
    if (!ins.length) return undefined;
    const recIds = [...new Set(records.get(id) ?? [])].filter((r) => str(val(r, "home.number")) !== null);
    const recs: HomeRecord[] = recIds.map((r) => ({
      number: str(val(r, "home.number")),
      unit: str(val(r, "home.unit")),
      storeys: numOr(val(r, "home.storeys")),
      type: str(val(r, "home.type")),
    }));
    // The homes value is credited to the records it rests on (or the address points, without any).
    const source_id = recIds.length
      ? sourceOf(recIds[0]!, "home.number")
      : sourceOf((inside.get(id) ?? [])[0]!, "address.label");
    const ce = ring.reduce((t, p) => t + p[0], 0) / ring.length;
    const cn = ring.reduce((t, p) => t + p[1], 0) / ring.length;
    const own = new Set(inside.get(id));
    const neighbours: AddressPoint[] = [];
    const gx = Math.floor(ce / cell);
    const gy = Math.floor(cn / cell);
    for (let x = gx - 1; x <= gx + 1; x++)
      for (let y = gy - 1; y <= gy + 1; y++)
        for (const pid of grid.get(`${x},${y}`) ?? []) {
          if (own.has(pid)) continue;
          const p = points.get(pid)!;
          if (Math.hypot(p.e - ce, p.n - cn) > NEIGHBOUR_M) continue;
          const a = address(pid);
          if (a) neighbours.push(a);
        }
    // Records sorted so the estimate never depends on link order.
    recs.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const thing_ids = [...new Set([...recIds, ...ins.map((a) => a.entity_id!)])];
    return { records: recs, inside: ins, neighbours, source_id, thing_ids };
  };
}

/**
 * The town's links from active pack versions. A `contains` link counts only while the outlines
 * resolved now still hold the target: a corrected address point that moved out of a building stops
 * counting there, though the link row (append-only) stays.
 */
async function currentLinks(sql: Sql, townId: string) {
  return sql<{ from: string; to: string; rel: string }[]>`
    SELECT l.from_entity_id AS from, l.to_entity_id AS to, l.rel FROM entity_links l
    JOIN pack_versions lv ON lv.id = l.pack_version_id AND lv.status <> 'revoked'
    JOIN town_packs tp ON tp.town_id = ${townId} AND tp.pack_id = lv.pack_id AND tp.enabled AND ${linkCounts(sql, "l", "tp")}
    JOIN entities e ON e.id = l.from_entity_id AND e.town_id = ${townId}
    WHERE l.rel <> 'contains' OR EXISTS (
      SELECT 1 FROM resolved_geometry ga JOIN resolved_geometry gb ON ST_Contains(ga.geom, gb.geom)
      WHERE ga.entity_id = l.from_entity_id AND gb.entity_id = l.to_entity_id)`;
}

/** A digest of the town's active links, so a resolve after new links re-derives. */
/** What retractions and erasures stand now. Empty when there are none, so a town without any keeps its fingerprint. */
async function withdrawalsFingerprint(sql: Sql, townId: string): Promise<string> {
  const [r] = await sql<{ h: string | null; g: string | null }[]>`
    SELECT (SELECT md5(string_agg(x.claim_id::text || ':' || x.retracted_seq::text, ',' ORDER BY x.claim_id))
        FROM claim_retractions x JOIN claims c ON c.id = x.claim_id
        JOIN entities e ON e.id = c.entity_id AND e.town_id = ${townId}
        LEFT JOIN pack_versions cv ON cv.id = c.pack_version_id
        LEFT JOIN pack_versions xv ON xv.id = x.pack_version_id
        LEFT JOIN packs xp ON xp.id = xv.pack_id
        WHERE (xp.name IS NULL OR xp.name NOT IN (${SEEDER_DERIVED}, ${SEEDER_ESTIMATES}))
          AND (cv.id IS NULL OR cv.status <> 'revoked')
          AND (xv.id IS NULL OR xv.status <> 'revoked')) AS h,
      (SELECT md5(string_agg(d.value_hmac || d.scope_rule || d.erased_at::text, ',' ORDER BY d.value_hmac, d.scope_rule))
        FROM claim_redactions d WHERE d.town_id = ${townId}) AS g`;
  return r?.h || r?.g ? `${r.h ?? ""}|${r.g ?? ""}` : "";
}

async function linksFingerprint(sql: Sql, townId: string): Promise<string> {
  const [r] = await sql<{ h: string | null }[]>`
    SELECT md5(string_agg(l.from_entity_id::text || l.to_entity_id::text || l.rel, ',' ORDER BY l.from_entity_id, l.to_entity_id, l.rel)) AS h
    FROM entity_links l
    JOIN pack_versions lv ON lv.id = l.pack_version_id AND lv.status <> 'revoked'
    JOIN town_packs tp ON tp.town_id = ${townId} AND tp.pack_id = lv.pack_id AND tp.enabled AND ${linkCounts(sql, "l", "tp")}
    JOIN entities e ON e.id = l.from_entity_id AND e.town_id = ${townId}`;
  return r?.h ?? "";
}
