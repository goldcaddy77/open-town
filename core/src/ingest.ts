// Ingest: a pack version's sources become entities, geometry claims and attribute claims for one
// town, clipped to the town's boundary. Append-only, by interval: a fact a new pack version repeats
// (same value, same canonical outline) writes nothing, a new or changed one opens a row at this
// ingest's world event, and one the version no longer carries gets a retraction row at the same seq.
// Resolve decides which open rows count.
import {
  type Condition,
  type FieldMapping,
  type LayerDate,
  type LayerSpec,
  type LengthUnit,
  layerDateOf,
  type PackManifest,
  type Source,
  toMetres,
  type Where,
} from "@opentown/contracts";
import type { MarkedItem } from "./conflation/review";
import { clearStaleOverlaps, conflateStaged, markOverlaps, type StagedRecord } from "./conflation/store";
import { connectors, type FetchResult, type SourceRecord } from "./connectors";
import type { Sql } from "./db";
import {
  canonicalGeomHash,
  claimCounts,
  claimOpen,
  createWorldEvent,
  geometryCounts,
  geometryOpen,
  linkOpen,
  type Seq,
} from "./db/intervals";
import { type Drift, driftBreaches, readDrift } from "./drift";
import {
  checkLayerFile,
  checkRenumbered,
  fullest,
  HISTORY_LOADS,
  losesTooMuch,
  RENUMBER_MOVE_M,
  RefusedFile,
  TRUE_WORDS,
} from "./ingest-checks";
import { sourceFieldsOf } from "./packs";
import { ADDRESS_KEY } from "./privacy/normalize";
import { loadRedactor, type Redactor } from "./privacy/redactions";
import { lastThingClaims } from "./publish/corrections";
import { GONE_NOTE } from "./resolve/gone";
import { readTrueDate, storedTrueDate } from "./true-date";

export interface IngestContext {
  sql: Sql;
  townId: string;
  versionId: string;
  manifest: PackManifest;
  packDir: string;
  log?: (msg: string) => void;
  /** Names of the lists a person has looked at: a load held for a look goes in when its list is one of these. */
  reviewed?: ReadonlySet<string>;
  /**
   * Set by `check-pack`, which runs the whole load inside a transaction it rolls back: it is told, per layer, how
   * the source differs from standing facts, and a source past its limit is reported there instead of held.
   */
  onDrift?: (layer: string, drift: Drift[], breaches: string[]) => void;
}

export function matches(value: unknown, cond: Condition): boolean {
  if (cond !== null && typeof cond === "object") {
    if ("in" in cond) return cond.in.some((c) => c === value || String(c) === String(value));
    if ("between" in cond) {
      const n = Number(value);
      return Number.isFinite(n) && n >= cond.between[0] && n <= cond.between[1];
    }
  }
  return value === cond || String(value) === String(cond);
}

export const matchesWhere = (props: Record<string, unknown>, where: Where | null | undefined) =>
  !where || Object.entries(where).every(([k, c]) => matches(props[k], c));

/** One source value to one typed claim value, or undefined when it means "no data". */
export function convertValue(raw: unknown, f: FieldMapping, type: string): unknown {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === "string" && raw.trim() === "") return undefined;
  if (f.null_values?.some((n) => n === raw || String(n) === String(raw).trim())) return undefined;
  // Postgres text cannot hold NUL; a stray one in a source would fail the whole ingest.
  let v: unknown = typeof raw === "string" ? raw.replaceAll("\u0000", "").trim() : raw;
  if (f.pattern) {
    const m = new RegExp(f.pattern, "i").exec(String(v));
    if (!m?.[1]) return undefined;
    v = m[1];
  }
  if (f.leading_number) {
    const m = /^\s*(\d+)/.exec(String(v));
    if (!m) return undefined;
    v = Number(m[1]);
  }
  if (f.map) {
    // A town's words vary in case ("Gray", "GRAY"): an exact key wins, else the same word in any case.
    const key = String(v);
    const hit = Object.hasOwn(f.map, key)
      ? key
      : Object.keys(f.map).find((k) => k.toLowerCase() === key.toLowerCase());
    if (hit === undefined) return undefined;
    v = f.map[hit];
  }
  const t = f.type ?? type;
  switch (t) {
    case "number":
    case "integer": {
      let n = Number(v);
      if (!Number.isFinite(n)) return undefined;
      if (f.unit) n = toMetres(n, f.unit as LengthUnit);
      return t === "integer" ? Math.round(n) : Math.round(n * 1000) / 1000;
    }
    case "string":
      return String(v);
    case "boolean":
      return v === true || v === 1 || TRUE_WORDS.test(String(v).trim());
    case "date": {
      const d = typeof v === "number" ? new Date(v) : new Date(String(v));
      return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
    }
    default:
      return v;
  }
}

const roleOf = (l: LayerSpec) =>
  l.role ?? (l.geometry === "polygon" ? "footprint" : l.geometry === "line" ? "centerline" : "point");

async function townBbox(sql: Sql, townId: string): Promise<[number, number, number, number] | undefined> {
  const [b] = await sql`SELECT ST_XMin(e) AS w, ST_YMin(e) AS s, ST_XMax(e) AS e, ST_YMax(e) AS n
    FROM (SELECT ST_Envelope(boundary) AS e FROM towns WHERE id = ${townId} AND boundary IS NOT NULL) t`;
  return b ? [b.w, b.s, b.e, b.n] : undefined;
}

/**
 * One (town, pack version) ingests in one transaction, under a lock: a failure part way leaves
 * nothing behind to duplicate on retry (claims cannot be deleted), and two syncs at once cannot both
 * ingest it.
 */
export async function ingestPackForTown(ctx: IngestContext): Promise<Record<string, number>> {
  return ctx.sql.begin((tx) => ingestInTransaction({ ...ctx, sql: tx as unknown as Sql })) as Promise<
    Record<string, number>
  >;
}

