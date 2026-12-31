// The accounts to read: one per home in a building inside a published coverage area that says cards
// may be read for it (`read_cards: true`; a wider area never adds a home). Never the whole town. Each account becomes a point inside its
// building, which is how a card finds its building.

import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Sql } from "./db";
import { linkCounts } from "./db/intervals";

const CHECKOUT = join(import.meta.dir, "../..");

/**
 * The list shows which area a deployment publishes, so it never goes inside this public checkout:
 * the path is resolved (links followed, as far as it exists) and refused when it lands in the checkout.
 */
const present = (p: string) => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

/** Where a path really lands: links followed, a dangling link by what it points at. */
function landing(path: string, hops = 0): string {
  if (hops > 40) throw new Error("card-accounts: too many links in the output path");
  let existing = path;
  const rest: string[] = [];
  while (!present(existing) && dirname(existing) !== existing) {
    rest.unshift(basename(existing));
    existing = dirname(existing);
  }
  let real: string;
  try {
    real = realpathSync(existing);
  } catch {
    // A link whose target does not exist yet: follow it by hand.
    real = landing(resolve(dirname(existing), readlinkSync(existing)), hops + 1);
  }
  return join(real, ...rest);
}

export function assertOutsideCheckout(out: string, checkout: string = CHECKOUT): string {
  const target = resolve(out);
  const real = landing(target);
  const root = realpathSync(checkout);
  const rel = relative(root, real);
  const inside = rel === "" || !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
  if (inside)
    throw new Error(
      "card-accounts: the account list shows which area is published, so it is never written inside this repository; use a private pack folder outside it",
    );
  return target;
}

export interface AccountList {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    properties: { account: string };
    geometry: { type: "Point"; coordinates: [number, number] };
  }[];
}

export async function cardAccounts(sql: Sql, townId: string): Promise<AccountList> {
  // Only the town's active, non-revoked pack versions count, an account is read from the resolved
  // home record, an outbuilding never takes a house's card, and an account listed twice keeps its
  // largest footprint.
  const rows = await sql<{ account: string; lon: number; lat: number }[]>`
    SELECT DISTINCT ON (account) account, lon, lat FROM (
      SELECT r.value #>> '{}' AS account, ST_Area(rg.geom) AS area,
        ST_X(ST_PointOnSurface(rg.geom)) AS lon, ST_Y(ST_PointOnSurface(rg.geom)) AS lat
      FROM coverage_areas ca
      JOIN town_packs tpa ON tpa.town_id = ${townId} AND tpa.active_version_id = ca.pack_version_id AND tpa.enabled
      JOIN pack_versions va ON va.id = ca.pack_version_id AND va.status <> 'revoked'
      JOIN entities b ON b.town_id = ca.town_id AND b.kind = 'building'
      JOIN resolved_geometry rg ON rg.entity_id = b.id AND rg.role = 'footprint'
      JOIN entity_links l ON l.from_entity_id = b.id AND l.rel = 'has_record'
      JOIN pack_versions vl ON vl.id = l.pack_version_id AND vl.status <> 'revoked'
      JOIN town_packs tpl ON tpl.town_id = ${townId} AND tpl.pack_id = vl.pack_id AND tpl.enabled AND ${linkCounts(sql, "l", "tpl")}
      JOIN resolved r ON r.entity_id = l.to_entity_id AND r.key = 'home.card_account'
      LEFT JOIN resolved sk ON sk.entity_id = b.id AND sk.key = 'structure.kind'
      WHERE ca.town_id = ${townId} AND ca.published AND ca.area IS NOT NULL
        AND ca.selector ->> 'read_cards' = 'true'
        AND ST_Within(ST_PointOnSurface(rg.geom), ca.area)
        AND (sk.value IS NULL OR sk.value #>> '{}' <> 'outbuilding')
    ) t
    ORDER BY account, area DESC, lon, lat`;
  return {
    type: "FeatureCollection",
    features: rows
      .filter((r) => /^\d{1,12}$/.test(r.account))
      .map((r) => ({
        type: "Feature" as const,
        properties: { account: r.account },
        geometry: { type: "Point" as const, coordinates: [r.lon, r.lat] as [number, number] },
      })),
  };
}
