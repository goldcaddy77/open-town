// The database side of conflation: read what the town holds, run the pure matcher, write back aliases,
// lineage, incarnation windows and the entity each staged record belongs to. All matching lives in
// `conflate()`; nothing here decides anything, so the same town and the same pack give the same rows.
import { type ConflateSpec, type Method, strengthSql } from "@opentown/contracts";
import type { Sql } from "../db";
import { claimCounts, claimOpen, geometryCounts } from "../db/intervals";
import { GONE_NOTE } from "../resolve/gone";
import { pick } from "../resolve/pick";
import { storedTrueDate } from "../true-date";
import { DETACH_BY_HAND } from "../withdraw";
import { conflate, type Geom, suppressPointOverlaps, totals } from "./index";
import { type MarkedItem, reviewIdOf, reviewItems } from "./review";
import type {
  Alias,
  Ambiguous,
  ConflationResult,
  ExistingClaim,
  ExistingEntity,
  FeatureKind,
  Incoming,
  IncomingAttr,
  Lineage,
} from "./types";

export interface StagedRecord {
  /** The record's id in its source (the layer's id field). */
  k: string;
  /** The hash of the staged outline. */
  h: string;
  props: Record<string, unknown>;
  /** The day the record was true, or null when its source does not say (never the day it was loaded). */
  d: string | null;
}

export interface ConflateJob {
  townId: string;
  versionId: string;
  packId: string;
  /** The source's key, and the prefix its claims' external ids carry. */
  namespace: string;
  prefix: string;
  spec: ConflateSpec;
  entityKind: string;
  method: string;
  records: StagedRecord[];
  /** Staged claims, as they will be written. */
  claims: { k: string; key: string; v: string; m: string; d: string | null }[];
  /** Names of the lists a person has looked at: a load whose list is one of these goes in. */
  reviewed?: ReadonlySet<string>;
}

/** What the ingest does with the staged rows once matching is done. */
export interface ConflatePlan {
  /** Staged record id to the entity its rows belong to. */
  entity: Map<string, string>;
  /** Records whose outline is written; a match to another source's entity adds attributes only. */
  keepGeometry: Set<string>;
  /** `k\0key\0reason` triples not current: the town already says the same, or says it more strongly. They are kept, closed. */
  dropClaims: Set<string>;
  result: ConflationResult;
  counts: Record<string, number>;
  /** What this load did to things the town already had, as the world event records it. */
  review: MarkedItem[];
  /** Records that fit two things nearly as well: listed, neither matched nor added. */
  ambiguous: Ambiguous[];
}

/**
 * A sync that would put more new things into the town than it matches, for a source the town already
 * has, is held: nothing it did is kept, and the caller names it in the report.
 */
export class HeldSync extends Error {
  constructor(
    readonly layer: string,
    readonly minted: number,
    readonly matched: number,
  ) {
    super(
      `layer ${layer}: held back, it would add ${minted} new entities and match only ${matched} of what the town already has from this source`,
    );
    this.name = "HeldSync";
  }
}

/**
 * A load that would close, replace or split a house, or move an id from one tree or street thing to another,
 * is held before anything is written. The list says which things carry a fact set by hand; the load goes in
 * only when the list is named as reviewed (`opentown sync --reviewed ID`).
 */
export class HeldForReview extends HeldSync {
  constructor(
    layer: string,
    readonly reviewId: string,
    readonly items: MarkedItem[],
  ) {
    super(layer, 0, 0);
    this.name = "HeldForReview";
    const hand = items.filter((i) => i.handSet).length;
    this.message = `layer ${layer}: held for a look, it would change ${items.length} things the town already has${hand ? ` (${hand} carry a hand-set fact)` : ""}; name list ${reviewId} as reviewed to load it`;
  }
}

const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The shape of a record in the town's working projection, in metres, centimetre precision. */
const shapeSql = (sql: Sql, col: string, kind: FeatureKind) =>
  kind === "tree" || kind === "furniture"
    ? sql`ST_Centroid(${sql(col)})`
    : sql`ST_GeometryN(ST_Multi(${sql(col)}), 1)`;

type GeoJson = { type: string; coordinates: unknown };

export function toGeom(json: string): Geom | null {
  const g = JSON.parse(json) as GeoJson;
  const pt = (c: unknown) => ({ x: (c as number[])[0]!, y: (c as number[])[1]! });
  const c = g.coordinates as unknown[];
  switch (g.type) {
    case "Point":
      return { type: "point", ...pt(c) };
    case "Polygon":
      return { type: "polygon", ring: (c[0] as unknown[]).map(pt) };
    case "LineString":
      return { type: "line", pts: c.map(pt) };
    default:
      return null;
  }
}

