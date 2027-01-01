// Taking data back: closing the facts of pack versions, removing a whole pack, and taking one record off a thing
// it was wrongly matched to. Nothing is ever deleted: facts are closed with a world event and a reason, so the
// town's past keeps them, and a home (an entity) is never removed.

import type { Sql } from "./db";
import { claimOpen, createWorldEvent, geometryOpen, linkOpen } from "./db/intervals";
import { SEEDER_DERIVED, SEEDER_ESTIMATES } from "./resolve/seeders";

/** What closing wrote. */
export interface Closed {
  claims: number;
  outlines: number;
  links: number;
}

/** A retraction that a withdrawn version wrote is ignored, so the fact is open again and a new retraction replaces it. */
const retractedByWithdrawn = (sql: Sql, table: string) => sql`EXISTS (SELECT 1 FROM pack_versions rv
  WHERE rv.id = ${sql(table)}.pack_version_id AND rv.status = 'revoked')`;

/** A retraction written here carries no pack version, so withdrawing the version it closes never reopens it. */
export async function closeFactsOfVersions(
  sql: Sql,
  townId: string,
  versionIds: string[],
  seq: string,
  reason: string,
): Promise<Closed> {
  if (!versionIds.length) return { claims: 0, outlines: 0, links: 0 };
  // A retraction a withdrawn version itself wrote is ignored once it is withdrawn: it is replaced here.
  const claims = await sql`INSERT INTO claim_retractions (claim_id, retracted_seq, reason, pack_version_id)
    SELECT c.id, ${seq}::bigint, ${reason}, NULL FROM claims c JOIN entities e ON e.id = c.entity_id
    WHERE e.town_id = ${townId} AND c.pack_version_id = ANY(${versionIds}::uuid[]) AND c.asserted_seq IS NOT NULL
    ON CONFLICT (claim_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
      pack_version_id = NULL
      WHERE claim_retractions.pack_version_id = ANY(${versionIds}::uuid[]) OR ${retractedByWithdrawn(sql, "claim_retractions")}`;
  const outlines =
    await sql`INSERT INTO geometry_claim_retractions (geometry_claim_id, retracted_seq, reason, pack_version_id)
    SELECT g.id, ${seq}::bigint, ${reason}, NULL FROM geometry_claims g JOIN entities e ON e.id = g.entity_id
    WHERE e.town_id = ${townId} AND g.pack_version_id = ANY(${versionIds}::uuid[]) AND g.asserted_seq IS NOT NULL
    ON CONFLICT (geometry_claim_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
      pack_version_id = NULL
      WHERE geometry_claim_retractions.pack_version_id = ANY(${versionIds}::uuid[]) OR ${retractedByWithdrawn(sql, "geometry_claim_retractions")}`;
  const links =
    await sql`INSERT INTO entity_link_retractions (entity_link_id, retracted_seq, reason, pack_version_id)
    SELECT l.id, ${seq}::bigint, ${reason}, NULL FROM entity_links l JOIN entities e ON e.id = l.from_entity_id
    WHERE e.town_id = ${townId} AND l.pack_version_id = ANY(${versionIds}::uuid[]) AND l.asserted_seq IS NOT NULL
    ON CONFLICT (entity_link_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
      pack_version_id = NULL
      WHERE entity_link_retractions.pack_version_id = ANY(${versionIds}::uuid[]) OR ${retractedByWithdrawn(sql, "entity_link_retractions")}`;
  return { claims: claims.count, outlines: outlines.count, links: links.count };
}

/** The towns a set of pack versions wrote to or stands in. */
export async function townsOfVersions(sql: Sql, versionIds: string[]): Promise<string[]> {
  const rows = await sql<{ town_id: string }[]>`
    SELECT town_id FROM ingest_runs WHERE pack_version_id = ANY(${versionIds}::uuid[])
    UNION SELECT town_id FROM town_packs WHERE active_version_id = ANY(${versionIds}::uuid[])
    ORDER BY 1`;
  return rows.map((r) => r.town_id);
}

/** A beat of the town's story that no published file shows: the record that a withdrawal happened. */
export const quietEvent = (sql: Sql, townId: string, title: string) =>
  createWorldEvent(sql, { townId, kind: "correction", title, visible: false });

