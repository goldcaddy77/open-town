// The accounts to read: one per home in a building inside a published coverage area. Cards are read
// for published areas only, never for the whole town. Each account becomes a point inside its
// building, which is how a card finds its building.
import type { Sql } from "./db";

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
      JOIN town_packs tpl ON tpl.town_id = ${townId} AND tpl.active_version_id = l.pack_version_id AND tpl.enabled
      JOIN pack_versions vl ON vl.id = l.pack_version_id AND vl.status <> 'revoked'
      JOIN resolved r ON r.entity_id = l.to_entity_id AND r.key = 'home.card_account'
      LEFT JOIN resolved sk ON sk.entity_id = b.id AND sk.key = 'structure.kind'
      WHERE ca.town_id = ${townId} AND ca.published AND ca.area IS NOT NULL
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
