// `opentown backfill-intervals`: turns the duplicate rows a town wrote before intervals existed (every
// pack version re-wrote every unchanged claim, outline and link) into interval rows. Per town and pack
// it builds the story first (one world event per ingest, one per release), then collapses each run of
// consecutive versions that held the same fact into the earliest row, opens it at its version's event,
// closes it with a retraction at the first version that dropped it, repoints whatever referred to a
// duplicate, and only then deletes the duplicates. One transaction: all of it or none of it.
//
// The estimates (`core-estimates`) go through the same fold, not through their own cleanup: the cleanup
// only drops versions no release names, while the fold keeps every version's event and closes a fact
// at the version that dropped it, so each release still reads back what it published. Before the fold
// the estimates a newer row or a withdrawal replaced are deleted as the cleanup would (the fold sees
// only what each version stood for), and the writer reads the open interval rows, so a sync that
// changes nothing writes nothing (see `currentEstimates` in resolve/index.ts).
import { connect, type Sql } from "./db";
import {
  allocateSeq,
  canonicalGeomHash,
  type FactStamp,
  foldedStamp,
  type GeoJsonGeometry,
  type IntervalPlan,
  type LegacyRow,
  planIntervals,
  type WorldEventKind,
} from "./db/intervals";
import { staleEstimates } from "./estimate-cleanup";
import { isSeederPack, SEEDER_ESTIMATES } from "./resolve/seeders";

export interface BackfillOptions {
  /** Old source key to new: rows carrying the old key as their source namespace get the new one. */
  remap?: Record<string, string>;
  /** Plan and report, then roll back. */
  dryRun?: boolean;
  log?: (m: string) => void;
}

export interface TableCounts {
  before: number;
  kept: number;
  dropped: number;
  retracted: number;
}

export interface BackfillResult {
  events: number;
  releases: number;
  claims: TableCounts;
  geometry_claims: TableCounts;
  entity_links: TableCounts;
  dryRun: boolean;
}

/** `["old=new", ...]` to a map. Refuses an empty side, a repeated key, and a chain (new is also an old). */
export function parseRemaps(specs: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const spec of specs) {
    const i = spec.indexOf("=");
    const from = spec.slice(0, i).trim();
    const to = spec.slice(i + 1).trim();
    if (i <= 0 || !from || !to) throw new Error(`--remap-source wants old=new, got "${spec}"`);
    if (Object.hasOwn(out, from)) throw new Error(`--remap-source names "${from}" twice`);
    out[from] = to;
  }
  for (const to of Object.values(out))
    if (Object.hasOwn(out, to)) throw new Error(`--remap-source chains through "${to}"`);
  return out;
}

export const remapNamespace = (ns: string, remap: Record<string, string>): string =>
  Object.hasOwn(remap, ns) ? remap[ns]! : ns;

/** What makes two legacy claims the same fact, apart from the version that wrote them. */
export const claimIdentity = (r: {
  ns: string;
  entity: string;
  key: string;
  method: string;
  confidence: string;
  hash: string;
  absent: boolean;
}) => JSON.stringify([r.ns, r.entity, r.key, r.method, r.confidence, r.hash, r.absent]);
export const geometryIdentity = (r: {
  ns: string;
  entity: string;
  role: string;
  method: string;
  confidence: string;
  hash: string;
}) => JSON.stringify([r.ns, r.entity, r.role, r.method, r.confidence, r.hash]);
export const linkIdentity = (r: { from: string; to: string; rel: string; method: string }) =>
  JSON.stringify([r.from, r.to, r.rel, r.method]);

class DryRun extends Error {}

export interface Group {
  town_id: string;
  pack_id: string;
  pack: string;
  versions: { id: string; version: string; kind: string; at: Date }[];
}

const zero = (): TableCounts => ({ before: 0, kept: 0, dropped: 0, retracted: 0 });
const RETRACTION_TABLES = [
  "claim_retractions",
  "geometry_claim_retractions",
  "entity_link_retractions",
] as const;
/**
 * Every table the backfill deletes from or rewrites, directly or by cascade. `--vacuum-full` compacts
 * all of them, so the space the work freed is given back and not only the three history tables'.
 */
export const BACKFILL_TABLES = [
  "claims",
  "geometry_claims",
  "entity_links",
  ...RETRACTION_TABLES,
  "claim_derivations",
  "world_events",
  "resolved",
  "resolved_geometry",
  "resolution_pins",
  "sources",
  "layers",
] as const;
const GUARDED = [
  ["claims", "claims_append_only"],
  ["geometry_claims", "geometry_claims_append_only"],
  ["entity_links", "entity_links_append_only"],
] as const;