const attrOf = (_job: ConflateJob, c: ConflateJob["claims"][number]): IncomingAttr => ({
  value: JSON.parse(c.v),
  method: c.m as IncomingAttr["method"],
  precedence: 0,
  as_of: c.d,
});

/**
 * Match one layer's staged records (table `stage`, outlines in WGS 84) to the town's entities of the
 * same kind, then record the verdict: new incarnations, closed ones, aliases, lineage. Returns what the
 * caller needs to point the staged rows at their entities and leave out what adds nothing.
 */
export async function conflateStaged(sql: Sql, job: ConflateJob): Promise<ConflatePlan> {
  const kind = job.spec.kind;
  const [t] = await sql<{ prec: number | null }[]>`
    SELECT (SELECT precedence FROM town_packs WHERE town_id = ${job.townId} AND pack_id = ${job.packId}::uuid) AS prec`;
  const precedence = t!.prec ?? 10;

  // What the town showed before this version came in. A row from before intervals counts only while
  // its own version is the pack's active one, and the version being ingested already is: so for each
  // pack whose active version has not finished ingesting here, the version it last finished is read as
  // standing too, or every tree it wrote would look absent and be written again.
  const standingBefore = (r: string, tp: string) => sql`(${sql(r)}.asserted_seq IS NULL
    AND NOT EXISTS (SELECT 1 FROM ingest_runs a WHERE a.town_id = ${sql(tp)}.town_id
      AND a.pack_version_id = ${sql(tp)}.active_version_id AND a.finished_at IS NOT NULL)
    AND ${sql(r)}.pack_version_id = (SELECT ir.pack_version_id FROM ingest_runs ir
      JOIN pack_versions rv ON rv.id = ir.pack_version_id AND rv.status <> 'revoked'
      WHERE ir.town_id = ${sql(tp)}.town_id AND rv.pack_id = ${sql(tp)}.pack_id AND ir.finished_at IS NOT NULL
        AND ir.pack_version_id <> ${sql(tp)}.active_version_id
      ORDER BY ir.finished_at DESC, ir.pack_version_id LIMIT 1))`;
  const geomSeen = (g: string, tp: string) =>
    sql`(${geometryCounts(sql, g, tp)} OR ${standingBefore(g, tp)})`;
  const claimSeen = (c: string, tp: string) => sql`(${claimCounts(sql, c, tp)} OR ${standingBefore(c, tp)})`;

  // The staged records, in metres.
  const staged = await sql<{ k: string; h: string; json: string }[]>`
    SELECT s.k, s.h, ST_AsGeoJSON(ST_Transform(${shapeSql(sql, "s.g", kind)}, t.working_srid), 2) AS json
    FROM stage s JOIN towns t ON t.id = ${job.townId}`;
  const propsOf = new Map(job.records.map((r) => [`${r.k}\u0000${r.h}`, r.props]));
  const dateOf = new Map(job.records.map((r) => [`${r.k}\u0000${r.h}`, r.d]));
  const attrsOf = new Map<string, Record<string, IncomingAttr>>();
  for (const c of job.claims) {
    const a = attrsOf.get(c.k) ?? {};
    a[c.key] = { ...attrOf(job, c), precedence };
    attrsOf.set(c.k, a);
  }
  const f = job.spec.fields;
  const incoming: Incoming[] = [];
  for (const s of staged) {
    const geom = toGeom(s.json);
    if (!geom) continue;
    const p = propsOf.get(`${s.k}\u0000${s.h}`) ?? {};
    const str = (name?: string) => {
      const v = name ? p[name] : undefined;
      return v === null || v === undefined || v === "" ? undefined : String(v);
    };
    const num = (name?: string) => {
      const v = str(name);
      return v === undefined || !Number.isFinite(Number(v)) ? undefined : Number(v);
    };
    const bool = (name?: string) => {
      const v = str(name);
      return v === undefined ? undefined : /^(y|yes|true|1)$/i.test(v);
    };
    incoming.push({
      source_namespace: job.namespace,
      pack_version: job.versionId,
      external_id: `${job.prefix}${s.k}`,
      id_stability: job.spec.id_stability,
      kind,
      class: job.spec.class,
      geom,
      accuracy_m: job.spec.accuracy_m,
      as_of: dateOf.get(`${s.k}\u0000${s.h}`) ?? null,
      precedence,
      contributor: str(f.contributor),
      attrs: attrsOf.get(s.k),
      built_year: num(f.built_year),
      permit_date: str(f.permit_date),
      road_id: str(f.road_id),
      curb_side: str(f.curb_side),
      s_m: num(f.s_m),
      size: num(f.size),
      in_row: bool(f.in_row),
      tree_authority: job.spec.tree_authority,
      explicit_add: bool(f.explicit_add),
      coverage_area: str(f.coverage_area),
    });
  }

  // What the town holds of this kind: each entity's best open outline, who first drew it, its window.
  const rows = await sql<
    {
      id: string;
      stable_key: string;
      born_seq: string;
      valid_to: string | null;
      json: string | null;
      as_of: string | null;
      /** The outline read is open: false for a thing whose every outline is closed. */
      drawn: boolean | null;
      /** Who draws the outline read, when it is open. */
      drawn_ns: string | null;
      gmethod: Method | null;
      ns: string | null;
      pvid: string | null;
      prec: number | null;
      ext: string | null;
      suppressed: boolean;
      manifest: {
        layers?: { key: string; fields?: Record<string, { from: string }>; conflate?: ConflateSpec }[];
      } | null;
    }[]
  >`
    SELECT e.id, e.stable_key, e.born_seq::text AS born_seq, lower(e.valid_to_window)::text AS valid_to,
      g.json, g.as_of, g.drawn, g.drawn_ns, g.gmethod, o.ns, o.pvid, o.prec, o.ext, o.manifest,
      e.suppressed_by IS NOT NULL AS suppressed
    FROM entities e
    LEFT JOIN LATERAL (
      SELECT ST_AsGeoJSON(ST_Transform(${shapeSql(sql, "x.geom", kind)}, t.working_srid), 2) AS json,
        to_char(${storedTrueDate(sql, "x", "xv")}, 'YYYY-MM-DD') AS as_of,
        (${geomSeen("x", "tp")}) AS drawn, x.source_namespace AS drawn_ns, x.method AS gmethod
      FROM geometry_claims x
      JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.status <> 'revoked'
      JOIN town_packs tp ON tp.town_id = e.town_id AND tp.pack_id = xv.pack_id AND tp.enabled
        AND (e.valid_to_window IS NOT NULL OR ${geomSeen("x", "tp")} OR EXISTS (
          SELECT 1 FROM claims gc WHERE gc.entity_id = e.id AND gc.key = 'thing.present' AND gc.note = ${GONE_NOTE}
            AND gc.asserted_seq IS NOT NULL AND ${claimOpen(sql, "gc")}))
      JOIN towns t ON t.id = e.town_id
      WHERE x.entity_id = e.id
      -- A closed incarnation, or a thing its list has dropped, keeps its last outline even once retracted, so aliases and lineage still reach it
      -- (a source that lists the thing again finds it, rather than adding a second).
      ORDER BY (${geomSeen("x", "tp")}) DESC, ${sql.unsafe(strengthSql("x.method"))}, ${storedTrueDate(sql, "x", "xv")} DESC NULLS LAST,
        tp.precedence DESC, x.asserted_seq DESC NULLS LAST, x.id LIMIT 1) g ON true
    LEFT JOIN LATERAL (
      -- A row from before intervals names neither its source nor its record: the source row and the layer say it.
      SELECT COALESCE(x.source_namespace, xs.key) AS ns, x.pack_version_id::text AS pvid, tp.precedence AS prec,
        COALESCE(x.external_id, xl.key || '/' || e.stable_key) AS ext, xv.manifest AS manifest
      FROM geometry_claims x JOIN pack_versions xv ON xv.id = x.pack_version_id
      LEFT JOIN sources xs ON xs.id = x.source_id
      LEFT JOIN LATERAL (SELECT min(l.key) AS key FROM layers l WHERE l.pack_version_id = x.pack_version_id
        AND l.entity_kind = e.kind AND l.source_id = x.source_id) xl ON true
      LEFT JOIN town_packs tp ON tp.town_id = e.town_id AND tp.pack_id = xv.pack_id
      WHERE x.entity_id = e.id
      ORDER BY x.asserted_seq ASC NULLS FIRST, x.id LIMIT 1) o ON true
    WHERE e.town_id = ${job.townId} AND e.kind = ${job.entityKind}
    ORDER BY e.id`;
  // Entities the pack's last finished version wrote before intervals existed, that the reading above still
  // cannot see: matching would call them absent and write every one again, so stop before anything is written.
  const [blind] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM entities e
    WHERE e.town_id = ${job.townId} AND e.kind = ${job.entityKind} AND e.valid_to_window IS NULL
      AND EXISTS (SELECT 1 FROM geometry_claims x WHERE x.entity_id = e.id AND x.asserted_seq IS NULL
        AND x.pack_version_id = (SELECT ir.pack_version_id FROM ingest_runs ir
          JOIN pack_versions rv ON rv.id = ir.pack_version_id AND rv.status <> 'revoked'
          WHERE ir.town_id = e.town_id AND rv.pack_id = ${job.packId}::uuid AND ir.finished_at IS NOT NULL
            AND ir.pack_version_id <> ${job.versionId}::uuid
          ORDER BY ir.finished_at DESC, ir.pack_version_id LIMIT 1))
      AND NOT EXISTS (SELECT 1 FROM geometry_claims x
        JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.status <> 'revoked'
        JOIN town_packs tp ON tp.town_id = e.town_id AND tp.pack_id = xv.pack_id AND tp.enabled
        WHERE x.entity_id = e.id AND ${geomSeen("x", "tp")})`;
  if (blind!.n)
    throw new Error(
      `layer ${job.prefix.replace(/\/$/, "")}: ${blind!.n} ${job.entityKind} entities written before intervals cannot be seen by the matcher; run \`opentown backfill-intervals\` first. Nothing was written.`,
    );
  const keys = new Set(rows.map((r) => r.stable_key));
  const existing: ExistingEntity[] = [];
  // The layer that first drew an entity says its class and accuracy, and which attributes carry its matching fields.
  const originLayer = new Map<
    string,
    { key: string; fields?: Record<string, { from: string }>; conflate?: ConflateSpec } | undefined
  >();
  for (const r of rows) {
    const geom = r.json ? toGeom(r.json) : null;
    if (!geom) continue;
    const layerKey = r.ext?.split("/")[0];
    const layer = r.manifest?.layers?.find((l) => l.key === layerKey);
    originLayer.set(r.id, layer);
    existing.push({
      id: r.id,
      kind,
      class: layer?.conflate ? layer.conflate.class : job.spec.class,
      geom,
      accuracy_m: layer?.conflate ? layer.conflate.accuracy_m : job.spec.accuracy_m,
      as_of: r.as_of,
      method: r.gmethod ?? undefined,
      born_seq: Number(r.born_seq),
      valid_to: r.valid_to,
      suppressed: r.suppressed,
      origin: r.ns && r.pvid ? { source_namespace: r.ns, pack_version: r.pvid } : null,
      precedence: r.prec ?? 0,
      claims: [],
    });
  }
  const byId = new Map(existing.map((e) => [e.id, e]));
  // A thing with no outline open (its list dropped it) is drawn again from the source that lists it now.
  const drawnBy = new Map(rows.filter((r) => r.drawn && r.drawn_ns).map((r) => [r.id, r.drawn_ns]));
  const undrawn = new Set(rows.filter((r) => r.valid_to === null && r.drawn === false).map((r) => r.id));

  // The claims already standing on them, from other packs: a pack's own earlier rows are re-judged
  // each time, so rerunning a pack never makes its own values look like somebody else's.
  const claims = await sql<
    {
      id: string;
      entity_id: string;
      key: string;
      value: unknown;
      method: string;
      precedence: number;
      as_of: string | null;
      credit: string | null;
      pinned: boolean;
      foreign: boolean;
    }[]
  >`
    SELECT c.id, c.entity_id, c.key, c.value, c.method, tp.precedence, to_char(${storedTrueDate(sql, "c", "v")}, 'YYYY-MM-DD') AS as_of,
      COALESCE(c.source_namespace, cs.key) AS credit,
      EXISTS (SELECT 1 FROM resolution_pins p WHERE p.claim_id = c.id) AS pinned,
      v.pack_id <> ${job.packId}::uuid AS foreign
    FROM claims c
    LEFT JOIN sources cs ON cs.id = c.source_id
    JOIN entities e ON e.id = c.entity_id AND e.town_id = ${job.townId} AND e.kind = ${job.entityKind}
    JOIN pack_versions v ON v.id = c.pack_version_id AND v.status <> 'revoked'
    JOIN town_packs tp ON tp.town_id = ${job.townId} AND tp.pack_id = v.pack_id AND tp.enabled AND ${claimSeen("c", "tp")}
    WHERE NOT c.asserted_absent AND c.value <> 'null'::jsonb
    ORDER BY c.id`;
  // Matching fields (road, curb side, position along it, size, coverage) come from the standing values of the
  // attributes the originating layer maps from the same source fields, whichever pack holds them now.
  const claimsOf = new Map<string, (typeof claims)[number][]>();
  for (const c of claims) {
    const l = claimsOf.get(c.entity_id) ?? [];
    l.push(c);
    claimsOf.set(c.entity_id, l);
  }
  // Per layer and field: the attribute keys fed by the same source field, worked out once.
  // Keyed by the layer object itself: a layer key is only unique within one pack manifest.
  const keysCache = new Map<object, Map<string, Set<string>>>();
  const matchKeys = (
    layer: { key: string; fields?: Record<string, { from: string }> },
    src: string,
  ): Set<string> => {
    let perLayer = keysCache.get(layer);
    if (!perLayer) {
      perLayer = new Map();
      keysCache.set(layer, perLayer);
    }
    let ks = perLayer.get(src);
    if (!ks) {
      ks = new Set(
        Object.entries(layer.fields ?? {})
          .filter(([, f]) => f.from === src)
          .map(([k]) => k),
      );
      perLayer.set(src, ks);
    }
    return ks;
  };
  const matchField = (
    e: ExistingEntity,
    name: "road_id" | "curb_side" | "s_m" | "size" | "coverage_area",
  ) => {
    const layer = originLayer.get(e.id);
    const src = layer?.conflate?.fields?.[name];
    if (!layer || !src) return undefined;
    const ks = matchKeys(layer, src);
    // The winning standing claim, by the same ranking resolve uses, so the value never depends on row order.
    const hit = pick(
      (claimsOf.get(e.id) ?? [])
        .filter((c) => ks.has(c.key))
        .map((c) => ({
          id: c.id,
          value: c.value,
          method: c.method as ExistingClaim["method"],
          confidence: "medium" as const,
          precedence: c.precedence,
          as_of: c.as_of,
          source_key: null,
          pinned: c.pinned,
        })),
    );
    return hit?.value === undefined || hit.value === null ? undefined : hit.value;
  };
  for (const e of existing) {
    const str = (n: "road_id" | "curb_side" | "coverage_area") => {
      const v = matchField(e, n);
      return v === undefined ? undefined : String(v);
    };
    const num = (n: "s_m" | "size") => {
      const v = matchField(e, n);
      return v === undefined || !Number.isFinite(Number(v)) ? undefined : Number(v);
    };
    e.road_id = str("road_id");
    e.curb_side = str("curb_side");
    e.coverage_area = str("coverage_area");
    e.s_m = num("s_m");
    e.size = num("size");
  }
  for (const c of claims.filter((c) => c.foreign))
    byId.get(c.entity_id)?.claims?.push({
      id: c.id,
      key: c.key,
      value: c.value,
      method: c.method as ExistingClaim["method"],
      precedence: c.precedence,
      as_of: c.as_of,
      credit: c.credit ?? "",
      pinned: c.pinned,
    });

  const aliasRows = await sql<
    {
      entity_id: string;
      source_namespace: string;
      external_id: string;
      pv: string | null;
      detached: boolean;
      by_hand: boolean;
    }[]
  >`
    SELECT a.entity_id, a.source_namespace, a.external_id, a.pack_version_id::text AS pv, a.detached_at IS NOT NULL AS detached,
      starts_with(COALESCE(a.detach_reason, ''), ${DETACH_BY_HAND}) AS by_hand
    FROM entity_aliases a JOIN entities e ON e.id = a.entity_id
    WHERE e.town_id = ${job.townId} AND e.kind = ${job.entityKind} AND a.source_namespace = ${job.namespace}
    ORDER BY a.id`;
  const aliases: Alias[] = aliasRows.map((a) => ({
    source_namespace: a.source_namespace,
    external_id: a.external_id,
    entity_id: a.entity_id,
    pack_version: a.pv ?? undefined,
    detached: a.detached,
    detached_by_hand: a.by_hand,
  }));
  // An entity this source drew before aliases were kept is known by the id its first outline carries:
  // that stands in for the alias, so two records on one spot each find their own entity, and the
  // alias is written once the match is made.
  const aliasKnown = new Set(aliasRows.map((a) => `${a.source_namespace}\u0000${a.external_id}`));
  const inherited: Alias[] = [];
  for (const r of rows) {
    if (r.ns !== job.namespace || !r.ext?.startsWith(job.prefix) || !byId.has(r.id)) continue;
    if (aliasKnown.has(`${r.ns}\u0000${r.ext}`)) continue;
    aliasKnown.add(`${r.ns}\u0000${r.ext}`);
    inherited.push({
      source_namespace: r.ns,
      external_id: r.ext,
      entity_id: r.id,
      pack_version: r.pvid ?? undefined,
    });
  }
  aliases.push(...inherited);
  const lineage = await sql<{ from: string; to: string; kind: Lineage["kind"] }[]>`
    SELECT l.from_entity_id AS "from", l.to_entity_id AS "to", l.kind
    FROM entity_lineage l JOIN entities e ON e.id = l.from_entity_id
    WHERE e.town_id = ${job.townId} AND e.kind = ${job.entityKind}
    ORDER BY l.from_entity_id, l.to_entity_id, l.kind`;
  const [topRow] = await sql<{ top: string }[]>`
    SELECT COALESCE(max(born_seq), 0)::text AS top FROM entities WHERE town_id = ${job.townId}`;

  const result = conflate(incoming, existing, aliases, lineage, { born_seq_floor: Number(topRow?.top ?? 0) });

  // A source the town already has, and a run that would add more new things than it matches: a version
  // that doubles the list. Held before anything is written; replacements of a closed entity are not new.
  const heirs = new Set(result.lineage.filter((l) => l.kind !== "part_of").map((l) => l.to));
  const matchedHere = result.matches.filter((m) => m.source_namespace === job.namespace).length;
  const mintedHere = result.minted.filter(
    (m) => m.source_namespace === job.namespace && !heirs.has(m.entity_id),
  ).length;
  // Only what the source stands on now counts: a record taken off by hand, or a pack taken out, leaves nothing to double.
  const standing =
    aliasRows.some((a) => !a.detached) || rows.some((r) => r.drawn && (r.drawn_ns ?? r.ns) === job.namespace);
  if (mintedHere > matchedHere && standing)
    throw new HeldSync(job.prefix.replace(/\/$/, ""), mintedHere, matchedHere);

  // A load that would change things the town already has waits for a look, before anything is written.
  const changes = reviewItems(result);
  const marked: MarkedItem[] = [];
  if (changes.length) {
    const hand = await handSetEntities(sql, job.townId, [...new Set(changes.map((c) => c.entity))]);
    for (const c of changes) marked.push({ ...c, handSet: hand.has(c.entity) });
    const reviewId = reviewIdOf(job.prefix.replace(/\/$/, ""), changes);
    if (!job.reviewed?.has(reviewId))
      throw new HeldForReview(job.prefix.replace(/\/$/, ""), reviewId, marked);
  }

  // New incarnations first, so everything after can name them.
  const real = new Map<string, string>();
  for (const id of byId.keys()) real.set(id, id);
  const kOf = (external: string) => external.slice(job.prefix.length);
  for (const m of result.minted) {
    const k = kOf(m.external_id);
    let key = k;
    // A reused source id (a rebuilt house, a renumbered row) may not take a key the town already holds.
    for (let n = m.born_seq; keys.has(key); n++) key = `${k}~${n}`;
    keys.add(key);
    const [e] = await sql<{ id: string }[]>`
      INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id, born_seq, valid_from_window)
      VALUES (${job.townId}, ${job.entityKind}, ${key}, ${job.versionId}::uuid, ${m.born_seq},
        CASE WHEN ${m.valid_from}::date IS NULL THEN NULL
          ELSE daterange(${m.valid_from}::date, ${m.valid_from}::date, '[]') END)
      RETURNING id`;
    real.set(m.entity_id, e!.id);
  }
  const id = (x: string) => real.get(x) ?? x;
  for (const c of result.closed)
    await sql`UPDATE entities SET valid_to_window = daterange(${c.valid_to}::date, ${c.valid_to}::date, '[]')
      WHERE id = ${id(c.entity_id)}::uuid AND valid_to_window IS NULL`;
  for (const d of result.alias_detaches)
    await sql`UPDATE entity_aliases SET detached_at = now(), detach_reason = ${d.reason}
      WHERE source_namespace = ${d.source_namespace} AND external_id = ${d.external_id}
        AND entity_id = ${id(d.entity_id)}::uuid AND detached_at IS NULL`;
  for (const a of result.alias_upserts)
    await sql`INSERT INTO entity_aliases (entity_id, source_namespace, external_id, pack_version_id, id_stability)
      SELECT ${id(a.entity_id)}::uuid, ${a.source_namespace}, ${a.external_id}, ${job.versionId}::uuid, ${a.id_stability}
      WHERE NOT EXISTS (SELECT 1 FROM entity_aliases x WHERE x.entity_id = ${id(a.entity_id)}::uuid
        AND x.source_namespace = ${a.source_namespace} AND x.external_id = ${a.external_id} AND x.detached_at IS NULL)`;
  const matchedTo = new Set(
    result.matches.map((m) => `${m.source_namespace}\u0000${m.external_id}\u0000${m.entity_id}`),
  );
  for (const a of inherited)
    if (matchedTo.has(`${a.source_namespace}\u0000${a.external_id}\u0000${a.entity_id}`))
      await sql`INSERT INTO entity_aliases (entity_id, source_namespace, external_id, pack_version_id, id_stability)
        SELECT ${a.entity_id}::uuid, ${a.source_namespace}, ${a.external_id}, ${job.versionId}::uuid, ${job.spec.id_stability}
        WHERE NOT EXISTS (SELECT 1 FROM entity_aliases x WHERE x.entity_id = ${a.entity_id}::uuid
          AND x.source_namespace = ${a.source_namespace} AND x.external_id = ${a.external_id} AND x.detached_at IS NULL)`;
  for (const l of result.lineage)
    await sql`INSERT INTO entity_lineage (from_entity_id, to_entity_id, kind)
      VALUES (${id(l.from)}::uuid, ${id(l.to)}::uuid, ${l.kind}) ON CONFLICT DO NOTHING`;

  // Two outlines of one building: the weaker keeps its row and is marked by the one drawn instead.
  if (kind === "building") {
    const marks = result.suppressed_overlap.map((m) => [id(m.entity_id), id(m.by)] as const);
    if (marks.length)
      await sql`UPDATE entities e SET suppressed_by = d.by
        FROM unnest(${marks.map((m) => m[0])}::uuid[], ${marks.map((m) => m[1])}::uuid[]) AS d(id, by)
        WHERE e.id = d.id AND e.suppressed_by IS DISTINCT FROM d.by`;
  }

  const entity = new Map<string, string>();
  const keepGeometry = new Set<string>();
  const minted = new Set(result.minted.map((m) => m.entity_id));
  const note = (ns: string, ext: string, eid: string) => {
    if (ns !== job.namespace) return;
    const k = kOf(ext);
    entity.set(k, id(eid));
    // A match to another source's entity adds attributes; only its own outline is ever rewritten.
    // Its own outline stays kept: the first one it drew, or the one it drew to bring a dropped thing back.
    if (
      minted.has(eid) ||
      undrawn.has(eid) ||
      drawnBy.get(eid) === job.namespace ||
      byId.get(eid)?.origin?.source_namespace === job.namespace
    )
      keepGeometry.add(k);
  };
  for (const m of result.minted) note(m.source_namespace, m.external_id, m.entity_id);
  for (const m of result.matches) note(m.source_namespace, m.external_id, m.entity_id);

  const review = marked.map((m) => ({
    ...m,
    entity: id(m.entity),
    to: m.to === undefined ? undefined : id(m.to),
  }));
  const dropClaims = new Set(
    result.field_drops.map((d) => `${kOf(d.external_id)}\u0000${d.key}\u0000${d.reason}`).sort(cmpStr),
  );
  const tot = totals(result);
  const p = job.prefix.replace(/\/$/, "");
  return {
    entity,
    keepGeometry,
    dropClaims,
    result,
    counts: {
      [`${p}_net_new`]: tot.net_new_count,
      [`${p}_refinements`]: tot.refinement_count,
      [`${p}_duplicates`]: tot.duplicate_count,
      [`${p}_trample_attempts`]: tot.trample_attempt_count,
      [`${p}_dropped`]: tot.dropped_count,
      [`${p}_cannot_link`]: tot.cannot_link_count,
      [`${p}_suppressed_overlap`]: result.suppressed_overlap.length,
      [`${p}_part_groups`]: result.part_groups.length,
      [`${p}_quarantined`]: tot.quarantined_packs.length,
      [`${p}_ambiguous`]: result.ambiguous.length,
    },
    review,
    ambiguous: result.ambiguous,
  };
}

