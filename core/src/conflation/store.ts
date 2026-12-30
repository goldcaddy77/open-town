// The database side of conflation: read what the town holds, run the pure matcher, write back aliases,
// lineage, incarnation windows and the entity each staged record belongs to. All matching lives in
// `conflate()`; nothing here decides anything, so the same town and the same pack give the same rows.
import type { ConflateSpec } from "@opentown/contracts";
import type { Sql } from "../db";
import { claimCounts, geometryCounts } from "../db/intervals";
import { pick } from "../resolve/pick";
import { conflate, type Geom, totals } from "./index";
import type {
  Alias,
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
  /** The date of the outline, else of the values, else the day of the ingest. */
  asOf: string | null;
  claimsAsOf: string | null;
  method: string;
  records: StagedRecord[];
  /** Staged claims, as they will be written. */
  claims: { k: string; key: string; v: string; m: string }[];
}

/** What the ingest does with the staged rows once matching is done. */
export interface ConflatePlan {
  /** Staged record id to the entity its rows belong to. */
  entity: Map<string, string>;
  /** Records whose outline is written; a match to another source's entity adds attributes only. */
  keepGeometry: Set<string>;
  /** `k\0key` pairs not written: the town already says the same, or says it more strongly. */
  dropClaims: Set<string>;
  result: ConflationResult;
  counts: Record<string, number>;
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

const attrOf = (job: ConflateJob, c: ConflateJob["claims"][number]): IncomingAttr => ({
  value: JSON.parse(c.v),
  method: c.m as IncomingAttr["method"],
  precedence: 0,
  as_of: job.claimsAsOf,
});

/**
 * Match one layer's staged records (table `stage`, outlines in WGS 84) to the town's entities of the
 * same kind, then record the verdict: new incarnations, closed ones, aliases, lineage. Returns what the
 * caller needs to point the staged rows at their entities and leave out what adds nothing.
 */
export async function conflateStaged(sql: Sql, job: ConflateJob): Promise<ConflatePlan> {
  const kind = job.spec.kind;
  const [t] = await sql<{ today: string; prec: number | null }[]>`
    SELECT to_char(current_date, 'YYYY-MM-DD') AS today,
      (SELECT precedence FROM town_packs WHERE town_id = ${job.townId} AND pack_id = ${job.packId}::uuid) AS prec`;
  const today = t!.today;
  const precedence = t!.prec ?? 10;
  const asOf = job.asOf ?? job.claimsAsOf ?? today;

  // The staged records, in metres.
  const staged = await sql<{ k: string; h: string; json: string }[]>`
    SELECT s.k, s.h, ST_AsGeoJSON(ST_Transform(${shapeSql(sql, "s.g", kind)}, t.working_srid), 2) AS json
    FROM stage s JOIN towns t ON t.id = ${job.townId}`;
  const propsOf = new Map(job.records.map((r) => [`${r.k}\u0000${r.h}`, r.props]));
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
      as_of: asOf,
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
      as_of: string;
      ns: string | null;
      pvid: string | null;
      prec: number | null;
      ext: string | null;
      manifest: {
        layers?: { key: string; fields?: Record<string, { from: string }>; conflate?: ConflateSpec }[];
      } | null;
    }[]
  >`
    SELECT e.id, e.stable_key, e.born_seq::text AS born_seq, lower(e.valid_to_window)::text AS valid_to,
      g.json, COALESCE(g.as_of, to_char(e.created_at, 'YYYY-MM-DD')) AS as_of, o.ns, o.pvid, o.prec, o.ext, o.manifest
    FROM entities e
    LEFT JOIN LATERAL (
      SELECT ST_AsGeoJSON(ST_Transform(${shapeSql(sql, "x.geom", kind)}, t.working_srid), 2) AS json,
        to_char(x.as_of, 'YYYY-MM-DD') AS as_of
      FROM geometry_claims x
      JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.status <> 'revoked'
      JOIN town_packs tp ON tp.town_id = e.town_id AND tp.pack_id = xv.pack_id AND tp.enabled
        AND (e.valid_to_window IS NOT NULL OR ${geometryCounts(sql, "x", "tp")})
      JOIN towns t ON t.id = e.town_id
      WHERE x.entity_id = e.id
      -- A closed incarnation keeps its last outline even once a successor retracted it, so aliases and lineage still reach it.
      ORDER BY (${geometryCounts(sql, "x", "tp")}) DESC, tp.precedence DESC, x.asserted_seq DESC NULLS LAST, x.id LIMIT 1) g ON true
    LEFT JOIN LATERAL (
      SELECT x.source_namespace AS ns, x.pack_version_id::text AS pvid, tp.precedence AS prec,
        x.external_id AS ext, xv.manifest AS manifest
      FROM geometry_claims x JOIN pack_versions xv ON xv.id = x.pack_version_id
      LEFT JOIN town_packs tp ON tp.town_id = e.town_id AND tp.pack_id = xv.pack_id
      WHERE x.entity_id = e.id
      ORDER BY x.asserted_seq ASC NULLS FIRST, x.id LIMIT 1) o ON true
    WHERE e.town_id = ${job.townId} AND e.kind = ${job.entityKind}
    ORDER BY e.id`;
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
      born_seq: Number(r.born_seq),
      valid_to: r.valid_to,
      origin: r.ns && r.pvid ? { source_namespace: r.ns, pack_version: r.pvid } : null,
      precedence: r.prec ?? 0,
      claims: [],
    });
  }
  const byId = new Map(existing.map((e) => [e.id, e]));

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
    SELECT c.id, c.entity_id, c.key, c.value, c.method, tp.precedence, to_char(c.as_of, 'YYYY-MM-DD') AS as_of,
      c.source_namespace AS credit,
      EXISTS (SELECT 1 FROM resolution_pins p WHERE p.claim_id = c.id) AS pinned,
      v.pack_id <> ${job.packId}::uuid AS foreign
    FROM claims c
    JOIN entities e ON e.id = c.entity_id AND e.town_id = ${job.townId} AND e.kind = ${job.entityKind}
    JOIN pack_versions v ON v.id = c.pack_version_id AND v.status <> 'revoked'
    JOIN town_packs tp ON tp.town_id = ${job.townId} AND tp.pack_id = v.pack_id AND tp.enabled AND ${claimCounts(sql, "c", "tp")}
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
    }[]
  >`
    SELECT a.entity_id, a.source_namespace, a.external_id, a.pack_version_id::text AS pv, a.detached_at IS NOT NULL AS detached
    FROM entity_aliases a JOIN entities e ON e.id = a.entity_id
    WHERE e.town_id = ${job.townId} AND e.kind = ${job.entityKind} AND a.source_namespace = ${job.namespace}
    ORDER BY a.id`;
  const aliases: Alias[] = aliasRows.map((a) => ({
    source_namespace: a.source_namespace,
    external_id: a.external_id,
    entity_id: a.entity_id,
    pack_version: a.pv ?? undefined,
    detached: a.detached,
  }));
  const lineage = await sql<{ from: string; to: string; kind: Lineage["kind"] }[]>`
    SELECT l.from_entity_id AS "from", l.to_entity_id AS "to", l.kind
    FROM entity_lineage l JOIN entities e ON e.id = l.from_entity_id
    WHERE e.town_id = ${job.townId} AND e.kind = ${job.entityKind}
    ORDER BY l.from_entity_id, l.to_entity_id, l.kind`;
  const [topRow] = await sql<{ top: string }[]>`
    SELECT COALESCE(max(born_seq), 0)::text AS top FROM entities WHERE town_id = ${job.townId}`;

  const result = conflate(incoming, existing, aliases, lineage, { born_seq_floor: Number(topRow?.top ?? 0) });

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
        daterange(${m.valid_from}::date, ${m.valid_from}::date, '[]'))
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
  for (const l of result.lineage)
    await sql`INSERT INTO entity_lineage (from_entity_id, to_entity_id, kind)
      VALUES (${id(l.from)}::uuid, ${id(l.to)}::uuid, ${l.kind}) ON CONFLICT DO NOTHING`;

  const entity = new Map<string, string>();
  const keepGeometry = new Set<string>();
  const minted = new Set(result.minted.map((m) => m.entity_id));
  const note = (ns: string, ext: string, eid: string) => {
    if (ns !== job.namespace) return;
    const k = kOf(ext);
    entity.set(k, id(eid));
    // A match to another source's entity adds attributes; only its own outline is ever rewritten.
    if (minted.has(eid) || byId.get(eid)?.origin?.source_namespace === job.namespace) keepGeometry.add(k);
  };
  for (const m of result.minted) note(m.source_namespace, m.external_id, m.entity_id);
  for (const m of result.matches) note(m.source_namespace, m.external_id, m.entity_id);

  const dropClaims = new Set(
    result.field_drops.map((d) => `${kOf(d.external_id)}\u0000${d.key}`).sort(cmpStr),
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
    },
  };
}
