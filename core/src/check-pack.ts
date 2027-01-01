// `opentown check-pack DIR --town ID`: what loading a pack folder into a town would do, without keeping any of it.
// The whole load runs inside a transaction that is rolled back, so what is shown is what `sync` would meet: per
// layer and key, how the source differs from the standing facts that are as strong as it or stronger (the middle
// difference for numbers, the share that disagree for words), and every reason `sync` would hold it.

import { HeldForReview, HeldSync } from "./conflation/store";
import type { Sql } from "./db";
import { type Drift, formatDrift } from "./drift";
import { ingestInTransaction } from "./ingest";
import { installPackInTx } from "./install";
import { discoverPacks } from "./packs";

export interface CheckPackResult {
  pack: string;
  version: string;
  town: string;
  layers: { layer: string; drift: Drift[]; breaches: string[] }[];
  /** Why `sync` would hold the pack, in words; empty when it would load. */
  held: string[];
  /** For a load held for a look: the name of the list, to give to `sync --reviewed`. */
  reviewId?: string;
}

class RolledBack extends Error {}

export async function checkPack(
  sql: Sql,
  dir: string,
  townId: string,
  log: (m: string) => void = () => {},
): Promise<CheckPackResult> {
  const [pack, ...more] = discoverPacks([dir]);
  if (!pack || more.length) throw new Error(`${dir} must hold exactly one pack`);
  const [town] = await sql<{ id: string }[]>`SELECT id FROM towns WHERE id = ${townId} OR slug = ${townId}`;
  if (!town) throw new Error(`no town ${townId}`);
  const result: CheckPackResult = {
    pack: pack.manifest.name,
    version: pack.manifest.version,
    town: town.id,
    layers: [],
    held: [],
  };
  try {
    await sql.begin(async (t) => {
      const tx = t as unknown as Sql;
      const r = await installPackInTx(tx, pack);
      result.version = r.version;
      await tx`INSERT INTO town_packs (town_id, pack_id, active_version_id, precedence)
        VALUES (${town.id}, ${r.packId}, ${r.versionId}, ${pack.manifest.precedence})
        ON CONFLICT (town_id, pack_id) DO UPDATE SET active_version_id = EXCLUDED.active_version_id, enabled = true`;
      // A version that already loaded is loaded again for the check; none of it is kept.
      await tx`UPDATE ingest_runs SET finished_at = NULL WHERE town_id = ${town.id} AND pack_version_id = ${r.versionId}`;
      try {
        await ingestInTransaction({
          sql: tx,
          townId: town.id,
          versionId: r.versionId,
          manifest: pack.manifest,
          packDir: pack.dir,
          log,
          onDrift: (layer, drift, breaches) => result.layers.push({ layer, drift, breaches }),
        });
      } catch (e) {
        if (!(e instanceof HeldSync)) throw e;
        result.held.push(e.message);
        if (e instanceof HeldForReview) result.reviewId = e.reviewId;
      }
      for (const l of result.layers) for (const b of l.breaches) result.held.push(`layer ${l.layer}: ${b}`);
      throw new RolledBack();
    });
  } catch (e) {
    if (!(e instanceof RolledBack)) throw e;
  }
  return result;
}

export function formatCheckPack(r: CheckPackResult): string {
  const head = `${r.pack}@${r.version} in ${r.town}\n`;
  const layers = r.layers.map((l) => formatDrift(l.layer, l.drift)).join("");
  const held = r.held.length
    ? `sync would hold it:\n${r.held.map((h) => `  ${h}`).join("\n")}\n${r.reviewId ? `after looking at the list, load it with: opentown sync --reviewed ${r.reviewId}\n` : ""}`
    : "sync would load it\n";
  return head + layers + held;
}