// ---------------------------------------------------------------------------------------------
// remove-pack
// ---------------------------------------------------------------------------------------------

export interface Refusal {
  why: "foreign_facts" | "area" | "load_changed_things" | "town_pack";
  message: string;
  /** What blocks it, listed (at most `LISTED` of them). */
  items: string[];
}

export class RemoveRefused extends Error {
  constructor(
    readonly pack: string,
    readonly refusals: Refusal[],
  ) {
    super(
      `cannot remove ${pack}:\n${refusals.map((r) => `- ${r.message}${r.items.length ? `\n    ${r.items.join("\n    ")}` : ""}`).join("\n")}`,
    );
    this.name = "RemoveRefused";
  }
}

const LISTED = 50;

export interface RemoveResult {
  pack: string;
  versions: string[];
  closed: Closed;
  aliasesDetached: number;
}

/** What stands in the way of removing a pack, listed; empty when it can go. Reads only. */
export async function removalRefusals(sql: Sql, versionIds: string[]): Promise<Refusal[]> {
  const out: Refusal[] = [];
  // Things this pack made that another pack has facts on. A rare command: the pack's entities are found by a
  // read of the entities table, then each is checked through its (entity, key) and (entity, role) indexes.
  const foreign = await sql<{ label: string }[]>`
    WITH made AS (SELECT id, kind, stable_key FROM entities WHERE created_by_pack_version_id = ANY(${versionIds}::uuid[]))
    SELECT DISTINCT m.kind || ' ' || m.stable_key AS label FROM made m
    WHERE EXISTS (SELECT 1 FROM claims c JOIN pack_versions cv ON cv.id = c.pack_version_id AND cv.status <> 'revoked'
        JOIN packs cp ON cp.id = cv.pack_id AND cp.name NOT IN (${SEEDER_DERIVED}, ${SEEDER_ESTIMATES})
        WHERE c.entity_id = m.id AND c.pack_version_id <> ALL(${versionIds}::uuid[]) AND ${claimOpen(sql, "c")})
      OR EXISTS (SELECT 1 FROM geometry_claims g JOIN pack_versions gv ON gv.id = g.pack_version_id AND gv.status <> 'revoked'
        WHERE g.entity_id = m.id AND g.pack_version_id <> ALL(${versionIds}::uuid[]) AND ${geometryOpen(sql, "g")})
      OR EXISTS (SELECT 1 FROM entity_links l JOIN pack_versions lv ON lv.id = l.pack_version_id AND lv.status <> 'revoked'
        WHERE (l.from_entity_id = m.id OR l.to_entity_id = m.id) AND l.pack_version_id <> ALL(${versionIds}::uuid[]) AND ${linkOpen(sql, "l")})
    ORDER BY 1 LIMIT ${LISTED + 1}`;
  if (foreign.length)
    out.push({
      why: "foreign_facts",
      message: "another pack has facts on things this pack made",
      items: foreign.slice(0, LISTED).map((r) => r.label),
    });
  // An area cut from one of its layers.
  const areas = await sql<{ label: string }[]>`
    SELECT DISTINCT ca.town_id || ' ' || ca.slug AS label FROM coverage_areas ca
    JOIN pack_versions cav ON cav.id = ca.pack_version_id AND cav.status <> 'revoked'
    JOIN town_packs catp ON catp.town_id = ca.town_id AND catp.pack_id = cav.pack_id AND catp.enabled
      AND catp.active_version_id = cav.id
    WHERE ca.pack_version_id <> ALL(${versionIds}::uuid[])
      AND ca.town_id IN (SELECT town_id FROM town_packs WHERE active_version_id = ANY(${versionIds}::uuid[])
        UNION SELECT town_id FROM ingest_runs WHERE pack_version_id = ANY(${versionIds}::uuid[]))
      AND ca.selector ->> 'layer' IN (SELECT key FROM layers WHERE pack_version_id = ANY(${versionIds}::uuid[]))
    ORDER BY 1 LIMIT ${LISTED + 1}`;
  if (areas.length)
    out.push({
      why: "area",
      message: "an area is built from a layer of this pack",
      items: areas.slice(0, LISTED).map((r) => r.label),
    });
  // A load that closed or replaced a thing, or moved an id: written down when it happened. Loads from before
  // that was written down show as an edge between a thing of this pack and one of another.
  const noted = await sql<
    { title: string; extras: { conflation?: { layer: string; changed: unknown[] }[] } }[]
  >`
    SELECT title, era_extras AS extras FROM world_events
    WHERE pack_version_id = ANY(${versionIds}::uuid[]) AND era_extras ? 'conflation' ORDER BY seq`;
  const changed = noted.flatMap((n) =>
    (n.extras.conflation ?? [])
      .filter((c) => c.changed.length)
      .map((c) => `${n.title}, layer ${c.layer}: ${c.changed.length} things`),
  );
  const edges = await sql<{ label: string }[]>`
    WITH made AS (SELECT id FROM entities WHERE created_by_pack_version_id = ANY(${versionIds}::uuid[]))
    SELECT DISTINCT 'an edge ' || l.kind || ' between ' || l.from_entity_id || ' and ' || l.to_entity_id AS label
    FROM entity_lineage l
    WHERE l.kind <> 'part_of' AND (l.from_entity_id IN (SELECT id FROM made)) <> (l.to_entity_id IN (SELECT id FROM made))
    ORDER BY 1 LIMIT ${LISTED + 1}`;
  if (changed.length || edges.length)
    out.push({
      why: "load_changed_things",
      message: "a load of this pack closed or replaced a thing, or moved an id",
      items: [...changed, ...edges.map((e) => e.label)].slice(0, LISTED),
    });
  const towns = await sql<
    { id: string }[]
  >`SELECT id FROM towns WHERE town_pack_version_id = ANY(${versionIds}::uuid[])`;
  if (towns.length)
    out.push({
      why: "town_pack",
      message: "this is a town's own pack",
      items: towns.map((t) => t.id),
    });
  return out;
}

