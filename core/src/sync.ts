// Sync: install every pack found in the pack directories, then ingest whatever each town has not
// ingested yet, then link. Idempotent: a second run with nothing changed does nothing.

import type { MarkedItem } from "./conflation/review";
import { HeldForReview, HeldSync } from "./conflation/store";
import type { Sql } from "./db";
import { ingestPackForTown, linkTown } from "./ingest";
import { attachWidePack, installPack } from "./install";
import { gatePacks, type HeldPack, type IncompleteCard } from "./pack-gate";
import { discoverPacks, installOrder, KIND_ORDER, type LoadedPack } from "./packs";
import { townSettings } from "./resolve";
import { RULE_DIFF_REVIEW_ID, ruleDiffReport, ruleDiffReviewed } from "./resolve/rule-diff";
import { publishedFilesOf } from "./terms";
import { closeFactsOfVersions, quietEvent, townsOfVersions } from "./withdraw";

export interface SyncResult {
  installed: string[];
  ingested: { town: string; pack: string; counts: Record<string, number> }[];
  links: number;
  /** Packs a town did not take this time: a version that would double what it already has. Nothing of them was written. */
  held: { town: string; pack: string; layer: string; minted: number; matched: number; message: string }[];
  /**
   * Loads that would close, replace or split a house, or move an id between trees or street things. Nothing of
   * them was written; each list is named by `reviewId`, and `sync --reviewed ID` loads the one a person has looked at.
   */
  heldForReview: {
    town: string;
    pack: string;
    layer: string;
    reviewId: string;
    items: MarkedItem[];
    message: string;
  }[];
  /** Packs not stored this time: a license asks for share-alike and the pack does not say it was reviewed. */
  heldForTerms: HeldPack[];
  /** Sources whose card is not full, listed. They load unless the source is new to a database that holds packs. */
  incompleteCards: IncompleteCard[];
  /** Sources whose terms now keep them off a public release, with every published file their facts are in. */
  withdrawn: { pack: string; source: string; reason: string; files: string[] }[];
}

export interface SyncOptions {
  /** Names of lists a person has looked at (`heldForReview[].reviewId`). */
  reviewed?: string[];
}

/**
 * The first release under the new evidence order: refused while any standing fact would switch, until a
 * person has looked at `opentown rule-diff` and a flag, a stored pack or a pack on disk names the list as
 * reviewed. The packs on disk count, so adding the setting to a pack and syncing is enough. Writes nothing.
 */
export async function refuseUnreviewedRuleDiff(
  sql: Sql,
  onDisk: LoadedPack[],
  reviewed: ReadonlySet<string>,
) {
  // Only packs the gate lets through count, and each names the list only for the towns it is attached to.
  const gate = await gatePacks(sql, installOrder(onDisk));
  const named = gate.packs.filter((p) => ruleDiffReviewed(p.manifest.settings ?? {}, reviewed));
  const namedFor = (town: string) => named.some((p) => packReaches(p, town, gate.packs));
  for (const t of await sql<{ id: string }[]>`SELECT id FROM towns ORDER BY id`) {
    if (namedFor(t.id) || ruleDiffReviewed(await townSettings(sql, t.id), reviewed)) continue;
    const switches = await ruleDiffReport(sql, t.id);
    if (switches.length)
      throw new Error(
        `town ${t.id}: ${switches.reduce((n, s) => n + s.count, 0)} standing facts would change under the new evidence order; ` +
          `read \`opentown rule-diff --town ${t.id}\`, then name "${RULE_DIFF_REVIEW_ID}" with --reviewed (it covers this one run) ` +
          `or in a pack's \`rule_diff.reviewed\` setting (the lasting one). Nothing was written.`,
      );
  }
  return gate;
}

/** True when a pack on disk is, or would be, attached to the town: its own town, an area of it, a wide pack, or an include. */
export function packReaches(p: LoadedPack, town: string, all: LoadedPack[]): boolean {
  const m = p.manifest;
  if (m.town?.id === town || m.town_id === town) return true;
  if (m.applies_to && (m.applies_to.towns === "*" || m.applies_to.towns.includes(town))) return true;
  return all.some(
    (o) => o.manifest.town?.id === town && o.manifest.town.includes.some((i) => i.pack === m.name),
  );
}