export async function ingestInTransaction(ctx: IngestContext): Promise<Record<string, number>> {
  const { sql, townId, versionId, manifest } = ctx;
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`ingest:${townId}:${versionId}`}))`;
  const [done] =
    await sql`SELECT finished_at FROM ingest_runs WHERE town_id = ${townId} AND pack_version_id = ${versionId}`;
  if (done?.finished_at) return {};
  // An erased value never comes back: a town with redactions needs the key to check against them.
  const redactor = await loadRedactor(sql, townId);
  await sql`INSERT INTO ingest_runs (town_id, pack_version_id) VALUES (${townId}, ${versionId}) ON CONFLICT DO NOTHING`;
  const [pv] = await sql<{ pack_id: string }[]>`SELECT pack_id FROM pack_versions WHERE id = ${versionId}`;
  const packId = pv!.pack_id;
  const seq = await createWorldEvent(sql, {
    townId,
    kind: manifest.kind === "corrections" ? "correction" : "pack_ingest",
    title: `${manifest.name} ${manifest.version}`,
    packVersionId: versionId,
  });
  const fetched = new Map<string, FetchResult>();
  const missing: Record<string, number> = {};
  const sourceIds = new Map(
    (
      await sql<
        { key: string; id: string }[]
      >`SELECT key, id FROM sources WHERE pack_version_id = ${versionId}`
    ).map((r) => [r.key, r.id] as const),
  );
  const fetchSource = async (s: Source) => {
    let r = fetched.get(s.key);
    if (!r) {
      const fields = sourceFieldsOf(manifest, s.key);
      ctx.log?.(`fetch ${s.key} (${fields.length} fields)`);
      r = await connectors[s.connector].fetch(s, {
        fields,
        packDir: ctx.packDir,
        bbox: await townBbox(sql, townId),
      });
      fetched.set(s.key, r);
      // Fields a source did not give are listed, never guessed (account numbers only).
      for (const [field, accounts] of Object.entries(r.missing ?? {})) {
        missing[`missing_${field}`] = (missing[`missing_${field}`] ?? 0) + accounts.length;
        ctx.log?.(`${s.key}: no ${field} for ${accounts.length}: ${accounts.join(", ")}`);
      }
      await sql`UPDATE sources SET retrieved_at = ${r.retrievedAt}, source_updated_at = COALESCE(${r.editedAt}, source_updated_at),
        raw_sha256 = COALESCE(${r.rawSha256}, raw_sha256), raw_uri = ${s.url ?? s.path ?? null} WHERE id = ${sourceIds.get(s.key)!}`;
    }
    return r;
  };
  const source = (key: string) => manifest.sources.find((s) => s.key === key)!;

  if (manifest.town && manifest.town.id === townId) {
    const b = manifest.town.boundary;
    const r = await fetchSource(source(b.from));
    const geoms = r.records
      .filter((rec) => rec.geometry && matchesWhere(rec.props, b.where))
      .map((rec) => JSON.stringify(rec.geometry));
    if (!geoms.length) throw new Error(`town ${townId}: boundary source returned no features`);
    await sql`UPDATE towns SET boundary = (SELECT ST_Multi(ST_Union(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(g), 4326))))
        FROM unnest(${geoms}::text[]) AS g)
      WHERE id = ${townId}`;
    await sql`UPDATE towns SET origin_lon = ST_X(ST_Centroid(boundary)), origin_lat = ST_Y(ST_Centroid(boundary)),
      origin_h_m = 0 WHERE id = ${townId}`;
  }

  const attrTypes = new Map(
    (await sql<{ key: string; value_type: string }[]>`SELECT key, value_type FROM attribute_defs`).map(
      (r) => [r.key, r.value_type] as const,
    ),
  );
  const attrUnits = new Map(
    (
      await sql<{ key: string; unit: string }[]>`SELECT key, unit FROM attribute_defs WHERE unit IS NOT NULL`
    ).map((r) => [r.key, r.unit] as const),
  );
  const counts: Record<string, number> = missing;
  // Rows the layers wrote or closed: a re-version that changes none (a pack that only says its dates are unknown) is no beat of the town's story.
  const changes = { n: 0 };
  // The last finished loads of this pack here: what a new version is judged against.
  const history = (
    await sql<{ counts: Record<string, number> | null }[]>`SELECT ir.counts FROM ingest_runs ir
      JOIN pack_versions pv ON pv.id = ir.pack_version_id
      WHERE ir.town_id = ${townId} AND pv.pack_id = ${packId} AND pv.status <> 'revoked' AND ir.finished_at IS NOT NULL
        AND ir.pack_version_id <> ${versionId}
      ORDER BY ir.finished_at DESC LIMIT ${HISTORY_LOADS}`
  ).flatMap((r) => (r.counts ? [r.counts] : []));
  const bbox = await townBbox(sql, townId);
  const record: LayerJob["record"] = [];
  // Close removed layers first, so a fact moved to a new layer opens a fresh row under its own id.
  changes.n += await retractRemovedLayers(sql, { townId, versionId, packId, seq, manifest });
  for (const layer of manifest.layers) {
    const s = source(layer.from);
    const r = await fetchSource(s);
    // A damaged or short file is refused here, before the layer writes or retracts anything.
    const check = checkLayerFile({
      layer,
      records: r.records.filter((rec) => matchesWhere(rec.props, layer.where)),
      bbox,
      attrTypes,
      attrUnits,
      history,
      convert: convertValue,
    });
    if (check.reasons.length) throw new RefusedFile(layer.key, check.reasons);
    Object.assign(counts, check.counts);
    const kept = check.usable;
    // The day a fact was true comes from the layer's own date, never from the source's edit day or this load.
    const date = layerDateOf(layer);
    const left: LeftBehind | undefined = layer.existence_authority
      ? { listDate: null, things: [] }
      : undefined;
    const layerJob: LayerJob = {
      townId,
      versionId,
      packId,
      seq,
      namespace: s.key,
      sourceId: sourceIds.get(s.key)!,
      layer,
      records: kept,
      date,
      fetchDay: r.retrievedAt.toISOString().slice(0, 10),
      attrTypes,
      counts,
      redactor,
      changes,
      log: ctx.log,
      leftBehind: left,
      reviewed: ctx.reviewed,
      onDrift: ctx.onDrift,
      record,
    };
    counts[layer.key] = await ingestLayer(sql, layerJob);
    // What the town holds of this layer must not shrink past the limit either, whatever the file says
    // (a file whose places are all outside the town loses every entity at once).
    const heldBefore = fullest(history, layer.key);
    if (heldBefore !== undefined && losesTooMuch(heldBefore, counts[layer.key]!))
      throw new RefusedFile(layer.key, [
        `${counts[layer.key]} things are left in the town where it held ${heldBefore}`,
      ]);
    // Only a load that passed every check says what has gone.
    if (left) changes.n += await writeGoneFacts(sql, layerJob, left);
    ctx.log?.(`layer ${layer.key}: ${counts[layer.key]} entities in town of ${kept.length} records`);
  }
  // Entities the manifest declares (a thing with no outline, such as a house plan) exist before any claim names them.
  for (const e of manifest.entities)
    await sql`INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id)
      VALUES (${townId}, ${e.kind}, ${e.stable_key}, ${versionId})
      ON CONFLICT (town_id, kind, stable_key) DO NOTHING`;
  if (manifest.entities.length) counts.declared_entities = manifest.entities.length;
  // Corrections and contributions carry claims about entities that already exist.
  const manifestCount = await ingestManifestClaims(sql, {
    townId,
    versionId,
    packId,
    seq,
    manifest,
    sourceIds,
    redactor,
    changes,
  });
  if (manifestCount !== null) counts.claims = manifestCount;
  // What the load closed, replaced or moved is kept: removing the pack later is refused
  // when a load changed things the town already had, and the record says which load did it.
  // It sits on an event of its own that the time slider never shows, so no published file carries it.
  if (record.length) {
    const noteSeq = await createWorldEvent(sql, {
      townId,
      kind: "pack_ingest",
      title: `${manifest.name} ${manifest.version}: what the load changed`,
      packVersionId: versionId,
      visible: false,
    });
    await sql`UPDATE world_events SET era_extras = ${sql.json({ conflation: record } as never)} WHERE seq = ${noteSeq}::bigint`;
  }
  // A new version of a pack that only stops claiming a day it never knew changes no fact: it is not shown on the time slider.
  if (
    history.length &&
    !changes.n &&
    manifest.layers.length &&
    manifest.layers.every((l) => layerDateOf(l).kind === "unknown")
  )
    await sql`UPDATE world_events SET visible = false WHERE seq = ${seq}::bigint`;
  await sql`UPDATE ingest_runs SET finished_at = clock_timestamp(), counts = ${sql.json(counts)}
    WHERE town_id = ${townId} AND pack_version_id = ${versionId}`;
  return counts;
}

interface LayerJob {
  townId: string;
  versionId: string;
  packId: string;
  /** The world event of this ingest: where new rows open and dropped ones close. */
  seq: Seq;
  /** The source's key: what a row says it came from, apart from any pack version. */
  namespace: string;
  sourceId: string;
  layer: LayerSpec;
  records: SourceRecord[];
  /** What the layer says about the day its facts were true. */
  date: LayerDate;
  /** The day the file was fetched: a date after it has not happened. */
  fetchDay: string;
  attrTypes: Map<string, string>;
  /** Where a conflating layer reports its overlap numbers: the ingest run's counts. */
  counts: Record<string, number>;
  redactor: Redactor;
  changes: { n: number };
  log?: (msg: string) => void;
  /** Filled in for a layer that is the authority on whether its things exist: what it held and no longer lists. */
  leftBehind?: LeftBehind;
  reviewed?: ReadonlySet<string>;
  onDrift?: IngestContext["onDrift"];
  /** What this load did to things the town already had, to be kept with the world event. */
  record: { layer: string; changed: MarkedItem[]; ambiguous: number }[];
}

/** A thing a layer held an outline of, that none of its records points at now. */
interface LeftThing {
  entity_id: string;
  stable_key: string;
  /** The id the layer's record had. */
  external_id: string;
}

interface LeftBehind {
  /** The day the layer's list was true, or null when the layer states no true date. */
  listDate: string | null;
  things: LeftThing[];
}

/** The kinds of thing the matcher knows how to match: a second source of one of them needs a matching rule. */
const CONFLATABLE_KINDS = new Set(["building", "tree", "furniture", "linear"]);
/** How many of the records that fit two things almost equally are named in the log; all are counted. */
const AMBIGUOUS_LOGGED = 20;

/**
 * The source of a thing of this layer's kind that the town already draws and that is not this layer's own
 * source, or null. One read, stopping at the first, through the town's entities of the kind.
 */
async function secondSourceOf(sql: Sql, job: LayerJob): Promise<string | null> {
  const [r] = await sql<{ ns: string }[]>`
    SELECT x.source_namespace AS ns FROM entities e
    JOIN geometry_claims x ON x.entity_id = e.id AND x.source_namespace IS NOT NULL
    JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.status <> 'revoked'
    JOIN town_packs tp ON tp.town_id = e.town_id AND tp.pack_id = xv.pack_id AND tp.enabled
    WHERE e.town_id = ${job.townId} AND e.kind = ${job.layer.entity_kind}
      AND x.source_namespace <> ${job.namespace} AND ${geometryCounts(sql, "x", "tp")}
    LIMIT 1`;
  return r?.ns ?? null;
}

/** What a stored fact that lost begins its note with; the reason follows. */
const REJECTED_NOTE = "rejected: ";

/** The day a whole list was true: the layer's fixed day, or the newest day its own records carry. */
function listDateOf(date: LayerDate, newest: { d: string | null }[]): string | null {
  if (date.kind === "fixed") return date.date;
  if (date.kind === "column") return newest[0]?.d ?? null;
  return null;
}

/**
 * Writes a dated "gone" fact for each thing a layer, as the authority on whether its things exist, no longer
 * lists. A layer with no true date writes none: the dropped things are counted and listed instead, because
 * a "gone" with no day could not be weighed against anything seen since. Returns how many facts it wrote.
 */
async function writeGoneFacts(sql: Sql, job: LayerJob, left: LeftBehind): Promise<number> {
  const { layer } = job;
  if (!left.things.length) return 0;
  if (!left.listDate) {
    job.counts[`${layer.key}_dropped_undated`] = left.things.length;
    job.log?.(
      `layer ${layer.key}: ${left.things.length} dropped with no true date, not written as gone: ${left.things.map((t) => t.stable_key).join(", ")}`,
    );
    return 0;
  }
  // A building is hidden by its own key, so a gone building says both.
  const isBuilding = layer.conflate?.kind === "building" || layer.render?.recipe === "building";
  const keys = isBuilding ? ["thing.present", "building.standing"] : ["thing.present"];
  let written = 0;
  for (let i = 0; i < left.things.length; i += 2000) {
    const part = left.things.slice(i, i + 2000);
    // An earlier "gone" of this source on an earlier day was followed by a listing: it is closed (kept in
    // the history) so the new one can open. One already dated the same day or later stands as it is.
    await sql`INSERT INTO claim_retractions (claim_id, retracted_seq, reason, pack_version_id)
      SELECT x.id, ${job.seq}::bigint, 'dropped', ${job.versionId}::uuid
      FROM unnest(${part.map((t) => t.entity_id)}::uuid[]) AS t(id)
      JOIN claims x ON x.entity_id = t.id AND x.key = ANY(${keys}::text[]) AND x.note = ${GONE_NOTE}
        AND x.source_namespace = ${job.namespace} AND x.as_of < ${left.listDate}::date AND ${claimOpen(sql, "x")}
      JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${job.packId}::uuid AND xv.status <> 'revoked'
      ON CONFLICT (claim_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
        pack_version_id = EXCLUDED.pack_version_id`;
    const r =
      await sql`INSERT INTO claims (entity_id, key, value, pack_version_id, source_id, method, confidence, as_of, note,
        source_namespace, external_id, value_hash, asserted_seq)
      SELECT t.id, k.key, 'false'::jsonb, ${job.versionId}::uuid, ${job.sourceId}::uuid, ${layer.method}, ${layer.confidence},
        ${left.listDate}::date, ${GONE_NOTE}, ${job.namespace}, t.ext, opentown_value_hash('false'::jsonb), ${job.seq}::bigint
      FROM unnest(${part.map((t) => t.entity_id)}::uuid[], ${part.map((t) => t.external_id)}::text[]) AS t(id, ext)
      CROSS JOIN unnest(${keys}::text[]) AS k(key)
      WHERE NOT EXISTS (
        SELECT 1 FROM claims x
        JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${job.packId}::uuid AND xv.status <> 'revoked'
        WHERE x.entity_id = t.id AND x.key = k.key AND x.note = ${GONE_NOTE}
          AND x.source_namespace = ${job.namespace} AND x.as_of >= ${left.listDate}::date AND ${claimOpen(sql, "x")})`;
    written += r.count;
  }
  job.counts[`${layer.key}_gone`] = Math.round(written / keys.length);
  if (written)
    job.log?.(
      `layer ${layer.key}: ${left.things.length} no longer listed, written as gone on ${left.listDate}`,
    );
  return written;
}

/**
 * A staged row (`s`, with its own date `d`) repeats a row the town holds (`x`, of version `xv`) but is dated
 * later than what that row is read to say: the old fact is closed and opened again with the new date.
 * Only a layer that dates each record can do it: a date set for the whole layer is the same for every load.
 */
const newer = (sql: Sql, perRecord: boolean, s: string, x: string, xv: string) =>
  perRecord
    ? sql`(${sql(s)}.d IS NOT NULL AND (${storedTrueDate(sql, x, xv)} IS NULL OR ${sql(s)}.d > ${storedTrueDate(sql, x, xv)}))`
    : sql`false`;

async function ingestLayer(sql: Sql, job: LayerJob): Promise<number> {
  const { layer } = job;
  const role = roleOf(layer);
  const prefix = `${layer.key}/`;
  const rows: { k: string; g: string; h: string; d: string | null }[] = [];
  const records: StagedRecord[] = [];
  const claimRows: { k: string; key: string; v: string; m: string; d: string | null }[] = [];
  // Each record's own date makes a repeated value a newer fact; a date set for the whole layer never does.
  const perRecord = job.date.kind === "column";
  let unreadableDates = 0;
  for (const rec of job.records) {
    const id = rec.props[layer.id];
    if (id === null || id === undefined || String(id).trim() === "") continue;
    const k = String(id).replaceAll("\u0000", "").trim();
    // A record erased by the id its source gave it is left out whole; an erased value alone is left out of it.
    if (
      job.redactor.aliasBlocked(job.namespace, k) ||
      job.redactor.aliasBlocked(job.namespace, `${prefix}${k}`)
    )
      continue;
    const h = canonicalGeomHash(rec.geometry as never);
    let d: string | null = job.date.kind === "fixed" ? job.date.date : null;
    if (job.date.kind === "column") {
      const read = readTrueDate(rec.props[job.date.column], job.date, job.fetchDay);
      if ("date" in read) d = read.date;
      else if ("unreadable" in read) unreadableDates++;
    }
    rows.push({ k, g: JSON.stringify(rec.geometry), h, d });
    if (layer.conflate) records.push({ k, h, props: rec.props, d });
    const converted = Object.entries(layer.fields).flatMap(([key, f]) => {
      const v = convertValue(rec.props[f.from], f, job.attrTypes.get(key) ?? "string");
      return v === undefined ? [] : [{ key, f, v }];
    });
    // An address point erased by any one of its forms (label, or a home number of its range with the street)
    // brings none of its address claims back, however the others are written.
    const text = (k: string) => {
      const v = converted.find((c) => c.key === k && typeof c.v === "string")?.v;
      return typeof v === "string" ? v : null;
    };
    const num = converted.find((c) => c.key === "address.number" && typeof c.v === "number")?.v;
    const pointErased = job.redactor.addressPointBlocked(
      text("address.label"),
      text("address.number_label") ?? (num === undefined ? null : String(num)),
      text("address.street"),
    );
    for (const { key, f, v } of converted)
      if (!(pointErased && ADDRESS_KEY.test(key)) && !job.redactor.claimBlocked(key, v))
        claimRows.push({ k, key, v: JSON.stringify(v), m: f.method ?? layer.method, d });
  }
  if (job.date.kind === "column") job.counts[`${layer.key}_dates_unreadable`] = unreadableDates;
  const tx = sql;
  await tx`DROP TABLE IF EXISTS pg_temp.stage`;
  await tx`DROP TABLE IF EXISTS pg_temp.stage_claims`;
  // `eid` is the entity a row belongs to (set below); `keep_geom` says whether its outline is written.
  await tx`CREATE TEMP TABLE stage (k text, g geometry, h text, d date, eid uuid, keep_geom boolean NOT NULL DEFAULT true) ON COMMIT DROP`;
  await tx`CREATE TEMP TABLE stage_claims (k text, key text, v jsonb, vh text, m text, d date, eid uuid, rejected text) ON COMMIT DROP`;
  for (let i = 0; i < rows.length; i += 2000) {
    const batch = rows.slice(i, i + 2000);
    await tx`INSERT INTO stage (k, g, h, d)
      SELECT k, CASE WHEN g::jsonb ->> 'type' IN ('Polygon', 'MultiPolygon')
        -- An outline that crosses itself is repaired into surfaces, lines and points: only the surfaces are the outline.
        THEN ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(g), 4326)), 3)
        ELSE ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(g), 4326)) END, h, d
      FROM unnest(${batch.map((r) => r.k)}::text[], ${batch.map((r) => r.g)}::text[], ${batch.map((r) => r.h)}::text[],
        ${batch.map((r) => r.d)}::date[]) AS t(k, g, h, d)`;
  }
  for (let i = 0; i < claimRows.length; i += 5000) {
    const batch = claimRows.slice(i, i + 5000);
    await tx`INSERT INTO stage_claims (k, key, v, vh, m, d)
      SELECT k, key, v::jsonb, opentown_value_hash(v::jsonb), m, d FROM unnest(${batch.map((r) => r.k)}::text[], ${batch.map((r) => r.key)}::text[],
        ${batch.map((r) => r.v)}::text[], ${batch.map((r) => r.m)}::text[], ${batch.map((r) => r.d)}::date[]) AS t(k, key, v, m, d)`;
  }
  // An outline with no surface left after the repair draws nothing: it is left out, and counted.
  const noSurface =
    await tx`DELETE FROM stage WHERE ST_IsEmpty(g) AND GeometryType(g) IN ('POLYGON', 'MULTIPOLYGON')`;
  if (noSurface.count) {
    job.counts[`${layer.key}_no_surface`] = noSurface.count;
    job.log?.(
      `layer ${layer.key}: ${noSurface.count} outlines have no surface after the repair and are left out`,
    );
  }
  // Without these, the claim insert below compares every claim with every staged row
  // (minutes for a whole town); with them it is a few seconds.
  await tx`CREATE INDEX ON stage (k)`;
  await tx`CREATE INDEX ON stage_claims (k)`;
  await tx`ANALYZE stage`;
  await tx`ANALYZE stage_claims`;
  if (layer.clip_to_town)
    await tx`DELETE FROM stage s USING towns t WHERE t.id = ${job.townId}
      AND (t.boundary IS NULL OR NOT ST_Intersects(s.g, t.boundary))`;
  // A clipped entity states nothing here: its claims are dropped with its outline.
  await tx`DELETE FROM stage_claims c WHERE NOT EXISTS (SELECT 1 FROM stage s WHERE s.k = c.k)`;
  // A conflating layer is matched to what the town already holds first: its records point at existing
  // entities, new incarnations or nothing at all, and what adds nothing is left out of the rows below.
  if (layer.conflate) {
    const plan = await conflateStaged(tx, {
      townId: job.townId,
      versionId: job.versionId,
      packId: job.packId,
      namespace: job.namespace,
      prefix,
      spec: layer.conflate,
      entityKind: layer.entity_kind,
      method: layer.method,
      records,
      claims: claimRows,
      reviewed: job.reviewed,
    });
    // The same record twice in one file: the canonical survivor has the lowest outline hash.
    await tx`DELETE FROM stage a USING stage b WHERE a.k = b.k AND a.h > b.h`;
    const ks = [...plan.entity.keys()].sort();
    await tx`UPDATE stage s SET eid = d.eid, keep_geom = d.keep
      FROM unnest(${ks}::text[], ${ks.map((k) => plan.entity.get(k)!)}::uuid[], ${ks.map((k) => plan.keepGeometry.has(k))}::boolean[])
        AS d(k, eid, keep)
      WHERE s.k = d.k`;
    // Records the matcher dropped (a refiner inside the right-of-way, a non-authoritative line) write nothing.
    await tx`DELETE FROM stage WHERE eid IS NULL`;
    await tx`DELETE FROM stage_claims c WHERE NOT EXISTS (SELECT 1 FROM stage s WHERE s.k = c.k)`;
    // A value the town already says, or says more strongly, is not current. It is kept all the same, with its
    // date and source, as a fact that lost: written below and closed in the same event.
    const drops = [...plan.dropClaims].map((d) => d.split("\u0000") as [string, string, string]);
    if (drops.length)
      await tx`UPDATE stage_claims c SET rejected = d.why
        FROM unnest(${drops.map((d) => d[0])}::text[], ${drops.map((d) => d[1])}::text[], ${drops.map((d) => d[2])}::text[]) AS d(k, key, why)
        WHERE c.k = d.k AND c.key = d.key`;
    Object.assign(job.counts, plan.counts);
    if (plan.review.length || plan.ambiguous.length)
      job.record.push({ layer: layer.key, changed: plan.review, ambiguous: plan.ambiguous.length });
    for (const a of plan.ambiguous.slice(0, AMBIGUOUS_LOGGED))
      job.log?.(
        `layer ${layer.key}: ${a.external_id} fits ${a.candidates.length} things almost equally well, listed and not matched`,
      );
    if (plan.counts[`${layer.key}_quarantined`])
      job.log?.(
        `layer ${layer.key}: quarantined, ${plan.counts[`${layer.key}_trample_attempts`]} records tried to overwrite stronger claims and were dropped`,
      );
  } else {
    // A second source for a kind of thing the town already draws would draw each one twice: it must say how its
    // records match the first one's.
    // A backdrop layer (not clipped to the town) is the town's surroundings, never what the town draws itself.
    if (CONFLATABLE_KINDS.has(layer.entity_kind) && layer.clip_to_town) {
      const other = await secondSourceOf(tx, job);
      if (other)
        throw new RefusedFile(layer.key, [
          `the town already has ${layer.entity_kind} things from ${other}; a second source needs a \`conflate\` entry on this layer that says how its records match`,
        ]);
    }
    await tx`INSERT INTO entities (town_id, kind, stable_key, created_by_pack_version_id)
      SELECT DISTINCT ${job.townId}, ${layer.entity_kind}, k, ${job.versionId}::uuid FROM stage
      ON CONFLICT (town_id, kind, stable_key) DO NOTHING`;
    await tx`UPDATE stage s SET eid = e.id FROM entities e
      WHERE e.town_id = ${job.townId} AND e.kind = ${layer.entity_kind} AND e.stable_key = s.k`;
  }
  await tx`UPDATE stage_claims c SET eid = s.eid FROM stage s WHERE s.k = c.k`;
  // How the source stands against what the town holds that is as strong or stronger: shown by check-pack,
  // and a layer past the limit it declares is held before anything is written.
  if (layer.drift_limit || job.onDrift) {
    const drift = await readDrift(tx, job.townId, job.packId);
    const breaches = driftBreaches(drift, layer.drift_limit);
    job.onDrift?.(layer.key, drift, breaches);
    if (breaches.length && !job.onDrift) throw new RefusedFile(layer.key, breaches);
  }
  // Two records of one thing that say the same value say it as of the newest of their dates.
  if (perRecord) {
    await tx`UPDATE stage s SET d = top.d FROM (SELECT eid, h, max(d) AS d FROM stage GROUP BY eid, h) top
      WHERE s.eid = top.eid AND s.h = top.h AND s.d IS DISTINCT FROM top.d`;
    await tx`UPDATE stage_claims c SET d = top.d FROM (SELECT eid, key, vh, m, max(d) AS d FROM stage_claims GROUP BY eid, key, vh, m) top
      WHERE c.eid = top.eid AND c.key = top.key AND c.vh = top.vh AND c.m = top.m AND c.d IS DISTINCT FROM top.d`;
  }
  // Ids already in the town that moved far or changed most of their values are a renumbered file.
  // (A conflating layer matches by place, not by id, so it has no ids to compare.)
  if (!layer.conflate) {
    const [moved] = await tx<{ matched: number; moved: number }[]>`SELECT count(*)::int AS matched,
        count(*) FILTER (WHERE ST_Distance(ST_Centroid(s.g)::geography, ST_Centroid(x.geom)::geography) > ${RENUMBER_MOVE_M})::int AS moved
      FROM stage s JOIN LATERAL (
        SELECT g.geom FROM geometry_claims g
        JOIN pack_versions gv ON gv.id = g.pack_version_id AND gv.pack_id = ${job.packId}::uuid AND gv.status <> 'revoked'
        WHERE g.entity_id = s.eid AND g.role = ${role} AND g.source_namespace = ${job.namespace}
          AND g.asserted_seq IS NOT NULL AND starts_with(g.external_id, ${prefix}) AND ${geometryOpen(sql, "g")}
        LIMIT 1) x ON true
      WHERE s.keep_geom`;
    const [vals] = await tx<{ claims: number; changed: number }[]>`SELECT count(*)::int AS claims,
        count(*) FILTER (WHERE NOT EXISTS (
          SELECT 1 FROM claims x JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${job.packId}::uuid AND xv.status <> 'revoked'
          WHERE x.entity_id = c.eid AND x.key = c.key AND x.value_hash = c.vh AND x.asserted_seq IS NOT NULL
            AND x.source_namespace = ${job.namespace} AND starts_with(x.external_id, ${prefix}) AND NOT x.asserted_absent AND ${claimOpen(sql, "x")}))::int AS changed
      FROM stage_claims c
      WHERE EXISTS (SELECT 1 FROM claims y JOIN pack_versions yv ON yv.id = y.pack_version_id AND yv.pack_id = ${job.packId}::uuid AND yv.status <> 'revoked'
        WHERE y.entity_id = c.eid AND y.key = c.key AND y.asserted_seq IS NOT NULL AND y.source_namespace = ${job.namespace}
          AND starts_with(y.external_id, ${prefix}) AND ${claimOpen(sql, "y")})`;
    const r = checkRenumbered(layer.key, {
      matched: moved?.matched ?? 0,
      moved: moved?.moved ?? 0,
      claims: vals?.claims ?? 0,
      changed: vals?.changed ?? 0,
    });
    Object.assign(job.counts, r.counts);
    if (r.reasons.length) throw new RefusedFile(layer.key, r.reasons);
  }
  // A value erased on one entity only is known by the entity now, so it is left out here.
  if (job.redactor.size) {
    const staged = await tx<{ eid: string; key: string; v: unknown }[]>`SELECT eid, key, v FROM stage_claims`;
    const barred = staged.filter((c) => job.redactor.claimBlockedAt(c.eid, c.key, c.v));
    if (barred.length)
      await tx`DELETE FROM stage_claims c USING unnest(${barred.map((c) => c.eid)}::uuid[], ${barred.map((c) => c.key)}::text[],
          ${barred.map((c) => JSON.stringify(c.v))}::text[]) AS d(eid, key, v)
        WHERE c.eid = d.eid AND c.key = d.key AND c.v = d.v::jsonb`;
  }
  await tx`CREATE INDEX ON stage (eid)`;
  await tx`CREATE INDEX ON stage_claims (eid)`;
  await tx`ANALYZE stage`;
  await tx`ANALYZE stage_claims`;

  // The things this layer held that no staged record points at now: found before their outlines are closed.
  if (job.leftBehind) {
    job.leftBehind.listDate = listDateOf(
      job.date,
      await tx<{ d: string | null }[]>`
      SELECT to_char(max(d), 'YYYY-MM-DD') AS d FROM stage`,
    );
    // What the layer held: an open outline, or (when its outline was kept as a fact that lost, because the
    // thing is drawn from another source) the record's link to the thing.
    job.leftBehind.things = await tx<LeftThing[]>`
      SELECT DISTINCT ON (e.id) e.id::text AS entity_id, e.stable_key, h.external_id
      FROM (
        SELECT x.entity_id, x.external_id, x.id::text AS ord
        FROM geometry_claims x
        JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${job.packId}::uuid AND xv.status <> 'revoked'
        WHERE x.asserted_seq IS NOT NULL AND starts_with(x.external_id, ${prefix}) AND x.source_namespace = ${job.namespace}
          AND ${geometryOpen(sql, "x")}
        UNION ALL
        SELECT a.entity_id, a.external_id, 'z' || a.id::text AS ord
        FROM entity_aliases a
        JOIN pack_versions av ON av.id = a.pack_version_id AND av.pack_id = ${job.packId}::uuid AND av.status <> 'revoked'
        WHERE a.source_namespace = ${job.namespace} AND starts_with(a.external_id, ${prefix}) AND a.detached_at IS NULL
      ) h
      JOIN entities e ON e.id = h.entity_id AND e.town_id = ${job.townId} AND e.valid_to_window IS NULL
      WHERE NOT EXISTS (SELECT 1 FROM stage s WHERE s.eid = e.id)
        -- Already stored as gone by this layer: a later load that drops nothing new writes nothing new.
        AND NOT EXISTS (SELECT 1 FROM claims gx
          JOIN pack_versions gxv ON gxv.id = gx.pack_version_id AND gxv.pack_id = ${job.packId}::uuid AND gxv.status <> 'revoked'
          WHERE gx.entity_id = e.id AND gx.key = 'thing.present' AND gx.note = ${GONE_NOTE}
            AND gx.source_namespace = ${job.namespace} AND ${claimOpen(sql, "gx")})
      ORDER BY e.id, h.ord`;
  }
  // Close what this layer no longer says: an open row of this pack and source, in this layer, that
  // the staged records do not repeat.
  const gone =
    await tx`INSERT INTO geometry_claim_retractions (geometry_claim_id, retracted_seq, reason, pack_version_id)
    SELECT x.id, ${job.seq}::bigint, 'dropped', ${job.versionId}::uuid
    FROM geometry_claims x
    JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${job.packId}::uuid AND xv.status <> 'revoked'
    JOIN entities e ON e.id = x.entity_id AND e.town_id = ${job.townId}
    WHERE x.asserted_seq IS NOT NULL AND starts_with(x.external_id, ${prefix})
      AND ${geometryOpen(sql, "x")}
      AND NOT (x.source_namespace = ${job.namespace} AND x.role = ${role} AND x.method = ${layer.method} AND x.confidence = ${layer.confidence}
        AND EXISTS (SELECT 1 FROM stage s WHERE s.eid = e.id AND s.keep_geom AND s.h = x.canonical_geom_hash
          AND NOT (${newer(sql, perRecord, "s", "x", "xv")})))
    ON CONFLICT (geometry_claim_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
      pack_version_id = EXCLUDED.pack_version_id`;
  const goneClaims = await tx`INSERT INTO claim_retractions (claim_id, retracted_seq, reason, pack_version_id)
    SELECT x.id, ${job.seq}::bigint, 'dropped', ${job.versionId}::uuid
    FROM claims x
    JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${job.packId}::uuid AND xv.status <> 'revoked'
    JOIN entities e ON e.id = x.entity_id AND e.town_id = ${job.townId}
    WHERE x.asserted_seq IS NOT NULL AND starts_with(x.external_id, ${prefix})
      AND ${claimOpen(sql, "x")}
      AND (x.note IS DISTINCT FROM ${GONE_NOTE}
        OR (x.source_namespace = ${job.namespace} AND EXISTS (SELECT 1 FROM stage s WHERE s.eid = e.id)))
      AND NOT (x.source_namespace = ${job.namespace} AND x.confidence = ${layer.confidence} AND NOT x.asserted_absent AND EXISTS (
        SELECT 1 FROM stage_claims c WHERE c.eid = e.id AND c.key = x.key AND c.rejected IS NULL
          AND c.vh = x.value_hash AND c.m = x.method AND NOT (${newer(sql, perRecord, "c", "x", "xv")})))
    ON CONFLICT (claim_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
      pack_version_id = EXCLUDED.pack_version_id`;
  job.changes.n += gone.count + goneClaims.count;
  if (gone.count || goneClaims.count)
    job.log?.(`layer ${layer.key}: ${goneClaims.count} claims and ${gone.count} outlines retracted`);

  // Open what is new: the same outline or value from the same source, still open, is not written again.
  const openedGeometry =
    await tx`INSERT INTO geometry_claims (entity_id, role, geom, pack_version_id, source_id, method, confidence, as_of,
      source_namespace, external_id, canonical_geom_hash, asserted_seq)
    SELECT DISTINCT ON (e.id, s.h) e.id, ${role}, s.g, ${job.versionId}::uuid, ${job.sourceId}::uuid, ${layer.method}, ${layer.confidence},
      s.d, ${job.namespace}, ${prefix} || s.k, s.h, ${job.seq}::bigint
    FROM stage s JOIN entities e ON e.id = s.eid
    WHERE s.keep_geom AND NOT EXISTS (
      SELECT 1 FROM geometry_claims x JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${job.packId}::uuid AND xv.status <> 'revoked'
      WHERE x.entity_id = e.id AND x.role = ${role} AND x.canonical_geom_hash = s.h AND x.asserted_seq IS NOT NULL
        AND x.source_namespace = ${job.namespace} AND x.method = ${layer.method} AND x.confidence = ${layer.confidence}
        AND ${geometryOpen(sql, "x")} AND NOT (${newer(sql, perRecord, "s", "x", "xv")}))
    ORDER BY e.id, s.h, s.k`;
  const openedClaims =
    await tx`INSERT INTO claims (entity_id, key, value, pack_version_id, source_id, method, confidence, as_of,
      source_namespace, external_id, value_hash, asserted_seq)
    SELECT DISTINCT ON (e.id, c.key, c.vh, c.m) e.id, c.key, c.v, ${job.versionId}::uuid, ${job.sourceId}::uuid, c.m, ${layer.confidence},
      c.d, ${job.namespace}, ${prefix} || c.k, c.vh, ${job.seq}::bigint
    FROM stage_claims c JOIN entities e ON e.id = c.eid
    WHERE c.rejected IS NULL AND NOT EXISTS (
        SELECT 1 FROM claims x JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${job.packId}::uuid AND xv.status <> 'revoked'
        WHERE x.entity_id = e.id AND x.key = c.key AND x.value_hash = c.vh AND x.asserted_seq IS NOT NULL
          AND x.source_namespace = ${job.namespace} AND x.method = c.m AND x.confidence = ${layer.confidence}
          AND NOT x.asserted_absent AND ${claimOpen(sql, "x")} AND NOT (${newer(sql, perRecord, "c", "x", "xv")}))
    ORDER BY e.id, c.key, c.vh, c.m, c.k`;
  // What lost to the town's standing facts is kept, closed in the event that wrote it, so no reader counts it.
  // A fact already kept with the same date is not written again.
  await tx`WITH kept AS (
      INSERT INTO claims (entity_id, key, value, pack_version_id, source_id, method, confidence, as_of, note,
        source_namespace, external_id, value_hash, asserted_seq)
      SELECT DISTINCT ON (e.id, c.key, c.vh, c.m) e.id, c.key, c.v, ${job.versionId}::uuid, ${job.sourceId}::uuid, c.m, ${layer.confidence},
        c.d, ${REJECTED_NOTE} || c.rejected, ${job.namespace}, ${prefix} || c.k, c.vh, ${job.seq}::bigint
      FROM stage_claims c JOIN entities e ON e.id = c.eid
      WHERE c.rejected IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM claims x JOIN claim_retractions rr ON rr.claim_id = x.id
        JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.status <> 'revoked'
        WHERE x.entity_id = e.id AND x.key = c.key AND x.value_hash = c.vh AND x.method = c.m AND x.confidence = ${layer.confidence}
          AND x.source_namespace = ${job.namespace} AND x.external_id = ${prefix} || c.k AND x.as_of IS NOT DISTINCT FROM c.d
          AND starts_with(x.note, ${REJECTED_NOTE}))
      ORDER BY e.id, c.key, c.vh, c.m, c.k
      RETURNING id, note)
    INSERT INTO claim_retractions (claim_id, retracted_seq, reason, pack_version_id)
    SELECT id, ${job.seq}::bigint, note, ${job.versionId}::uuid FROM kept`;
  // Likewise the outline of a record that matched a thing another source draws: kept, never drawn.
  await tx`WITH kept AS (
      INSERT INTO geometry_claims (entity_id, role, geom, pack_version_id, source_id, method, confidence, as_of,
        source_namespace, external_id, canonical_geom_hash, asserted_seq)
      SELECT DISTINCT ON (e.id, s.h) e.id, ${role}, s.g, ${job.versionId}::uuid, ${job.sourceId}::uuid, ${layer.method}, ${layer.confidence},
        s.d, ${job.namespace}, ${prefix} || s.k, s.h, ${job.seq}::bigint
      FROM stage s JOIN entities e ON e.id = s.eid
      WHERE NOT s.keep_geom AND NOT EXISTS (
        SELECT 1 FROM geometry_claims x JOIN geometry_claim_retractions rr ON rr.geometry_claim_id = x.id
        JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.status <> 'revoked'
        WHERE x.entity_id = e.id AND x.role = ${role} AND x.canonical_geom_hash = s.h AND x.method = ${layer.method}
          AND x.confidence = ${layer.confidence} AND x.source_namespace = ${job.namespace}
          AND x.external_id = ${prefix} || s.k AND x.as_of IS NOT DISTINCT FROM s.d AND starts_with(rr.reason, ${REJECTED_NOTE}))
      ORDER BY e.id, s.h, s.k
      RETURNING id)
    INSERT INTO geometry_claim_retractions (geometry_claim_id, retracted_seq, reason, pack_version_id)
    SELECT id, ${job.seq}::bigint, ${`${REJECTED_NOTE}the town draws this thing from another source`}::text, ${job.versionId}::uuid FROM kept`;
  // A pin on a fact that was closed and opened again with a newer date moves to the new one.
  if (perRecord)
    await tx`UPDATE resolution_pins p SET claim_id = n.id
      FROM claim_retractions rr JOIN claims o ON o.id = rr.claim_id, claims n
      WHERE p.claim_id = o.id AND rr.retracted_seq = ${job.seq}::bigint AND ${claimOpen(sql, "n")}
        AND n.entity_id = o.entity_id AND n.key = o.key AND n.value_hash = o.value_hash AND n.method = o.method
        AND n.source_namespace = o.source_namespace AND n.asserted_seq = ${job.seq}::bigint
        AND n.pack_version_id = ${job.versionId}::uuid AND n.confidence = o.confidence
        AND starts_with(o.external_id, ${prefix}) AND starts_with(n.external_id, ${prefix})`;
  job.changes.n += openedGeometry.count + openedClaims.count;
  const [n] = await tx`SELECT count(DISTINCT k)::int AS n FROM stage`;
  // Trees of one town never both stand and show within 1 m of each other, whichever list they came from.
  if (layer.conflate?.kind === "tree")
    job.counts[`${layer.key}_suppressed_overlap`] = await markOverlaps(tx, job.townId, layer.entity_kind);
  if (layer.conflate?.kind === "building") await clearStaleOverlaps(tx, job.townId, layer.entity_kind);
  return n!.n as number;
}