/**
 * Of these things, the ones that carry a fact somebody set by hand: a pinned value, or a claim from a
 * corrections or contribution pack that still counts. One read for the whole list.
 */
export async function handSetEntities(sql: Sql, townId: string, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 5000) {
    const part = ids.slice(i, i + 5000);
    const rows = await sql<{ id: string }[]>`
      SELECT e.id FROM entities e
      WHERE e.id = ANY(${part}::uuid[]) AND e.town_id = ${townId}
        AND (EXISTS (SELECT 1 FROM resolution_pins p WHERE p.entity_id = e.id)
          OR EXISTS (SELECT 1 FROM claims c
            JOIN pack_versions cv ON cv.id = c.pack_version_id AND cv.status <> 'revoked'
            JOIN packs cp ON cp.id = cv.pack_id AND cp.kind IN ('corrections', 'contribution')
            JOIN town_packs ctp ON ctp.town_id = e.town_id AND ctp.pack_id = cp.id AND ctp.enabled
              AND ${claimCounts(sql, "c", "ctp")}
            WHERE c.entity_id = e.id AND NOT c.asserted_absent))`;
    for (const r of rows) out.add(r.id);
  }
  return out;
}

/**
 * Two trees of one town never stand within 1 m of each other and are both drawn: of each pair, the one
 * with more facts (then the lower id) stays, and the other keeps its row but is marked as suppressed by
 * it. Read from what the database holds now, so the same town gives the same marks on every run.
 * Returns how many are suppressed.
 */