export async function backfillIntervals(sql: Sql, opts: BackfillOptions = {}): Promise<BackfillResult> {
  const remap = opts.remap ?? {};
  const log = opts.log ?? (() => {});
  const result: BackfillResult = {
    events: 0,
    releases: 0,
    claims: zero(),
    geometry_claims: zero(),
    entity_links: zero(),
    dryRun: !!opts.dryRun,
  };
  try {
    await sql.begin(async (txRaw) => {
      const tx = txRaw as unknown as Sql;
      // The append-only guards refuse the updates and deletes below: off for this transaction's work,
      // switched back on before it commits (a rollback restores them too).
      for (const [table, trigger] of GUARDED)
        await tx.unsafe(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
      await tx`SELECT pg_advisory_xact_lock(hashtext('opentown_backfill_intervals'))`;
      // Every delete from a history table cascades to its retraction table by key. A restored copy
      // can carry row estimates that call those tables empty, and then each delete reads the whole
      // table. Measuring them first keeps each one an index lookup (the tables are small to scan once).
      await tx.unsafe(`ANALYZE ${RETRACTION_TABLES.join(", ")}`);
      // A pin or resolved row on an estimate a newer row of its version replaced follows the newer row,
      // so the replaced one can go; left behind it would stand again once the newer row is folded away.
      for (const t of ["resolved", "resolution_pins"])
        await tx`UPDATE ${tx(t)} r SET claim_id = s.nid FROM (${replacedEstimates(tx)}) s WHERE r.claim_id = s.oid`;
      await tx`DELETE FROM claims WHERE id IN (${staleEstimates(tx, true)})`;
      const groups = await legacyGroups(tx);
      const eventSeq = await writeEvents(tx, groups, result);
      for (const g of groups) {
        const order = g.versions.map((v) => v.id);
        const seqOf = (versionId: string) => eventSeq.get(`${g.town_id}\u0000${versionId}`)!;
        await backfillClaims(tx, g, order, seqOf, remap, result.claims);
        await backfillGeometry(tx, g, order, seqOf, remap, result.geometry_claims);
        await backfillLinks(tx, g, order, seqOf, result.entity_links);
        log(`${g.town_id} ${g.pack}: ${order.length} version(s)`);
      }
      // Rows that stay open keep the source row they were written with, so the key the readers
      // see (credit, licence checks) is renamed there too; a version that already has the new key is left.
      for (const [from, to] of Object.entries(remap)) {
        // A version that already has a source under the new key: its rows move onto that source and
        // the old one goes, so nothing keeps pointing at the old key.
        await tx`CREATE TEMP TABLE source_merge ON COMMIT DROP AS
          SELECT s.id AS old_id, o.id AS new_id FROM sources s
          JOIN sources o ON o.pack_version_id = s.pack_version_id AND o.key = ${to} WHERE s.key = ${from}`;
        await tx`UPDATE claims c SET source_id = m.new_id FROM source_merge m WHERE c.source_id = m.old_id`;
        await tx`UPDATE geometry_claims c SET source_id = m.new_id FROM source_merge m WHERE c.source_id = m.old_id`;
        await tx`UPDATE layers c SET source_id = m.new_id FROM source_merge m WHERE c.source_id = m.old_id`;
        await tx`DELETE FROM sources s USING source_merge m WHERE s.id = m.old_id`;
        await tx`DROP TABLE source_merge`;
        await tx`UPDATE sources SET key = ${to} WHERE key = ${from}`;
        // The resolved rows carry the key too; publishing before the next resolve must not see the old one.
        await tx`UPDATE resolved SET source_key = ${to} WHERE source_key = ${from}`;
        await tx`UPDATE resolved SET entries = (SELECT jsonb_object_agg(k, CASE WHEN e->>'source_key' = ${from}
            THEN jsonb_set(e, '{source_key}', to_jsonb(${to}::text)) ELSE e END) FROM jsonb_each(entries) AS x(k, e))
          WHERE jsonb_typeof(entries) = 'object' AND entries <> '{}'::jsonb
            AND EXISTS (SELECT 1 FROM jsonb_each(entries) AS y(k, e) WHERE e->>'source_key' = ${from})`;
        // Rows already written with intervals carry the key as their namespace; where the new key is
        // already open on the same fact the old row is closed rather than left to collide.
        for (const [table, ret, fk, cols] of [
          [
            "claims",
            "claim_retractions",
            "claim_id",
            "entity_id, key, value_hash, asserted_absent, method, confidence",
          ],
          [
            "geometry_claims",
            "geometry_claim_retractions",
            "geometry_claim_id",
            "entity_id, role, canonical_geom_hash, method, confidence",
          ],
        ] as const) {
          // Same pack, same fact, both standing and open: the old row is closed at the newer start.
          const open = (a: string) => `NOT EXISTS (SELECT 1 FROM ${ret} rr
            LEFT JOIN pack_versions rv ON rv.id = rr.pack_version_id
            WHERE rr.${fk} = ${a}.id AND (rv.id IS NULL OR rv.status <> 'revoked'))`;
          await tx.unsafe(
            `INSERT INTO ${ret} (${fk}, retracted_seq, reason, pack_version_id)
             SELECT o.id, GREATEST(o.asserted_seq, n.asserted_seq), 'superseded', n.pack_version_id
             FROM ${table} o JOIN ${table} n ON n.source_namespace = $2
             JOIN pack_versions ov ON ov.id = o.pack_version_id AND ov.status <> 'revoked'
             JOIN pack_versions nv ON nv.id = n.pack_version_id AND nv.status <> 'revoked' AND nv.pack_id = ov.pack_id
             WHERE o.source_namespace = $1 AND o.asserted_seq IS NOT NULL AND n.asserted_seq IS NOT NULL
               AND ${open("o")} AND ${open("n")}
               AND ${cols
                 .split(", ")
                 .map((c) => `n.${c} IS NOT DISTINCT FROM o.${c}`)
                 .join(" AND ")}
             ON CONFLICT (${fk}) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq,
               reason = EXCLUDED.reason, pack_version_id = EXCLUDED.pack_version_id`,
            [from, to],
          );
          await tx.unsafe(`UPDATE ${table} SET source_namespace = $2 WHERE source_namespace = $1`, [
            from,
            to,
          ]);
        }
        await tx`UPDATE resolved_geometry SET source_key = ${to} WHERE source_key = ${from}`;
      }
      for (const [table, trigger] of GUARDED)
        await tx.unsafe(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
      if (opts.dryRun) throw new DryRun();
    });
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
  }
  return result;
}

/** Each legacy estimate a newer, non-null row of its version replaced, with the row that stands for it. */
const replacedEstimates = (tx: Sql) => tx`
  SELECT c.id AS oid, n.id AS nid FROM claims c
  JOIN pack_versions v ON v.id = c.pack_version_id
  JOIN packs p ON p.id = v.pack_id AND p.name = ${SEEDER_ESTIMATES}
  CROSS JOIN LATERAL (SELECT x.id, x.value FROM claims x WHERE x.entity_id = c.entity_id AND x.key = c.key
    AND x.pack_version_id = c.pack_version_id ORDER BY x.created_at DESC, x.id DESC LIMIT 1) n
  WHERE c.asserted_seq IS NULL AND n.id <> c.id AND n.value <> 'null'::jsonb`;

/** Every (town, pack) that still holds rows from before intervals, with the versions that held them, oldest first. */
export async function legacyGroups(sql: Sql): Promise<Group[]> {
  const rows = await sql<
    { town_id: string; pack_id: string; pack: string; id: string; version: string; kind: string; at: Date }[]
  >`
    WITH held AS (
      SELECT e.town_id, c.pack_version_id AS vid FROM claims c JOIN entities e ON e.id = c.entity_id WHERE c.asserted_seq IS NULL
      UNION SELECT e.town_id, g.pack_version_id FROM geometry_claims g JOIN entities e ON e.id = g.entity_id WHERE g.asserted_seq IS NULL
      UNION SELECT e.town_id, l.pack_version_id FROM entity_links l JOIN entities e ON e.id = l.from_entity_id WHERE l.asserted_seq IS NULL
    ), pairs AS (
      SELECT DISTINCT h.town_id, v.pack_id FROM held h JOIN pack_versions v ON v.id = h.vid AND v.status <> 'revoked'
      JOIN packs p ON p.id = v.pack_id
    ), members AS (
      SELECT town_id, vid FROM held
      UNION SELECT rl.town_id, rp.pack_version_id FROM release_packs rp JOIN releases rl ON rl.id = rp.release_id
        JOIN pack_versions rv ON rv.id = rp.pack_version_id JOIN pairs x ON x.town_id = rl.town_id AND x.pack_id = rv.pack_id
      UNION SELECT ir.town_id, ir.pack_version_id FROM ingest_runs ir
        JOIN pack_versions rv ON rv.id = ir.pack_version_id JOIN pairs x ON x.town_id = ir.town_id AND x.pack_id = rv.pack_id
      UNION SELECT tp.town_id, tp.active_version_id FROM town_packs tp JOIN pairs x ON x.town_id = tp.town_id AND x.pack_id = tp.pack_id
      UNION SELECT e.town_id, c.pack_version_id FROM claims c JOIN entities e ON e.id = c.entity_id
        JOIN pack_versions rv ON rv.id = c.pack_version_id JOIN pairs x ON x.town_id = e.town_id AND x.pack_id = rv.pack_id
      UNION SELECT e.town_id, g.pack_version_id FROM geometry_claims g JOIN entities e ON e.id = g.entity_id
        JOIN pack_versions rv ON rv.id = g.pack_version_id JOIN pairs x ON x.town_id = e.town_id AND x.pack_id = rv.pack_id
      UNION SELECT e.town_id, l.pack_version_id FROM entity_links l JOIN entities e ON e.id = l.from_entity_id
        JOIN pack_versions rv ON rv.id = l.pack_version_id JOIN pairs x ON x.town_id = e.town_id AND x.pack_id = rv.pack_id
      UNION SELECT e.town_id, r.pack_version_id FROM claim_retractions r JOIN claims c ON c.id = r.claim_id
        JOIN entities e ON e.id = c.entity_id
        JOIN pack_versions rv ON rv.id = r.pack_version_id JOIN pairs x ON x.town_id = e.town_id AND x.pack_id = rv.pack_id
      UNION SELECT e.town_id, r.pack_version_id FROM geometry_claim_retractions r JOIN geometry_claims g ON g.id = r.geometry_claim_id
        JOIN entities e ON e.id = g.entity_id
        JOIN pack_versions rv ON rv.id = r.pack_version_id JOIN pairs x ON x.town_id = e.town_id AND x.pack_id = rv.pack_id
      UNION SELECT e.town_id, r.pack_version_id FROM entity_link_retractions r JOIN entity_links l ON l.id = r.entity_link_id
        JOIN entities e ON e.id = l.from_entity_id
        JOIN pack_versions rv ON rv.id = r.pack_version_id JOIN pairs x ON x.town_id = e.town_id AND x.pack_id = rv.pack_id
    )
    SELECT m.town_id, v.pack_id, p.name AS pack, v.id, v.version, p.kind,
      COALESCE(ir.finished_at, v.installed_at) AS at
    FROM members m JOIN pack_versions v ON v.id = m.vid AND v.status <> 'revoked'
    JOIN packs p ON p.id = v.pack_id
    JOIN pairs x ON x.town_id = m.town_id AND x.pack_id = v.pack_id
    LEFT JOIN LATERAL (SELECT max(finished_at) AS finished_at FROM ingest_runs r
      WHERE r.town_id = m.town_id AND r.pack_version_id = v.id) ir ON true
    ORDER BY m.town_id, p.name, COALESCE(ir.finished_at, v.installed_at), v.id`;
  const groups: Group[] = [];
  for (const r of rows) {
    let g = groups[groups.length - 1];
    if (!g || g.town_id !== r.town_id || g.pack_id !== r.pack_id) {
      g = { town_id: r.town_id, pack_id: r.pack_id, pack: r.pack, versions: [] };
      groups.push(g);
    }
    g.versions.push({ id: r.id, version: r.version, kind: r.kind, at: r.at });
  }
  return groups;
}

/**
 * The town's story: one event per (town, pack version) in time order, and one per release, each
 * given its seq in that order. An event an earlier ingest already recorded is reused, unless it
 * would sit before an earlier beat (a pack synced after the migration holds lower seqs than the
 * events made now for its older versions): that one is given a fresh seq, in its old order, and
 * every interval end or start that names it follows, so a fact never ends before it starts.
 */
async function writeEvents(sql: Sql, groups: Group[], result: BackfillResult): Promise<Map<string, string>> {
  const seqs = new Map<string, string>();
  type Item = {
    town: string;
    versionId: string;
    at: Date;
    kind: WorldEventKind;
    title: string;
    hint: number;
    releaseId: string | null;
    have: string | null;
  };
  const items: Item[] = [];
  let created = 0;
  const towns = [...new Set(groups.map((g) => g.town_id))];
  // Every event the affected towns already hold: a synced pack version has a pack event and one per
  // link spec, and all of them are walked so none is left behind when an earlier beat is inserted.
  const existing = towns.length
    ? await sql<
        {
          seq: string;
          town_id: string;
          occurred_at: Date;
          pack_version_id: string | null;
          release_id: string | null;
          kind: WorldEventKind;
          title: string;
        }[]
      >`SELECT seq::text, town_id, occurred_at, pack_version_id, release_id, kind, title FROM world_events
        WHERE town_id = ANY(${towns}::text[])`
    : [];
  const hasEvent = new Set(
    existing.filter((w) => !w.release_id).map((w) => `${w.town_id}\u0000${w.pack_version_id}`),
  );
  // A group version's events are timed as the group orders it, so the walk agrees with the folding order.
  const groupAt = new Map<string, Date>();
  for (const g of groups) for (const v of g.versions) groupAt.set(`${g.town_id}\u0000${v.id}`, v.at);
  for (const w of existing)
    items.push({
      town: w.town_id,
      versionId: w.release_id ? "" : (w.pack_version_id ?? ""),
      at:
        (!w.release_id && w.pack_version_id && groupAt.get(`${w.town_id}\u0000${w.pack_version_id}`)) ||
        w.occurred_at,
      kind: w.kind,
      title: w.title,
      hint: w.release_id ? 1 : 0,
      releaseId: w.release_id,
      have: w.seq,
    });
  for (const g of groups)
    for (const v of g.versions) {
      if (hasEvent.has(`${g.town_id}\u0000${v.id}`)) continue;
      created++;
      items.push({
        town: g.town_id,
        versionId: v.id,
        at: v.at,
        kind: isSeederPack(g.pack)
          ? "estimator_update"
          : v.kind === "corrections"
            ? "correction"
            : "pack_ingest",
        title: `${g.pack} ${v.version}`,
        hint: 0,
        releaseId: null,
        have: null,
      });
    }
  const releases = await sql<{ id: string; town_id: string; seq: number; created_at: Date }[]>`
    SELECT r.id, r.town_id, r.seq, r.created_at FROM releases r
    WHERE NOT EXISTS (SELECT 1 FROM world_events w WHERE w.release_id = r.id)`;
  for (const r of releases)
    items.push({
      town: r.town_id,
      versionId: "",
      at: r.created_at,
      kind: "era_upgrade",
      title: `release ${r.seq}`,
      hint: 1,
      releaseId: r.id,
      have: null,
    });
  const big = (s: string | null) => (s === null ? null : BigInt(s));
  items.sort((a, b) => {
    if (a.town !== b.town) return a.town < b.town ? -1 : 1;
    const t = +a.at - +b.at || a.hint - b.hint;
    if (t) return t;
    if (a.versionId !== b.versionId) return a.versionId < b.versionId ? -1 : 1;
    const x = big(a.have);
    const y = big(b.have);
    if (x === y) return 0;
    return x === null ? 1 : y === null ? -1 : x < y ? -1 : 1;
  });
  const olds: string[] = [];
  const news: string[] = [];
  let town = "";
  let last = -1n;
  for (const e of items) {
    if (e.town !== town) {
      town = e.town;
      last = -1n;
    }
    const key = `${e.town}\u0000${e.versionId}`;
    if (e.have !== null && BigInt(e.have) > last) {
      last = BigInt(e.have);
      if (e.versionId && !seqs.has(key)) seqs.set(key, e.have);
      continue;
    }
    const seq = await allocateSeq(sql);
    last = BigInt(seq);
    if (e.have !== null) {
      olds.push(e.have);
      news.push(seq);
    } else {
      await sql`INSERT INTO world_events (seq, town_id, occurred_at, kind, title, pack_version_id, release_id, order_hint)
        VALUES (${seq}::bigint, ${e.town}, ${e.at}, ${e.kind}, ${e.title}, ${e.versionId || null}, ${e.releaseId}, ${e.hint})`;
    }
    if (e.versionId && !seqs.has(key)) seqs.set(key, seq);
  }
  await moveSeqs(sql, olds, news);
  result.events = created;
  result.releases = releases.length;
  return seqs;
}

/** Gives events new seqs and makes every interval start and end that names an old one follow. */
async function moveSeqs(sql: Sql, olds: string[], news: string[]) {
  if (!olds.length) return;
  await sql`UPDATE world_events w SET seq = t.n::bigint FROM unnest(${olds}::text[], ${news}::text[]) AS t(o, n) WHERE w.seq = t.o::bigint`;
  for (const [table, col] of [
    ["claims", "asserted_seq"],
    ["geometry_claims", "asserted_seq"],
    ["entity_links", "asserted_seq"],
    ["claim_retractions", "retracted_seq"],
    ["geometry_claim_retractions", "retracted_seq"],
    ["entity_link_retractions", "retracted_seq"],
  ] as const)
    await sql.unsafe(
      `UPDATE ${table} x SET ${col} = t.n::bigint FROM unnest($1::text[], $2::text[]) AS t(o, n) WHERE x.${col} = t.o::bigint`,
      [olds, news],
    );
}

/** A row written after the migration that sits in the same fact's run as legacy rows: it is folded into the run. */
interface PostRow extends LegacyRow {
  ret: { seq: string; reason: string; pv: string | null } | null;
}

/**
 * Plans the legacy rows together with the post-migration rows of the same facts, so a fact that
 * spans legacy versions into a synced one becomes one interval. The run keeps its first row; it
 * ends where the post-migration row ended (its retraction is inherited) or stays open.
 */
function planWithPost(legacy: LegacyRow[], post: PostRow[], order: string[]) {
  // Only rows of a fact the legacy rows also hold: other post-migration intervals stand as they are.
  const held = new Set(legacy.map((l) => l.identity));
  post = post.filter((p) => held.has(p.identity));
  const postIds = new Map(post.map((p) => [p.id, p] as const));
  const plan = planIntervals([...legacy, ...post], order);
  const inherit = new Map<string, NonNullable<PostRow["ret"]>>();
  const keep: IntervalPlan["keep"] = [];
  const skipDrop = new Set<string>();
  const extraDrop: IntervalPlan["drop"] = [];
  const members = new Map<string, string[]>();
  for (const d of plan.drop) {
    const l = members.get(d.keeper) ?? [];
    l.push(d.id);
    members.set(d.keeper, l);
  }
  for (const k of plan.keep) {
    const posts = [k.id, ...(members.get(k.id) ?? [])].filter((i) => postIds.has(i));
    if (!posts.length) {
      keep.push(k);
      continue;
    }
    // The run's newest post-migration row decides how it ends.
    const last = posts
      .map((i) => postIds.get(i)!)
      .sort((a, b) => order.indexOf(a.version) - order.indexOf(b.version))
      .at(-1)!;
    // A run led by a post-migration row, or holding more than one, is not folded: folding could drop an
    // open post-migration row in favour of a retracted one. Its post-migration rows stand as written
    // and only its legacy rows are planned.
    const unsafe = postIds.has(k.id) || posts.length > 1;
    if (unsafe) {
      const ids = new Set([k.id, ...(members.get(k.id) ?? [])]);
      for (const d of plan.drop) if (ids.has(d.id)) skipDrop.add(d.id);
      const sub = planIntervals(
        legacy.filter((l) => ids.has(l.id)),
        order,
      );
      keep.push(...sub.keep);
      extraDrop.push(...sub.drop);
      continue;
    }
    if (last.ret) inherit.set(k.id, last.ret);
    keep.push({ ...k, to: null });
  }
  const drop = [...plan.drop.filter((d) => !skipDrop.has(d.id)), ...extraDrop];
  return { plan: { ...plan, keep, drop }, inherit, postIds };
}

type Write = {
  open: (ids: string[], seqs: string[]) => Promise<void>;
  close: (ids: string[], seqs: string[], versions: (string | null)[], reasons: string[]) => Promise<void>;
  repoint: (dropped: string[], keepers: string[]) => Promise<void>;
  remove: (ids: string[]) => Promise<void>;
};

type SeqOf = (versionId: string) => string;

/** For each row the plan keeps: the date, source and note of its whole run, so folding a repeat loses none. */
function stampsOf(
  plan: ReturnType<typeof planWithPost>["plan"],
  rows: ReadonlyMap<string, FactStamp>,
): Map<string, FactStamp> {
  const runs = new Map<string, FactStamp[]>();
  for (const k of plan.keep) {
    const own = rows.get(k.id);
    if (own) runs.set(k.id, [own]);
  }
  for (const d of plan.drop) {
    const m = rows.get(d.id);
    if (m) runs.get(d.keeper)?.push(m);
  }
  return new Map([...runs].map(([id, list]) => [id, foldedStamp(list)] as const));
}
const BATCH = 5000;

/** Applies a plan to one table: opens the kept rows, closes the ended runs, repoints references, deletes duplicates. */
async function applyPlan(
  merged: ReturnType<typeof planWithPost>,
  seqOf: SeqOf,
  counts: TableCounts,
  write: Write,
) {
  const { plan, inherit, postIds } = merged;
  counts.kept += plan.keep.length;
  counts.dropped += plan.drop.filter((d) => !postIds.has(d.id)).length;
  const toOpen = plan.keep;
  for (let i = 0; i < toOpen.length; i += BATCH) {
    const b = toOpen.slice(i, i + BATCH);
    await write.open(
      b.map((k) => k.id),
      b.map((k) => seqOf(k.from)),
    );
    const ended = b.filter((k) => k.to || inherit.has(k.id));
    counts.retracted += ended.length;
    if (ended.length)
      await write.close(
        ended.map((k) => k.id),
        ended.map((k) => (k.to ? seqOf(k.to) : inherit.get(k.id)!.seq)),
        ended.map((k) => (k.to ? k.to : inherit.get(k.id)!.pv)),
        ended.map((k) => (k.to ? "superseded" : inherit.get(k.id)!.reason)),
      );
  }
  for (let i = 0; i < plan.drop.length; i += BATCH) {
    const b = plan.drop.slice(i, i + BATCH);
    await write.repoint(
      b.map((d) => d.id),
      b.map((d) => d.keeper),
    );
    await write.remove(b.map((d) => d.id));
  }
}

async function backfillClaims(
  sql: Sql,
  g: Group,
  order: string[],
  seqOf: SeqOf,
  remap: Record<string, string>,
  counts: TableCounts,
) {
  const seeder = isSeederPack(g.pack);
  const rows = await sql<
    {
      id: string;
      version: string;
      entity: string;
      key: string;
      method: string;
      confidence: string;
      hash: string;
      ns: string;
      ext: string;
      absent: boolean;
      as_of: string | null;
      note: string | null;
      source_id: string | null;
    }[]
  >`
    SELECT c.id, c.pack_version_id AS version, c.entity_id AS entity, c.key, c.method, c.confidence,
      c.as_of::text AS as_of, c.note, c.source_id,
      opentown_value_hash(c.value) AS hash, c.asserted_absent AS absent,
      CASE WHEN ${seeder}::boolean THEN 'resolve' ELSE COALESCE(s.key, 'pack:' || ${g.pack}) END AS ns,
      CASE WHEN ${seeder}::boolean THEN 'resolve/' || e.stable_key
        WHEN l.key IS NOT NULL THEN l.key || '/' || e.stable_key
        ELSE 'manifest/' || e.kind || '/' || e.stable_key END AS ext
    FROM claims c
    JOIN entities e ON e.id = c.entity_id AND e.town_id = ${g.town_id}
    JOIN pack_versions v ON v.id = c.pack_version_id AND v.pack_id = ${g.pack_id}::uuid AND v.status <> 'revoked'
    LEFT JOIN sources s ON s.id = c.source_id
    LEFT JOIN LATERAL (SELECT min(l.key) AS key FROM layers l WHERE l.pack_version_id = c.pack_version_id
      AND l.entity_kind = e.kind AND l.source_id = c.source_id) l ON true
    WHERE c.asserted_seq IS NULL
      -- An estimate stands for its version only while no newer row of the version replaces or withdraws it.
      AND (${g.pack}::text <> ${SEEDER_ESTIMATES}::text OR (c.value <> 'null'::jsonb AND NOT EXISTS (
        SELECT 1 FROM claims n WHERE n.entity_id = c.entity_id AND n.key = c.key
          AND n.pack_version_id = c.pack_version_id AND (n.created_at, n.id) > (c.created_at, c.id))))
    ORDER BY c.created_at, c.id`;
  counts.before += rows.length;
  const by = new Map(rows.map((r) => [r.id, { ...r, ns: remapNamespace(r.ns, remap) }] as const));
  const legacy: LegacyRow[] = [...by.values()].map((r) => ({
    id: r.id,
    version: r.version,
    identity: claimIdentity(r),
  }));
  const postRows = await sql<
    {
      id: string;
      version: string;
      entity: string;
      key: string;
      method: string;
      confidence: string;
      hash: string;
      ns: string;
      absent: boolean;
      as_of: string | null;
      note: string | null;
      source_id: string | null;
      seq: string | null;
      reason: string | null;
      pv: string | null;
    }[]
  >`
    SELECT c.id, c.pack_version_id AS version, c.entity_id AS entity, c.key, c.method, c.confidence,
      c.value_hash AS hash, c.asserted_absent AS absent, c.source_namespace AS ns,
      c.as_of::text AS as_of, c.note, c.source_id,
      r.retracted_seq::text AS seq, r.reason, r.pack_version_id AS pv
    FROM claims c
    JOIN entities e ON e.id = c.entity_id AND e.town_id = ${g.town_id}
    JOIN pack_versions v ON v.id = c.pack_version_id AND v.pack_id = ${g.pack_id}::uuid AND v.status <> 'revoked'
    LEFT JOIN LATERAL (SELECT rr.retracted_seq, rr.reason, rr.pack_version_id FROM claim_retractions rr
      LEFT JOIN pack_versions rv ON rv.id = rr.pack_version_id
      WHERE rr.claim_id = c.id AND (rv.id IS NULL OR rv.status <> 'revoked')) r ON true
    WHERE c.asserted_seq IS NOT NULL`;
  const post: PostRow[] = postRows.map((r) => ({
    id: r.id,
    version: r.version,
    identity: claimIdentity({ ...r, ns: remapNamespace(r.ns, remap) }),
    ret: r.seq ? { seq: r.seq, reason: r.reason!, pv: r.pv } : null,
  }));
  const plan = planWithPost(legacy, post, order);
  const stamps = stampsOf(
    plan.plan,
    new Map<string, FactStamp>([...by, ...postRows.map((r) => [r.id, r] as const)]),
  );
  await applyPlan(plan, seqOf, counts, {
    open: async (ids, seqs) => {
      const st = (i: string) => stamps.get(i)!;
      await sql`UPDATE claims c SET source_namespace = t.ns, external_id = t.ext, value_hash = t.vh, asserted_seq = t.seq::bigint,
          as_of = t.d::date, note = t.n, source_id = t.s::uuid
        FROM unnest(${ids}::uuid[], ${ids.map((i) => by.get(i)!.ns)}::text[], ${ids.map((i) => by.get(i)!.ext)}::text[],
          ${ids.map((i) => by.get(i)!.hash)}::text[], ${seqs}::text[], ${ids.map((i) => st(i).as_of)}::text[],
          ${ids.map((i) => st(i).note)}::text[], ${ids.map((i) => st(i).source_id)}::text[]) AS t(id, ns, ext, vh, seq, d, n, s)
        WHERE c.id = t.id`;
    },
    close: async (ids, seqs, versions, reasons) => {
      await sql`INSERT INTO claim_retractions (claim_id, retracted_seq, reason, pack_version_id)
        SELECT id, seq::bigint, reason, ver FROM unnest(${ids}::uuid[], ${seqs}::text[], ${reasons}::text[], ${versions}::uuid[]) AS t(id, seq, reason, ver)`;
    },
    repoint: async (dropped, keepers) => {
      await sql`UPDATE resolved r SET claim_id = t.k FROM unnest(${dropped}::uuid[], ${keepers}::uuid[]) AS t(d, k) WHERE r.claim_id = t.d`;
      await sql`UPDATE resolution_pins r SET claim_id = t.k FROM unnest(${dropped}::uuid[], ${keepers}::uuid[]) AS t(d, k) WHERE r.claim_id = t.d`;
      // Derivation edges survive the collapse: remapped onto the keeper, duplicates and self-edges skipped.
      await sql`INSERT INTO claim_derivations (parent_claim_id, child_claim_id)
        SELECT COALESCE(tp.k, d.parent_claim_id), COALESCE(tc.k, d.child_claim_id)
        FROM claim_derivations d
        LEFT JOIN unnest(${dropped}::uuid[], ${keepers}::uuid[]) AS tp(d, k) ON tp.d = d.parent_claim_id
        LEFT JOIN unnest(${dropped}::uuid[], ${keepers}::uuid[]) AS tc(d, k) ON tc.d = d.child_claim_id
        WHERE (tp.d IS NOT NULL OR tc.d IS NOT NULL)
          AND COALESCE(tp.k, d.parent_claim_id) <> COALESCE(tc.k, d.child_claim_id)
        ON CONFLICT DO NOTHING`;
    },
    remove: async (ids) => {
      await sql`DELETE FROM claims WHERE id = ANY(${ids}::uuid[])`;
    },
  });
}

async function backfillGeometry(
  sql: Sql,
  g: Group,
  order: string[],
  seqOf: SeqOf,
  remap: Record<string, string>,
  counts: TableCounts,
) {
  const rows = await sql<
    {
      id: string;
      version: string;
      entity: string;
      role: string;
      method: string;
      confidence: string;
      json: string;
      ns: string;
      ext: string;
      as_of: string | null;
      source_id: string | null;
    }[]
  >`
    SELECT x.id, x.pack_version_id AS version, x.entity_id AS entity, x.role, x.method, x.confidence,
      x.as_of::text AS as_of, x.source_id,
      ST_AsGeoJSON(x.geom, 15) AS json,
      COALESCE(s.key, 'pack:' || ${g.pack}) AS ns,
      CASE WHEN l.key IS NOT NULL THEN l.key || '/' || e.stable_key END AS ext
    FROM geometry_claims x
    JOIN entities e ON e.id = x.entity_id AND e.town_id = ${g.town_id}
    JOIN pack_versions v ON v.id = x.pack_version_id AND v.pack_id = ${g.pack_id}::uuid AND v.status <> 'revoked'
    LEFT JOIN sources s ON s.id = x.source_id
    LEFT JOIN LATERAL (SELECT min(l.key) AS key FROM layers l WHERE l.pack_version_id = x.pack_version_id
      AND l.entity_kind = e.kind AND l.source_id = x.source_id) l ON true
    WHERE x.asserted_seq IS NULL ORDER BY x.created_at, x.id`;
  counts.before += rows.length;
  const by = new Map(
    rows.map((r) => {
      const hash = canonicalGeomHash(JSON.parse(r.json) as GeoJsonGeometry);
      return [r.id, { ...r, hash, ns: remapNamespace(r.ns, remap) }] as const;
    }),
  );
  const legacy: LegacyRow[] = [...by.values()].map((r) => ({
    id: r.id,
    version: r.version,
    identity: geometryIdentity(r),
  }));
  const postRows = await sql<
    {
      id: string;
      version: string;
      entity: string;
      role: string;
      method: string;
      confidence: string;
      hash: string;
      ns: string;
      as_of: string | null;
      source_id: string | null;
      seq: string | null;
      reason: string | null;
      pv: string | null;
    }[]
  >`
    SELECT x.id, x.pack_version_id AS version, x.entity_id AS entity, x.role, x.method, x.confidence,
      x.canonical_geom_hash AS hash, x.source_namespace AS ns, x.as_of::text AS as_of, x.source_id,
      r.retracted_seq::text AS seq, r.reason, r.pack_version_id AS pv
    FROM geometry_claims x
    JOIN entities e ON e.id = x.entity_id AND e.town_id = ${g.town_id}
    JOIN pack_versions v ON v.id = x.pack_version_id AND v.pack_id = ${g.pack_id}::uuid AND v.status <> 'revoked'
    LEFT JOIN LATERAL (SELECT rr.retracted_seq, rr.reason, rr.pack_version_id FROM geometry_claim_retractions rr
      LEFT JOIN pack_versions rv ON rv.id = rr.pack_version_id
      WHERE rr.geometry_claim_id = x.id AND (rv.id IS NULL OR rv.status <> 'revoked')) r ON true
    WHERE x.asserted_seq IS NOT NULL`;
  const post: PostRow[] = postRows.map((r) => ({
    id: r.id,
    version: r.version,
    identity: geometryIdentity({ ...r, ns: remapNamespace(r.ns, remap) }),
    ret: r.seq ? { seq: r.seq, reason: r.reason!, pv: r.pv } : null,
  }));
  const plan = planWithPost(legacy, post, order);
  const stamps = stampsOf(
    plan.plan,
    new Map(
      [...[...by.values()], ...postRows].map(
        (r) => [r.id, { as_of: r.as_of, source_id: r.source_id, note: null }] as const,
      ),
    ),
  );
  await applyPlan(plan, seqOf, counts, {
    open: async (ids, seqs) => {
      const st = (i: string) => stamps.get(i)!;
      await sql`UPDATE geometry_claims x SET source_namespace = t.ns, external_id = t.ext, canonical_geom_hash = t.h, asserted_seq = t.seq::bigint,
          as_of = t.d::date, source_id = t.s::uuid
        FROM unnest(${ids}::uuid[], ${ids.map((i) => by.get(i)!.ns)}::text[], ${ids.map((i) => by.get(i)!.ext)}::text[],
          ${ids.map((i) => by.get(i)!.hash)}::text[], ${seqs}::text[], ${ids.map((i) => st(i).as_of)}::text[],
          ${ids.map((i) => st(i).source_id)}::text[]) AS t(id, ns, ext, h, seq, d, s)
        WHERE x.id = t.id`;
    },
    close: async (ids, seqs, versions, reasons) => {
      await sql`INSERT INTO geometry_claim_retractions (geometry_claim_id, retracted_seq, reason, pack_version_id)
        SELECT id, seq::bigint, reason, ver FROM unnest(${ids}::uuid[], ${seqs}::text[], ${reasons}::text[], ${versions}::uuid[]) AS t(id, seq, reason, ver)`;
    },
    repoint: async (dropped, keepers) => {
      await sql`UPDATE resolved_geometry r SET geometry_claim_id = t.k FROM unnest(${dropped}::uuid[], ${keepers}::uuid[]) AS t(d, k)
        WHERE r.geometry_claim_id = t.d`;
    },
    remove: async (ids) => {
      await sql`DELETE FROM geometry_claims WHERE id = ANY(${ids}::uuid[])`;
    },
  });
}

async function backfillLinks(sql: Sql, g: Group, order: string[], seqOf: SeqOf, counts: TableCounts) {
  const rows = await sql<
    {
      id: string;
      version: string;
      from: string;
      to: string;
      rel: string;
      method: string;
      as_of: string | null;
    }[]
  >`
    SELECT l.id, l.pack_version_id AS version, l.from_entity_id AS from, l.to_entity_id AS to, l.rel, l.method,
      l.as_of::text AS as_of
    FROM entity_links l
    JOIN entities e ON e.id = l.from_entity_id AND e.town_id = ${g.town_id}
    JOIN pack_versions v ON v.id = l.pack_version_id AND v.pack_id = ${g.pack_id}::uuid AND v.status <> 'revoked'
    WHERE l.asserted_seq IS NULL ORDER BY l.id`;
  counts.before += rows.length;
  const legacy: LegacyRow[] = rows.map((r) => ({ id: r.id, version: r.version, identity: linkIdentity(r) }));
  const postRows = await sql<
    {
      id: string;
      version: string;
      from: string;
      to: string;
      rel: string;
      method: string;
      as_of: string | null;
      seq: string | null;
      reason: string | null;
      pv: string | null;
    }[]
  >`
    SELECT l.id, l.pack_version_id AS version, l.from_entity_id AS from, l.to_entity_id AS to, l.rel, l.method,
      l.as_of::text AS as_of, r.retracted_seq::text AS seq, r.reason, r.pack_version_id AS pv
    FROM entity_links l
    JOIN entities e ON e.id = l.from_entity_id AND e.town_id = ${g.town_id}
    JOIN pack_versions v ON v.id = l.pack_version_id AND v.pack_id = ${g.pack_id}::uuid AND v.status <> 'revoked'
    LEFT JOIN LATERAL (SELECT rr.retracted_seq, rr.reason, rr.pack_version_id FROM entity_link_retractions rr
      LEFT JOIN pack_versions rv ON rv.id = rr.pack_version_id
      WHERE rr.entity_link_id = l.id AND (rv.id IS NULL OR rv.status <> 'revoked')) r ON true
    WHERE l.asserted_seq IS NOT NULL`;
  const post: PostRow[] = postRows.map((r) => ({
    id: r.id,
    version: r.version,
    identity: linkIdentity(r),
    ret: r.seq ? { seq: r.seq, reason: r.reason!, pv: r.pv } : null,
  }));
  const plan = planWithPost(legacy, post, order);
  const stamps = stampsOf(
    plan.plan,
    new Map(
      [...rows, ...postRows].map((r) => [r.id, { as_of: r.as_of, source_id: null, note: null }] as const),
    ),
  );
  await applyPlan(plan, seqOf, counts, {
    open: async (ids, seqs) => {
      await sql`UPDATE entity_links l SET asserted_seq = t.seq::bigint, as_of = t.d::date
        FROM unnest(${ids}::uuid[], ${seqs}::text[], ${ids.map((i) => stamps.get(i)!.as_of)}::text[]) AS t(id, seq, d)
        WHERE l.id = t.id`;
    },
    close: async (ids, seqs, versions, reasons) => {
      await sql`INSERT INTO entity_link_retractions (entity_link_id, retracted_seq, reason, pack_version_id)
        SELECT id, seq::bigint, reason, ver FROM unnest(${ids}::uuid[], ${seqs}::text[], ${reasons}::text[], ${versions}::uuid[]) AS t(id, seq, reason, ver)`;
    },
    repoint: async () => {},
    remove: async (ids) => {
      await sql`DELETE FROM entity_links WHERE id = ANY(${ids}::uuid[])`;
    },
  });
}

/** Run from the command line: connects, backfills, then vacuums so the freed space is reusable. */
export async function runBackfill(
  url: string,
  opts: BackfillOptions & { vacuumFull?: boolean },
): Promise<
  BackfillResult & {
    bytes_before: number;
    bytes_after: number;
    database_bytes_before: number;
    database_bytes_after: number;
  }
> {
  const sql = connect(url);
  const sizes = async () => {
    const [r] = await sql<{ history: string; db: string }[]>`SELECT
      (pg_total_relation_size('claims') + pg_total_relation_size('geometry_claims')
        + pg_total_relation_size('entity_links'))::text AS history,
      pg_database_size(current_database())::text AS db`;
    return { history: Number(r!.history), db: Number(r!.db) };
  };
  try {
    const before = await sizes();
    const result = await backfillIntervals(sql, opts);
    if (!opts.dryRun) {
      await sql.unsafe(`${opts.vacuumFull ? "VACUUM FULL" : "VACUUM"} ${BACKFILL_TABLES.join(", ")}`);
    }
    const after = await sizes();
    return {
      ...result,
      bytes_before: before.history,
      bytes_after: after.history,
      database_bytes_before: before.db,
      database_bytes_after: after.db,
    };
  } finally {
    await sql.end();
  }
}