interface ManifestJob {
  townId: string;
  versionId: string;
  packId: string;
  seq: Seq;
  manifest: PackManifest;
  sourceIds: Map<string, string>;
  redactor: Redactor;
  changes: { n: number };
}

/** The method a pack claim is stored with: a photo reading nobody checked is an estimate. */
export const claimMethod = (c: { method: string; unchecked?: boolean }): string =>
  c.method === "observed_photo" && c.unchecked ? "estimated" : c.method;

const manifestNamespace = (m: PackManifest, source?: string) => source ?? `pack:${m.name}`;

/**
 * A pack's own claims (corrections, contributions) about entities that already exist. Returns how many
 * it now states, or null when it has none and never did. A claim naming no entity fails the sync.
 */
async function ingestManifestClaims(sql: Sql, job: ManifestJob): Promise<number | null> {
  const { manifest } = job;
  await sql`DROP TABLE IF EXISTS pg_temp.stage_manifest`;
  await sql`CREATE TEMP TABLE stage_manifest (entity_id uuid, key text, v jsonb, vh text, m text, c text, d date,
    n text, src uuid, ns text, absent boolean, ext text) ON COMMIT DROP`;
  const unmatched: string[] = [];
  for (const c of lastThingClaims(manifest.claims)) {
    if (!c.absent && job.redactor.claimBlocked(c.key, c.value ?? null)) continue;
    const absent = c.absent === true;
    // Sent as text and cast: `sql.json(null)` binds an SQL null, and a jsonb parameter would encode the text twice.
    const json = JSON.stringify(absent ? null : (c.value ?? null));
    const r = await sql`INSERT INTO stage_manifest
      SELECT e.id, ${c.key}, ${json}::text::jsonb, opentown_value_hash(${json}::text::jsonb),
        ${claimMethod(c)}, ${c.confidence}, ${c.as_of ?? null}, ${c.note ?? null}, ${c.source ? (job.sourceIds.get(c.source) ?? null) : null}::uuid,
        ${manifestNamespace(manifest, c.source)}, ${absent}, ${`manifest/${c.entity.kind}/${c.entity.stable_key}`}
      FROM entities e WHERE e.town_id = ${job.townId} AND e.kind = ${c.entity.kind} AND e.stable_key = ${c.entity.stable_key}`;
    if (!r.count) unmatched.push(`${c.entity.kind}/${c.entity.stable_key}`);
  }
  // A claim that names nothing is a mistake in the pack, not data to skip: the sync fails with its name.
  if (job.redactor.size) {
    const staged = await sql<
      { entity_id: string; key: string; v: unknown; absent: boolean }[]
    >`SELECT entity_id, key, v, absent FROM stage_manifest`;
    const barred = staged.filter((c) => !c.absent && job.redactor.claimBlockedAt(c.entity_id, c.key, c.v));
    if (barred.length)
      await sql`DELETE FROM stage_manifest m USING unnest(${barred.map((c) => c.entity_id)}::uuid[], ${barred.map((c) => c.key)}::text[],
          ${barred.map((c) => JSON.stringify(c.v))}::text[]) AS d(eid, key, v)
        WHERE m.entity_id = d.eid AND m.key = d.key AND m.v = d.v::jsonb AND NOT m.absent`;
  }
  if (unmatched.length)
    throw new Error(
      `pack ${manifest.name} has ${unmatched.length} claim(s) naming no entity in town ${job.townId}: ${[...new Set(unmatched)].join(", ")}`,
    );
  const dropped = await sql`INSERT INTO claim_retractions (claim_id, retracted_seq, reason, pack_version_id)
    SELECT x.id, ${job.seq}::bigint, 'dropped', ${job.versionId}::uuid
    FROM claims x
    JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${job.packId}::uuid AND xv.status <> 'revoked'
    JOIN entities e ON e.id = x.entity_id AND e.town_id = ${job.townId}
    WHERE x.asserted_seq IS NOT NULL AND starts_with(x.external_id, 'manifest/') AND ${claimOpen(sql, "x")}
      AND NOT EXISTS (SELECT 1 FROM stage_manifest m WHERE m.entity_id = x.entity_id AND m.key = x.key AND m.vh = x.value_hash
        AND m.m = x.method AND m.c = x.confidence AND m.ns = x.source_namespace AND m.absent = x.asserted_absent)
    ON CONFLICT (claim_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
      pack_version_id = EXCLUDED.pack_version_id`;
  job.changes.n += dropped.count;
  const opened =
    await sql`INSERT INTO claims (entity_id, key, value, pack_version_id, method, confidence, as_of, note, source_id,
      source_namespace, external_id, value_hash, asserted_absent, asserted_seq)
    SELECT DISTINCT ON (m.entity_id, m.key, m.vh, m.m, m.c, m.ns, m.absent)
      m.entity_id, m.key, m.v, ${job.versionId}::uuid, m.m, m.c, m.d, m.n, m.src, m.ns, m.ext, m.vh, m.absent, ${job.seq}::bigint
    FROM stage_manifest m
    WHERE NOT EXISTS (
      SELECT 1 FROM claims x JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${job.packId}::uuid AND xv.status <> 'revoked'
      WHERE x.entity_id = m.entity_id AND x.key = m.key AND x.value_hash = m.vh AND x.asserted_seq IS NOT NULL
        AND x.method = m.m AND x.confidence = m.c AND x.source_namespace = m.ns AND x.asserted_absent = m.absent
        AND ${claimOpen(sql, "x")})`;
  job.changes.n += opened.count;
  return manifest.claims.length || null;
}