export async function markOverlaps(sql: Sql, townId: string, entityKind: string): Promise<number> {
  const rows = await sql<{ id: string; x: number; y: number; facts: number }[]>`
    SELECT e.id, ST_X(p.pt) AS x, ST_Y(p.pt) AS y,
      (SELECT count(DISTINCT c.key)::int FROM claims c
        JOIN pack_versions cv ON cv.id = c.pack_version_id AND cv.status <> 'revoked'
        JOIN town_packs ctp ON ctp.town_id = e.town_id AND ctp.pack_id = cv.pack_id AND ctp.enabled
          AND ${claimCounts(sql, "c", "ctp")}
        WHERE c.entity_id = e.id AND NOT c.asserted_absent AND c.value <> 'null'::jsonb) AS facts
    FROM entities e
    JOIN LATERAL (
      SELECT ST_Transform(ST_Centroid(x.geom), t.working_srid) AS pt
      FROM geometry_claims x
      JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.status <> 'revoked'
      JOIN town_packs tp ON tp.town_id = e.town_id AND tp.pack_id = xv.pack_id AND tp.enabled
        AND ${geometryCounts(sql, "x", "tp")}
      JOIN towns t ON t.id = e.town_id
      WHERE x.entity_id = e.id
      ORDER BY ${sql.unsafe(strengthSql("x.method"))}, ${storedTrueDate(sql, "x", "xv")} DESC NULLS LAST,
        tp.precedence DESC, x.asserted_seq DESC NULLS LAST, x.id LIMIT 1) p ON true
    WHERE e.town_id = ${townId} AND e.kind = ${entityKind} AND e.valid_to_window IS NULL
      -- A tree a pack placed by hand is left alone: duplicate joining never undoes a spoken place.
      AND NOT EXISTS (SELECT 1 FROM claims o
        JOIN pack_versions ov ON ov.id = o.pack_version_id AND ov.status <> 'revoked'
        JOIN town_packs otp ON otp.town_id = e.town_id AND otp.pack_id = ov.pack_id AND otp.enabled
          AND ${claimCounts(sql, "o", "otp")}
        WHERE o.entity_id = e.id AND o.key = 'thing.offset_m' AND NOT o.asserted_absent)
    ORDER BY e.id`;
  const marks = suppressPointOverlaps(rows);
  const ids = marks.map((m) => m.entity_id);
  const by = marks.map((m) => m.by);
  await sql`UPDATE entities e SET suppressed_by = d.by
    FROM unnest(${ids}::uuid[], ${by}::uuid[]) AS d(id, by)
    WHERE e.id = d.id AND e.suppressed_by IS DISTINCT FROM d.by`;
  await sql`UPDATE entities SET suppressed_by = NULL
    WHERE town_id = ${townId} AND kind = ${entityKind} AND suppressed_by IS NOT NULL AND NOT (id = ANY(${ids}::uuid[]))`;
  return marks.length;
}

/**
 * A building hidden by another is shown again once the one that hid it is no longer drawn: closed, or with
 * no outline open (its list dropped it). Only the marks it finds stale are cleared; the rows stay.
 */
export async function clearStaleOverlaps(sql: Sql, townId: string, entityKind: string): Promise<number> {
  const r = await sql`UPDATE entities e SET suppressed_by = NULL
    FROM entities w
    WHERE w.id = e.suppressed_by AND e.town_id = ${townId} AND e.kind = ${entityKind} AND e.suppressed_by IS NOT NULL
      AND (w.valid_to_window IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM geometry_claims x
        JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.status <> 'revoked'
        JOIN town_packs tp ON tp.town_id = w.town_id AND tp.pack_id = xv.pack_id AND tp.enabled
        WHERE x.entity_id = w.id AND ${geometryCounts(sql, "x", "tp")}))`;
  return r.count;
}
