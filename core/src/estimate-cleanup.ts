// Cleanup of estimate rows nothing refers to. A sync that writes only changes leaves the old value
// behind each change, and the old fingerprint-named versions hold whole earlier sets. This removes:
//   - every claim of an estimates pack version that no town has active and no release names, and
//   - every estimate claim that a newer one (or a withdrawal) has replaced,
// except any claim the resolved table or a pin still points at. Nothing else is ever deleted.
// Only rows written without an interval (no asserted_seq) are ever touched: once the history backfill has
// folded estimates into intervals, a row left in an old version may be the one fact still standing.
import type { Sql } from "./db";

export interface CleanupResult {
  deleted: number;
  bytes_before: number;
  bytes_after: number;
}

const tableBytes = async (sql: Sql) => {
  const [r] = await sql<{ n: string }[]>`SELECT pg_total_relation_size('claims')::text AS n`;
  return Number(r!.n);
};

/**
 * The estimate claims nothing needs. `replacedOnly` leaves out the first kind (whole versions no town has
 * active and no release names), which is all the history backfill uses: it folds those versions instead.
 */
export function staleEstimates(tx: Sql, replacedOnly = false) {
  const wholeVersion = replacedOnly
    ? tx`false`
    : tx`(NOT EXISTS (SELECT 1 FROM town_packs tp WHERE tp.active_version_id = v.id)
            AND NOT EXISTS (SELECT 1 FROM release_packs rp WHERE rp.pack_version_id = v.id))`;
  return tx`
      SELECT c.id FROM claims c
      JOIN pack_versions v ON v.id = c.pack_version_id
      JOIN packs p ON p.id = v.pack_id AND p.name = 'core-estimates'
      WHERE c.asserted_seq IS NULL
        AND NOT EXISTS (SELECT 1 FROM resolved r WHERE r.claim_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM resolution_pins x WHERE x.claim_id = c.id)
        AND (
          ${wholeVersion}
          OR (c.value = 'null'::jsonb
            AND NOT EXISTS (SELECT 1 FROM claims o WHERE o.entity_id = c.entity_id AND o.key = c.key
              AND o.pack_version_id = c.pack_version_id AND (o.created_at, o.id) < (c.created_at, c.id)
              AND (EXISTS (SELECT 1 FROM resolved r2 WHERE r2.claim_id = o.id)
                OR EXISTS (SELECT 1 FROM resolution_pins x2 WHERE x2.claim_id = o.id))))
          OR EXISTS (SELECT 1 FROM claims n WHERE n.entity_id = c.entity_id AND n.key = c.key
            AND n.pack_version_id = c.pack_version_id AND (n.created_at, n.id) > (c.created_at, c.id))
        )`;
}

export async function cleanEstimates(sql: Sql, apply = true): Promise<CleanupResult> {
  const bytes_before = await tableBytes(sql);
  let deleted = 0;
  await sql.begin(async (txRaw) => {
    const tx = txRaw as unknown as Sql;
    await tx`SELECT set_config('opentown.estimate_cleanup', 'on', true)`;
    const stale = staleEstimates(tx);
    if (!apply) {
      const [n] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM (${stale}) s`;
      deleted = n!.n;
      return;
    }
    const gone = await tx`DELETE FROM claims WHERE id IN (${stale})`;
    deleted = gone.count;
  });
  // Freed space is reusable after a plain vacuum; the file shrinks only if the tail pages empty.
  if (apply && deleted) await sql`VACUUM claims`;
  return { deleted, bytes_before, bytes_after: await tableBytes(sql) };
}
