// Sync: install every pack found in the pack directories, then ingest whatever each town has not
// ingested yet, then link. Idempotent: a second run with nothing changed does nothing.

import { HeldSync } from "./conflation/store";
import type { Sql } from "./db";
import { ingestPackForTown, linkTown } from "./ingest";
import { attachWidePack, installPack } from "./install";
import { gatePacks, type HeldPack, type IncompleteCard } from "./pack-gate";
import { discoverPacks, installOrder, KIND_ORDER, type LoadedPack } from "./packs";
import { publishedFilesOf } from "./terms";

export interface SyncResult {
  installed: string[];
  ingested: { town: string; pack: string; counts: Record<string, number> }[];
  links: number;
  /** Packs a town did not take this time: a version that would double what it already has. Nothing of them was written. */
  held: { town: string; pack: string; layer: string; minted: number; matched: number; message: string }[];
  /** Packs not stored this time: a license asks for share-alike and the pack does not say it was reviewed. */
  heldForTerms: HeldPack[];
  /** Sources whose card is not full, listed. They load unless the source is new to a database that holds packs. */
  incompleteCards: IncompleteCard[];
  /** Sources whose terms now keep them off a public release, with every published file their facts are in. */
  withdrawn: { pack: string; source: string; reason: string; files: string[] }[];
}

export async function syncPacks(
  sql: Sql,
  roots: string[],
  log: (m: string) => void = () => {},
): Promise<SyncResult> {
  const gate = await gatePacks(sql, installOrder(discoverPacks(roots)));
  const packs = gate.packs;
  for (const h of gate.held) log(`held ${h.pack}: ${h.reason}`);
  for (const c of gate.incomplete) log(`card of ${c.pack}/${c.source} is not full: ${c.gaps.join("; ")}`);
  const byName = new Map<string, LoadedPack>(packs.map((p) => [p.manifest.name, p]));
  const installed: string[] = [];
  // The exact version row each pack on disk was stored as, so a town's active row is matched by id.
  const storedVersionId = new Map<string, string>();
  // What each town stood on before this run, so a version that is held can be put back.
  const standing = new Map(
    (
      await sql<{ town_id: string; pack_id: string; active_version_id: string }[]>`
        SELECT town_id, pack_id, active_version_id FROM town_packs`
    ).map((r) => [`${r.town_id}\u0000${r.pack_id}`, r.active_version_id]),
  );
  for (const p of packs) {
    const r = await installPack(sql, p);
    storedVersionId.set(p.manifest.name, r.versionId);
    if (r.created) {
      installed.push(`${p.manifest.name}@${r.version}`);
      log(`installed ${p.manifest.name}@${r.version}`);
    }
    if (p.manifest.applies_to) await attachWidePack(sql, r, p.manifest);
  }
  const withdrawn: SyncResult["withdrawn"] = [];
  for (const c of gate.changed) {
    const files = await publishedFilesOf(sql, c.pack, c.source);
    withdrawn.push({ ...c, files });
    log(
      `${c.pack}/${c.source} leaves the public site: ${c.reason}; the private record is kept; published in ${files.length} file(s)${files.length ? `: ${files.join(", ")}` : ""}`,
    );
  }
  const ingested: SyncResult["ingested"] = [];
  const held: SyncResult["held"] = [];
  let links = 0;
  const towns = await sql<{ id: string; town_pack: string }[]>`
    SELECT t.id, p.name AS town_pack FROM towns t JOIN pack_versions v ON v.id = t.town_pack_version_id
    JOIN packs p ON p.id = v.pack_id ORDER BY t.id`;
  for (const t of towns) {
    const attached = await sql<{ name: string; kind: string; version_id: string; version: string }[]>`
      SELECT p.name, p.kind, v.id AS version_id, v.version FROM town_packs tp JOIN packs p ON p.id = tp.pack_id
      JOIN pack_versions v ON v.id = tp.active_version_id
      WHERE tp.town_id = ${t.id} AND tp.enabled AND v.status = 'active'`;
    // The town's own pack first (it sets the boundary every layer is clipped to), then by kind in
    // install order, so corrections and contributions always find the entities they name.
    attached.sort(
      (a, b) =>
        Number(b.name === t.town_pack) - Number(a.name === t.town_pack) ||
        (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) ||
        a.name.localeCompare(b.name),
    );
    for (const a of attached) {
      const p = byName.get(a.name);
      if (!p) continue;
      if (storedVersionId.get(a.name) !== a.version_id) continue;
      let counts: Record<string, number>;
      try {
        counts = await ingestPackForTown({
          sql,
          townId: t.id,
          versionId: a.version_id,
          manifest: p.manifest,
          packDir: p.dir,
          log: (m) => log(`${t.id} ${a.name}: ${m}`),
        });
      } catch (e) {
        if (!(e instanceof HeldSync)) throw e;
        held.push({
          town: t.id,
          pack: a.name,
          layer: e.layer,
          minted: e.minted,
          matched: e.matched,
          message: e.message,
        });
        log(`${t.id} ${a.name}: ${e.message}`);
        await restoreHeld(sql, t.id, a.version_id, standing);
        continue;
      }
      if (Object.keys(counts).length) ingested.push({ town: t.id, pack: a.name, counts });
    }
    // Fresh rows leave the planner blind; without this the link join on a new database picks a
    // plan that takes minutes instead of a fraction of a second.
    if (ingested.some((i) => i.town === t.id))
      await sql`ANALYZE claims, entities, entity_links, geometry_claims, claim_retractions,
        geometry_claim_retractions, entity_link_retractions`;
    links += await linkTown(sql, t.id);
  }
  return {
    installed,
    ingested,
    links,
    held,
    heldForTerms: gate.held,
    incompleteCards: gate.incomplete,
    withdrawn,
  };
}

