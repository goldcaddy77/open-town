// `opentown restore-dates --from BACKUP_URL`: the backfill used to fold a run of repeated claims into its
// earliest row and drop the date, source and note of the others. This reads the same runs in a backup taken
// before the backfill, works out what each run's one row should carry (the newest date, the newest source
// and note: `foldedStamp`) and writes it onto the surviving row. It never lowers a date; a source or note
// the row has is kept only when no folded row held a newer one.
//
// A date that is only the source's edit day (the layer states no date of its own) is not the day the fact
// was true: it is counted and left blank. The `claims_append_only` guard refuses every update, so it is
// lifted inside this transaction and put back before the commit; a rollback restores it too.
import { claimIdentity, type Group, legacyGroups, remapNamespace } from "./backfill";
import type { Sql } from "./db";
import { type FactStamp, foldedStamp, type LegacyRow, planIntervals } from "./db/intervals";
import { isSeederPack, SEEDER_ESTIMATES } from "./resolve/seeders";

export interface RestoreDatesOptions {
  remap?: Record<string, string>;
  /** Plan and report, then roll back. */
  dryRun?: boolean;
  /** Called inside the transaction once the rows are written; a throw rolls everything back. */
  log?: (m: string) => void;
}

export interface RestoreDatesResult {
  /** Runs in the backup that held more than one row. */
  runs: number;
  /** Rows whose date, source or note was written. */
  restored: number;
  /** Rows in the folded runs whose date is only the source's edit day, left blank (a surviving fact repeated in three versions counts three). */
  editDayOnly: number;
  dryRun: boolean;
}

class DryRun extends Error {}

interface BackupRow extends FactStamp {
  id: string;
  version: string;
  identity: string;
  edit_only: boolean;
}

/** Every legacy claim of one town and pack in the backup, with its stamp and whether its date is an edit day. */
async function backupClaims(backup: Sql, g: Group, remap: Record<string, string>): Promise<BackupRow[]> {
  const seeder = isSeederPack(g.pack);
  const rows = await backup<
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
      edit_only: boolean;
    }[]
  >`
    SELECT c.id, c.pack_version_id AS version, c.entity_id AS entity, c.key, c.method, c.confidence,
      opentown_value_hash(c.value) AS hash, c.asserted_absent AS absent,
      c.as_of::text AS as_of, c.note, c.source_id,
      CASE WHEN ${seeder}::boolean THEN 'resolve' ELSE COALESCE(s.key, 'pack:' || ${g.pack}) END AS ns,
      (l.key IS NOT NULL AND COALESCE(lm.fixed, 'source_edit_date') = 'source_edit_date') AS edit_only
    FROM claims c
    JOIN entities e ON e.id = c.entity_id AND e.town_id = ${g.town_id}
    JOIN pack_versions v ON v.id = c.pack_version_id AND v.pack_id = ${g.pack_id}::uuid AND v.status <> 'revoked'
    LEFT JOIN sources s ON s.id = c.source_id
    -- A derived claim copies its source from the claim it came from, so its layer is the one of the source's own
    -- pack version (of any kind of entity); a claim a layer wrote itself matches its own kind.
    LEFT JOIN pack_versions sv ON sv.id = s.pack_version_id
    LEFT JOIN LATERAL (SELECT min(l.key) AS key FROM layers l WHERE l.pack_version_id = s.pack_version_id
      AND (s.pack_version_id <> c.pack_version_id OR l.entity_kind = e.kind) AND l.source_id = c.source_id) l ON true
    LEFT JOIN LATERAL (SELECT x.layer->>'geometry_as_of' AS fixed
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(sv.manifest->'layers') = 'array' THEN sv.manifest->'layers' ELSE '[]'::jsonb END)
        AS x(layer) WHERE x.layer->>'key' = l.key LIMIT 1) lm ON true
    WHERE c.asserted_seq IS NULL
      -- An estimate stands for its version only while no newer row of the version replaces or withdraws it.
      AND (${g.pack}::text <> ${SEEDER_ESTIMATES}::text OR (c.value <> 'null'::jsonb AND NOT EXISTS (
        SELECT 1 FROM claims n WHERE n.entity_id = c.entity_id AND n.key = c.key
          AND n.pack_version_id = c.pack_version_id AND (n.created_at, n.id) > (c.created_at, c.id))))
    ORDER BY c.created_at, c.id`;
  return rows.map((r) => ({
    id: r.id,
    version: r.version,
    identity: claimIdentity({ ...r, ns: remapNamespace(r.ns, remap) }),
    as_of: r.edit_only ? null : r.as_of,
    note: r.note,
    source_id: r.source_id,
    edit_only: r.edit_only && r.as_of !== null,
  }));
}

export async function restoreDates(
  sql: Sql,
  backup: Sql,
  opts: RestoreDatesOptions = {},
): Promise<RestoreDatesResult> {
  const remap = opts.remap ?? {};
  const result: RestoreDatesResult = { runs: 0, restored: 0, editDayOnly: 0, dryRun: !!opts.dryRun };
  // What each surviving row should carry, read from the backup first so the live transaction stays short.
  const stamps: { id: string; stamp: FactStamp }[] = [];
  for (const g of await legacyGroups(backup)) {
    const rows = await backupClaims(backup, g, remap);
    const byId = new Map(rows.map((r) => [r.id, r] as const));
    const legacy: LegacyRow[] = rows.map((r) => ({ id: r.id, version: r.version, identity: r.identity }));
    const plan = planIntervals(
      legacy,
      g.versions.map((v) => v.id),
    );
    const runs = new Map<string, BackupRow[]>();
    for (const k of plan.keep) runs.set(k.id, [byId.get(k.id)!]);
    for (const d of plan.drop) runs.get(d.keeper)?.push(byId.get(d.id)!);
    for (const [id, members] of runs) {
      if (members.length < 2) continue;
      result.runs++;
      result.editDayOnly += members.filter((m) => m.edit_only).length;
      stamps.push({ id, stamp: foldedStamp(members) });
    }
  }
  try {
    await sql.begin(async (txRaw) => {
      const tx = txRaw as unknown as Sql;
      await tx`SELECT pg_advisory_xact_lock(hashtext('opentown_restore_dates'))`;
      await tx.unsafe("ALTER TABLE claims DISABLE TRIGGER claims_append_only");
      for (let i = 0; i < stamps.length; i += 5000) {
        const b = stamps.slice(i, i + 5000);
        const done = await tx`UPDATE claims c SET as_of = GREATEST(c.as_of, t.d::date),
            note = COALESCE(t.n, c.note), source_id = COALESCE(s.id, c.source_id)
          FROM unnest(${b.map((x) => x.id)}::uuid[], ${b.map((x) => x.stamp.as_of)}::text[],
            ${b.map((x) => x.stamp.note)}::text[], ${b.map((x) => x.stamp.source_id)}::text[]) AS t(id, d, n, s0)
          LEFT JOIN sources s ON s.id = t.s0::uuid
          WHERE c.id = t.id::uuid
            AND (c.as_of IS DISTINCT FROM GREATEST(c.as_of, t.d::date)
              OR c.note IS DISTINCT FROM COALESCE(t.n, c.note)
              OR c.source_id IS DISTINCT FROM COALESCE(s.id, c.source_id))
          RETURNING c.id`;
        result.restored += done.length;
      }
      opts.log?.(`${result.restored} row(s) restored`);
      await tx.unsafe("ALTER TABLE claims ENABLE TRIGGER claims_append_only");
      if (opts.dryRun) throw new DryRun();
    });
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
  }
  return result;
}