/**
 * A layer a new version no longer lists never reaches `ingestLayer`, so its open rows are closed
 * here: every open row of this pack in this town whose external id belongs to no layer of the manifest.
 */
async function retractRemovedLayers(
  sql: Sql,
  job: { townId: string; versionId: string; packId: string; seq: Seq; manifest: PackManifest },
): Promise<number> {
  const prefixes = [...job.manifest.layers.map((l) => `${l.key}/`), "manifest/"];
  const geometry =
    await sql`INSERT INTO geometry_claim_retractions (geometry_claim_id, retracted_seq, reason, pack_version_id)
    SELECT x.id, ${job.seq}::bigint, 'layer removed', ${job.versionId}::uuid
    FROM geometry_claims x
    JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${job.packId}::uuid AND xv.status <> 'revoked'
    JOIN entities e ON e.id = x.entity_id AND e.town_id = ${job.townId}
    WHERE x.asserted_seq IS NOT NULL AND x.external_id IS NOT NULL
      AND ${geometryOpen(sql, "x")}
      AND NOT EXISTS (SELECT 1 FROM unnest(${prefixes}::text[]) AS p(p) WHERE starts_with(x.external_id, p.p))
    ON CONFLICT (geometry_claim_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
      pack_version_id = EXCLUDED.pack_version_id`;
  const claims = await sql`INSERT INTO claim_retractions (claim_id, retracted_seq, reason, pack_version_id)
    SELECT x.id, ${job.seq}::bigint, 'layer removed', ${job.versionId}::uuid
    FROM claims x
    JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${job.packId}::uuid AND xv.status <> 'revoked'
    JOIN entities e ON e.id = x.entity_id AND e.town_id = ${job.townId}
    WHERE x.asserted_seq IS NOT NULL AND x.external_id IS NOT NULL AND ${claimOpen(sql, "x")}
      AND NOT EXISTS (SELECT 1 FROM unnest(${prefixes}::text[]) AS p(p) WHERE starts_with(x.external_id, p.p))
    ON CONFLICT (claim_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
      pack_version_id = EXCLUDED.pack_version_id`;
  return geometry.count + claims.count;
}