/**
 * Takes a whole pack out of every town it was loaded into, so each town ends as if it had never been loaded:
 * its facts are closed (kept as history), its world events are hidden from the time slider, its areas are
 * unlisted, its versions are withdrawn and the ids it wrote are detached, so a corrected copy loads again as new.
 * Refuses, with the list, when other data rests on it.
 */
export async function removePack(sql: Sql, name: string, reason: string): Promise<RemoveResult> {
  return sql.begin(async (t) => {
    const tx = t as unknown as Sql;
    const [p] = await tx<{ id: string }[]>`SELECT id FROM packs WHERE name = ${name} FOR UPDATE`;
    if (!p) throw new Error(`no pack ${name}`);
    const versions = await tx<{ id: string; version: string }[]>`
      SELECT id, version FROM pack_versions WHERE pack_id = ${p.id} ORDER BY installed_at`;
    const ids = versions.map((v) => v.id);
    const refusals = await removalRefusals(tx, ids);
    if (refusals.length) throw new RemoveRefused(name, refusals);
    const closed: Closed = { claims: 0, outlines: 0, links: 0 };
    for (const town of await townsOfVersions(tx, ids)) {
      const seq = await quietEvent(tx, town, `removed ${name}`);
      const c = await closeFactsOfVersions(tx, town, ids, seq, `removed: ${reason}`);
      closed.claims += c.claims;
      closed.outlines += c.outlines;
      closed.links += c.links;
    }
    const detached =
      await tx`UPDATE entity_aliases SET detached_at = now(), detach_reason = ${`pack removed: ${reason}`}
      WHERE pack_version_id = ANY(${ids}::uuid[]) AND detached_at IS NULL`;
    await tx`UPDATE world_events SET visible = false WHERE pack_version_id = ANY(${ids}::uuid[]) AND visible`;
    await tx`UPDATE coverage_areas SET published = false, listed = false, is_default = false, area = NULL
      WHERE pack_version_id = ANY(${ids}::uuid[])`;
    await tx`UPDATE pack_versions SET status = 'revoked', revoked_at = COALESCE(revoked_at, now()),
        revoked_reason = COALESCE(revoked_reason, ${`removed: ${reason}`})
      WHERE pack_id = ${p.id} AND status <> 'revoked'`;
    await tx`UPDATE town_packs SET enabled = false WHERE pack_id = ${p.id}`;
    return { pack: name, versions: versions.map((v) => v.version), closed, aliasesDetached: detached.count };
  }) as Promise<RemoveResult>;
}