export async function syncPacks(
  sql: Sql,
  roots: string[],
  log: (m: string) => void = () => {},
  opts: SyncOptions = {},
): Promise<SyncResult> {
  const reviewed = new Set(opts.reviewed ?? []);
  const gate = await refuseUnreviewedRuleDiff(sql, discoverPacks(roots), reviewed);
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
        SELECT tp.town_id, tp.pack_id, tp.active_version_id FROM town_packs tp
        JOIN pack_versions v ON v.id = tp.active_version_id
        WHERE tp.enabled AND v.status <> 'revoked'`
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
  const heldForReview: SyncResult["heldForReview"] = [];
  let links = 0;
  const towns = await sql<{ id: string; town_pack: string }[]>`
    SELECT t.id, p.name AS town_pack FROM towns t JOIN pack_versions v ON v.id = t.town_pack_version_id
    JOIN packs p ON p.id = v.pack_id ORDER BY t.id`;
  for (const t of towns) {
    if (reviewed.size) await reactivateReviewed(sql, t.id, reviewed, storedVersionId);
    // A load held on an earlier sync is not tried again until its list is named: it is reported each time.
    for (const h of await pendingReviews(sql, t.id, reviewed, storedVersionId))
      heldForReview.push({ town: t.id, ...h });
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
          reviewed,
        });
      } catch (e) {
        if (!(e instanceof HeldSync)) throw e;
        if (e instanceof HeldForReview) {
          heldForReview.push({
            town: t.id,
            pack: a.name,
            layer: e.layer,
            reviewId: e.reviewId,
            items: e.items,
            message: e.message,
          });
          log(`${t.id} ${a.name}: ${e.message}`);
          await restoreHeld(sql, t.id, a.version_id, standing, e);
          continue;
        }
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
    heldForReview,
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
async function restoreHeld(
  sql: Sql,
  townId: string,
  heldId: string,
  standing: Map<string, string>,
  review?: HeldForReview,
) {
  const [v] = await sql<{ pack_id: string }[]>`SELECT pack_id FROM pack_versions WHERE id = ${heldId}`;
  const prev = v ? standing.get(`${townId}\u0000${v.pack_id}`) : undefined;
  if (!v || prev === heldId) return;
  await sql.begin(async (tx) => {
    // A load held for a look is remembered by the name of its list, so naming it later finds the version again.
    if (review)
      await tx`INSERT INTO ingest_runs (town_id, pack_version_id, counts)
        VALUES (${townId}, ${heldId}, ${tx.json({ held_for_review: storedHold(review) } as never)})
        ON CONFLICT (town_id, pack_version_id) DO UPDATE SET counts = EXCLUDED.counts WHERE ingest_runs.finished_at IS NULL`;
    // A pack new to the town has nothing to go back to: it stays off in this town until its list is named or it changes.
    if (prev)
      await tx`UPDATE town_packs SET active_version_id = ${prev} WHERE town_id = ${townId} AND pack_id = ${v.pack_id}
        AND active_version_id = ${heldId}`;
    else
      await tx`UPDATE town_packs SET enabled = false WHERE town_id = ${townId} AND pack_id = ${v.pack_id}
        AND active_version_id = ${heldId}`;
    const [still] =
      await tx`SELECT 1 FROM town_packs WHERE active_version_id = ${heldId} AND enabled LIMIT 1`;
    if (still) return;
    await tx`UPDATE pack_versions SET status = 'installed' WHERE id = ${heldId} AND status = 'active'`;
    if (prev)
      await tx`UPDATE pack_versions SET status = 'active' WHERE id = ${prev} AND status = 'installed'`;
  });
}

/** The loads held for a look whose version is still the one on disk and whose list has not been named. */
async function pendingReviews(
  sql: Sql,
  townId: string,
  reviewed: Set<string>,
  stored: Map<string, string>,
): Promise<Omit<SyncResult["heldForReview"][number], "town">[]> {
  const rows = await sql<
    {
      name: string;
      version_id: string;
      hold: { id: string; layer: string; message: string; items: MarkedItem[] };
    }[]
  >`SELECT p.name, v.id AS version_id, ir.counts -> 'held_for_review' AS hold FROM ingest_runs ir
    JOIN pack_versions v ON v.id = ir.pack_version_id AND v.status = 'installed'
    JOIN packs p ON p.id = v.pack_id
    WHERE ir.town_id = ${townId} AND ir.finished_at IS NULL AND ir.counts ? 'held_for_review'
    ORDER BY p.name`;
  return rows
    .filter((r) => stored.get(r.name) === r.version_id && !reviewed.has(r.hold.id))
    .map((r) => ({
      pack: r.name,
      layer: r.hold.layer,
      reviewId: r.hold.id,
      items: r.hold.items,
      message: r.hold.message,
    }));
}

/** How many of a held list is kept with the held version; the whole count is kept as well. */
const KEPT_ITEMS = 200;

/** What is kept of a load held for a look, so every later sync can report it again without trying the load. */
function storedHold(e: HeldForReview) {
  return {
    id: e.reviewId,
    layer: e.layer,
    message: e.message,
    total: e.items.length,
    items: e.items.slice(0, KEPT_ITEMS),
  };
}

/**
 * A version held for a look was put back; the person has looked and named its list, so it becomes the pack's
 * active version again and the next ingest tries it, with the list named as reviewed.
 */
async function reactivateReviewed(
  sql: Sql,
  townId: string,
  reviewed: Set<string>,
  stored: Map<string, string>,
) {
  const held = await sql<{ name: string; version_id: string; pack_id: string }[]>`
    SELECT p.name, v.id AS version_id, v.pack_id FROM ingest_runs ir
    JOIN pack_versions v ON v.id = ir.pack_version_id AND v.status = 'installed'
    JOIN packs p ON p.id = v.pack_id
    WHERE ir.town_id = ${townId} AND ir.finished_at IS NULL AND ir.counts -> 'held_for_review' ->> 'id' = ANY(${[...reviewed]}::text[])`;
  for (const h of held) {
    // Only the version on disk now: a pack changed since it was held is judged again as a new version.
    if (stored.get(h.name) !== h.version_id) continue;
    await sql.begin(async (tx) => {
      await tx`UPDATE pack_versions SET status = 'installed' WHERE pack_id = ${h.pack_id} AND status = 'active'`;
      await tx`UPDATE pack_versions SET status = 'active' WHERE id = ${h.version_id}`;
      await tx`UPDATE town_packs SET active_version_id = ${h.version_id}, enabled = true
        WHERE town_id = ${townId} AND pack_id = ${h.pack_id}`;
    });
  }
}

export interface RevokeResult {
  /** The version the pack stands on now, or null when it has none left. */
  fellBackTo: string | null;
  closed: { claims: number; outlines: number; links: number };
}

/**
 * Withdraws a pack version: its facts are closed and kept as history (nothing is deleted, and a home never is), and
 * the pack falls back to its newest earlier version. Refused when a later version of the pack has loaded: that
 * version states facts on top of this one's, and taking this one back would take them with it.
 */
export async function revokePackVersion(
  sql: Sql,
  name: string,
  version: string,
  reason: string,
): Promise<RevokeResult> {
  return sql.begin(async (t) => {
    const tx = t as unknown as Sql;
    const [v] = await tx<{ id: string; pack_id: string; status: string }[]>`
      SELECT v.id, v.pack_id, v.status FROM pack_versions v JOIN packs p ON p.id = v.pack_id
      WHERE p.name = ${name} AND v.version = ${version} FOR UPDATE OF v`;
    if (!v) throw new Error(`no pack version ${name}@${version}`);
    const later = await tx<{ version: string }[]>`
      SELECT DISTINCT w.version FROM pack_versions w JOIN pack_versions me ON me.id = ${v.id}
      JOIN ingest_runs ir ON ir.pack_version_id = w.id AND ir.finished_at IS NOT NULL
      WHERE w.pack_id = ${v.pack_id} AND w.id <> me.id AND w.status <> 'revoked' AND w.installed_at > me.installed_at
      ORDER BY w.version`;
    if (later.length)
      throw new Error(
        `cannot revoke ${name}@${version}: a later version has loaded (${later.map((l) => `${name}@${l.version}`).join(", ")}); revoke ${later.length > 1 ? "them" : "it"} first`,
      );
    const closed = { claims: 0, outlines: 0, links: 0 };
    if (v.status !== "revoked") {
      await tx`UPDATE pack_versions SET status = 'revoked', revoked_at = now(), revoked_reason = ${reason} WHERE id = ${v.id}`;
      for (const town of await townsOfVersions(tx, [v.id])) {
        const seq = await quietEvent(tx, town, `revoked ${name}@${version}`);
        const c = await closeFactsOfVersions(tx, town, [v.id], seq, `revoked: ${reason}`);
        closed.claims += c.claims;
        closed.outlines += c.outlines;
        closed.links += c.links;
      }
    }
    // Only a version that stood hands over to the one before it.
    let fellBackTo: string | null = null;
    const [prev] = await tx<{ id: string; version: string }[]>`
      SELECT w.id, w.version FROM pack_versions w JOIN pack_versions me ON me.id = ${v.id}
      WHERE w.pack_id = ${v.pack_id} AND w.status <> 'revoked' AND w.id <> me.id AND w.installed_at < me.installed_at
        AND EXISTS (SELECT 1 FROM ingest_runs ir WHERE ir.pack_version_id = w.id AND ir.finished_at IS NOT NULL)
      ORDER BY w.installed_at DESC LIMIT 1`;
    if (v.status === "active" || v.status === "revoked") {
      if (prev) {
        fellBackTo = prev.version;
        await tx`UPDATE pack_versions SET status = 'active' WHERE id = ${prev.id}`;
        await tx`UPDATE town_packs SET active_version_id = ${prev.id} WHERE pack_id = ${v.pack_id} AND active_version_id = ${v.id}`;
      } else await tx`UPDATE town_packs SET enabled = false WHERE pack_id = ${v.pack_id}`;
    }
    return { fellBackTo, closed };
  }) as Promise<RevokeResult>;
}
