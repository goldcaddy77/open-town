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
  const rows = await sql<{ account: string; lon: number; lat: number }[]>`
    SELECT DISTINCT c.value #>> '{}' AS account,
      ST_X(ST_PointOnSurface(rg.geom)) AS lon, ST_Y(ST_PointOnSurface(rg.geom)) AS lat
    FROM coverage_areas ca
    JOIN entities b ON b.town_id = ca.town_id AND b.kind = 'building'
    JOIN resolved_geometry rg ON rg.entity_id = b.id AND rg.role = 'footprint'
    JOIN entity_links l ON l.from_entity_id = b.id AND l.rel = 'has_record'
    JOIN claims c ON c.entity_id = l.to_entity_id AND c.key = 'home.card_account'
    WHERE ca.town_id = ${townId} AND ca.published AND ca.area IS NOT NULL
      AND ST_Within(ST_PointOnSurface(rg.geom), ca.area)
    ORDER BY account`;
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