/**
 * Links between entities that share a match attribute, or where one's outline contains the other.
 * Idempotent; runs after every ingest. A link already open is not written again; one no longer
 * found is closed by a retraction row; a run that changes nothing records nothing.
 */
export async function linkTown(sql: Sql, townId: string): Promise<number> {
  const layers = await sql<
    { version_id: string; pack_id: string; entity_kind: string; mapping: { links: LayerSpec["links"] } }[]
  >`
    SELECT l.pack_version_id AS version_id, pv.pack_id, l.entity_kind, l.mapping
    FROM layers l JOIN pack_versions pv ON pv.id = l.pack_version_id
    JOIN town_packs tp ON tp.active_version_id = l.pack_version_id AND tp.town_id = ${townId} AND tp.enabled`;
  let total = 0;
  for (const l of layers)
    for (const link of l.mapping.links ?? []) {
      const method = link.contains ? "measured" : "recorded";
      const confidence = link.contains ? "high" : "medium";
      total += await sql.begin(async (txRaw) => {
        const tx = txRaw as unknown as Sql;
        await tx`CREATE TEMP TABLE wanted_links (from_id uuid, to_id uuid) ON COMMIT DROP`;
        if (link.contains) {
          // This layer's own outlines against the targets' geometry from any active pack version.
          await tx`INSERT INTO wanted_links
            SELECT DISTINCT a.entity_id, b.entity_id
            FROM geometry_claims a
            JOIN pack_versions av ON av.id = a.pack_version_id AND av.pack_id = ${l.pack_id}::uuid AND av.status <> 'revoked'
            JOIN town_packs ta ON ta.town_id = ${townId} AND ta.pack_id = av.pack_id AND ta.active_version_id = ${l.version_id}
            JOIN entities ea ON ea.id = a.entity_id AND ea.kind = ${l.entity_kind} AND ea.town_id = ${townId}
            JOIN geometry_claims b ON ST_Contains(a.geom, b.geom) AND b.entity_id <> a.entity_id
            JOIN entities eb ON eb.id = b.entity_id AND eb.kind = ${link.to_kind} AND eb.town_id = ${townId}
            JOIN pack_versions bv ON bv.id = b.pack_version_id AND bv.status <> 'revoked'
            JOIN town_packs tb ON tb.town_id = ${townId} AND tb.pack_id = bv.pack_id AND tb.enabled
            WHERE ${geometryCounts(tx, "a", "ta")} AND ${geometryCounts(tx, "b", "tb")}`;
        } else {
          await tx`INSERT INTO wanted_links
            SELECT DISTINCT a.entity_id, b.entity_id
            FROM claims a
            JOIN pack_versions av ON av.id = a.pack_version_id AND av.pack_id = ${l.pack_id}::uuid AND av.status <> 'revoked'
            JOIN town_packs ta ON ta.town_id = ${townId} AND ta.pack_id = av.pack_id AND ta.active_version_id = ${l.version_id}
            JOIN entities ea ON ea.id = a.entity_id AND ea.kind = ${l.entity_kind} AND ea.town_id = ${townId}
            JOIN claims b ON b.key = a.key AND b.value = a.value AND b.entity_id <> a.entity_id AND NOT b.asserted_absent
            JOIN entities eb ON eb.id = b.entity_id AND eb.kind = ${link.to_kind} AND eb.town_id = ${townId}
            JOIN pack_versions bv ON bv.id = b.pack_version_id AND bv.status <> 'revoked'
            JOIN town_packs tb ON tb.town_id = ${townId} AND tb.pack_id = bv.pack_id AND tb.enabled
            WHERE a.key = ${link.match!} AND NOT a.asserted_absent AND ${claimCounts(tx, "a", "ta")} AND ${claimCounts(tx, "b", "tb")}`;
        }
        // Open links of this pack and relation that the outlines or records no longer support.
        const stale = tx`
          SELECT x.id FROM entity_links x
          JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${l.pack_id}::uuid AND xv.status <> 'revoked'
          JOIN entities ex ON ex.id = x.from_entity_id AND ex.kind = ${l.entity_kind} AND ex.town_id = ${townId}
          JOIN entities et ON et.id = x.to_entity_id AND et.kind = ${link.to_kind}
          WHERE x.asserted_seq IS NOT NULL AND x.rel = ${link.rel} AND x.method = ${method}
            AND ${linkOpen(tx, "x")}
            AND NOT EXISTS (SELECT 1 FROM wanted_links w WHERE w.from_id = x.from_entity_id AND w.to_id = x.to_entity_id)`;
        const fresh = tx`
          SELECT w.from_id, w.to_id FROM wanted_links w
          WHERE NOT EXISTS (
            SELECT 1 FROM entity_links x JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${l.pack_id}::uuid AND xv.status <> 'revoked'
            WHERE x.from_entity_id = w.from_id AND x.to_entity_id = w.to_id AND x.rel = ${link.rel}
              AND ((x.asserted_seq IS NULL AND x.pack_version_id = ${l.version_id}::uuid)
                OR (x.asserted_seq IS NOT NULL AND x.method = ${method} AND ${linkOpen(tx, "x")})))`;
        const [pending] = await tx<{ closing: number; opening: number }[]>`
          SELECT (SELECT count(*) FROM (${stale}) s)::int AS closing, (SELECT count(*) FROM (${fresh}) f)::int AS opening`;
        if (!pending!.closing && !pending!.opening) return 0;
        const seq = await createWorldEvent(tx, {
          townId,
          kind: "pack_ingest",
          title: `links ${link.rel}`,
          packVersionId: l.version_id,
        });
        if (pending!.closing)
          await tx`INSERT INTO entity_link_retractions (entity_link_id, retracted_seq, reason, pack_version_id)
            SELECT s.id, ${seq}::bigint, 'dropped', ${l.version_id}::uuid FROM (${stale}) s
    ON CONFLICT (entity_link_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
      pack_version_id = EXCLUDED.pack_version_id`;
        const r = await tx`
          INSERT INTO entity_links (from_entity_id, to_entity_id, rel, pack_version_id, method, confidence, asserted_seq)
          SELECT f.from_id, f.to_id, ${link.rel}, ${l.version_id}::uuid, ${method}, ${confidence}, ${seq}::bigint
          FROM (${fresh}) f`;
        return r.count;
      });
    }
  await retractUndeclaredLinks(sql, townId, layers);
  return total;
}