/**
 * A held version was installed and made active before it was ingested; ingest wrote nothing, so the town
 * goes back to the version it stood on. The held version stops being the pack's active one once no town
 * is left on it, and stays installed, so the next sync does not pick it up again.
 */
async function restoreHeld(sql: Sql, townId: string, heldId: string, standing: Map<string, string>) {
  const [v] = await sql<{ pack_id: string }[]>`SELECT pack_id FROM pack_versions WHERE id = ${heldId}`;
  const prev = v ? standing.get(`${townId}\u0000${v.pack_id}`) : undefined;
  if (!v || !prev || prev === heldId) return;
  await sql.begin(async (tx) => {
    await tx`UPDATE town_packs SET active_version_id = ${prev} WHERE town_id = ${townId} AND pack_id = ${v.pack_id}
      AND active_version_id = ${heldId}`;
    const [still] = await tx`SELECT 1 FROM town_packs WHERE active_version_id = ${heldId} LIMIT 1`;
    if (still) return;
    await tx`UPDATE pack_versions SET status = 'installed' WHERE id = ${heldId} AND status = 'active'`;
    await tx`UPDATE pack_versions SET status = 'active' WHERE id = ${prev} AND status = 'installed'`;
  });
}

/** Withdraws a pack version: its claims stop counting, and the pack falls back to its newest earlier version. */
export async function revokePackVersion(
  sql: Sql,
  name: string,
  version: string,
  reason: string,
): Promise<void> {
  await sql.begin(async (tx) => {
    const [v] = await tx`SELECT v.id, v.pack_id FROM pack_versions v JOIN packs p ON p.id = v.pack_id
      WHERE p.name = ${name} AND v.version = ${version}`;
    if (!v) throw new Error(`no pack version ${name}@${version}`);
    await tx`UPDATE pack_versions SET status = 'revoked', revoked_at = now(), revoked_reason = ${reason} WHERE id = ${v.id}`;
    const [prev] = await tx`SELECT id FROM pack_versions WHERE pack_id = ${v.pack_id} AND status <> 'revoked'
      ORDER BY installed_at DESC LIMIT 1`;
    if (prev) {
      await tx`UPDATE pack_versions SET status = 'active' WHERE id = ${prev.id}`;
      await tx`UPDATE town_packs SET active_version_id = ${prev.id} WHERE pack_id = ${v.pack_id}`;
    } else await tx`UPDATE town_packs SET enabled = false WHERE pack_id = ${v.pack_id}`;
  });
}