// ---------------------------------------------------------------------------------------------
// detach
// ---------------------------------------------------------------------------------------------

/** What a hand-detached alias says in `detach_reason`, so the matcher never puts the record back on that thing. */
export const DETACH_BY_HAND = "by hand: ";

export interface DetachResult {
  entityId: string;
  pack: string;
  closed: Closed;
}

/**
 * Takes one record off the thing it was wrongly matched to: the alias is detached with the reason, the record's
 * facts on that thing are closed (kept as history), and the pack's load for the town is marked unfinished so the
 * next sync matches the record again, with that thing ruled out.
 */
export async function detachRecord(
  sql: Sql,
  args: { townId: string; source: string; record: string; reason: string },
): Promise<DetachResult> {
  return sql.begin(async (t) => {
    const tx = t as unknown as Sql;
    const [a] = await tx<{ id: string; entity_id: string; pack_id: string | null }[]>`
      SELECT a.id, a.entity_id, (SELECT pv.pack_id FROM pack_versions pv WHERE pv.id = a.pack_version_id) AS pack_id FROM entity_aliases a JOIN entities e ON e.id = a.entity_id
      WHERE e.town_id = ${args.townId} AND a.source_namespace = ${args.source} AND a.external_id = ${args.record}
        AND a.detached_at IS NULL
      ORDER BY a.created_at DESC LIMIT 1`;
    if (!a)
      throw new Error(
        `no record ${args.record} of source ${args.source} is matched to a thing in ${args.townId} (a record is written layer/id)`,
      );
    const seq = await quietEvent(tx, args.townId, `detached ${args.source} ${args.record}`);
    const why = `detached: ${args.reason}`;
    await tx`UPDATE entity_aliases SET detached_at = now(), detach_reason = ${DETACH_BY_HAND + args.reason} WHERE id = ${a.id}`;
    const claims = await tx`INSERT INTO claim_retractions (claim_id, retracted_seq, reason, pack_version_id)
      SELECT c.id, ${seq}::bigint, ${why}, NULL FROM claims c
      WHERE c.entity_id = ${a.entity_id}::uuid AND c.source_namespace = ${args.source} AND c.external_id = ${args.record}
        AND c.asserted_seq IS NOT NULL AND ${claimOpen(tx, "c")}
      ON CONFLICT (claim_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
        pack_version_id = NULL WHERE ${retractedByWithdrawn(tx, "claim_retractions")}`;
    const outlines =
      await tx`INSERT INTO geometry_claim_retractions (geometry_claim_id, retracted_seq, reason, pack_version_id)
      SELECT g.id, ${seq}::bigint, ${why}, NULL FROM geometry_claims g
      WHERE g.entity_id = ${a.entity_id}::uuid AND g.source_namespace = ${args.source} AND g.external_id = ${args.record}
        AND g.asserted_seq IS NOT NULL AND ${geometryOpen(tx, "g")}
      ON CONFLICT (geometry_claim_id) DO UPDATE SET retracted_seq = EXCLUDED.retracted_seq, reason = EXCLUDED.reason,
        pack_version_id = NULL WHERE ${retractedByWithdrawn(tx, "geometry_claim_retractions")}`;
    // The load that holds the record is the active version of the pack that wrote the alias; an alias from before
    // versions were recorded names only the source, so the pack whose source this is.
    const [run] = await tx<{ pack: string; version_id: string }[]>`
      UPDATE ingest_runs ir SET finished_at = NULL
      FROM pack_versions v JOIN packs p ON p.id = v.pack_id
      WHERE ir.town_id = ${args.townId} AND ir.pack_version_id = v.id AND ir.finished_at IS NOT NULL
        AND v.id IN (SELECT tp.active_version_id FROM town_packs tp WHERE tp.town_id = ${args.townId})
        AND (v.pack_id = ${a.pack_id}::uuid
          OR (${a.pack_id}::uuid IS NULL
            AND EXISTS (SELECT 1 FROM sources s WHERE s.pack_version_id = v.id AND s.key = ${args.source})))
      RETURNING p.name AS pack, v.id AS version_id`;
    return {
      entityId: a.entity_id,
      pack: run?.pack ?? "",
      closed: { claims: claims.count, outlines: outlines.count, links: 0 },
    };
  }) as Promise<DetachResult>;
}