/**
 * A new pack version can drop a link spec, change its relation or kinds, or drop a whole layer. Open
 * links of an enabled pack whose (from kind, to kind, relation, method) no active layer declares any
 * more are closed here, so they stop feeding derivations and cards.
 */
async function retractUndeclaredLinks(
  sql: Sql,
  townId: string,
  layers: { pack_id: string; entity_kind: string; mapping: { links: LayerSpec["links"] } }[],
): Promise<void> {
  const declared = new Map<string, Set<string>>();
  for (const l of layers)
    for (const link of l.mapping.links ?? []) {
      const set = declared.get(l.pack_id) ?? new Set<string>();
      set.add(
        [l.entity_kind, link.to_kind, link.rel, link.contains ? "measured" : "recorded"].join("\u0000"),
      );
      declared.set(l.pack_id, set);
    }
  const packs = await sql<{ pack_id: string; version_id: string }[]>`
    SELECT tp.pack_id, tp.active_version_id AS version_id FROM town_packs tp
    JOIN pack_versions v ON v.id = tp.active_version_id AND v.status <> 'revoked'
    WHERE tp.town_id = ${townId} AND tp.enabled`;
  for (const p of packs) {
    const keep = [...(declared.get(p.pack_id) ?? [])].map((s) => s.split("\u0000"));
    const stale = sql`
      SELECT x.id FROM entity_links x
      JOIN pack_versions xv ON xv.id = x.pack_version_id AND xv.pack_id = ${p.pack_id}::uuid AND xv.status <> 'revoked'
      JOIN entities ex ON ex.id = x.from_entity_id AND ex.town_id = ${townId}
      JOIN entities et ON et.id = x.to_entity_id
      WHERE x.asserted_seq IS NOT NULL AND ${linkOpen(sql, "x")}
        AND NOT EXISTS (SELECT 1 FROM unnest(${keep.map((k) => k[0]!)}::text[], ${keep.map((k) => k[1]!)}::text[],
            ${keep.map((k) => k[2]!)}::text[], ${keep.map((k) => k[3]!)}::text[]) AS d(fk, tk, rel, method)
          WHERE d.fk = ex.kind AND d.tk = et.kind AND d.rel = x.rel AND d.method = x.method)`;
    await sql.begin(async (txRaw) => {
      const tx = txRaw as unknown as Sql;
      const [n] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM (${stale}) s`;
      if (!n!.n) return;
      const seq = await createWorldEvent(tx, {
        townId,
        kind: "pack_ingest",
        title: "links removed",
        packVersionId: p.version_id,
      });
      await tx`INSERT INTO entity_link_retractions (entity_link_id, retracted_seq, reason, pack_version_id)
        SELECT s.id, ${seq}::bigint, 'link spec removed', ${p.version_id}::uuid FROM (${stale}) s
        ON CONFLICT (entity_link_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
          pack_version_id = EXCLUDED.pack_version_id`;
    });
  }
}
