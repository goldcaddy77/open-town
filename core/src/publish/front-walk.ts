// Which road each front walk leads to: for every walk end, the nearest shape of a kind within reach, with the
// stretch of it around the end. One statement for all the ends, through the geography index on resolved_geometry
// (`resolved_geometry_geog`): without the index each pair casts an outline to geography and a whole town does not
// finish in a minute.
import type { Sql } from "../db";
import { STREET_SEARCH_M } from "./street";

/** The statement itself, so a test can ask the database how it will run it. */
export function roadsNearWalkEndsQuery(
  sql: Sql,
  townId: string,
  entityKind: string,
  ends: readonly (readonly [number, number])[],
  stretchM: number,
) {
  return sql<{ id: string; zone: string }[]>`
    SELECT DISTINCT ON (ends.i) e.id::text AS id,
      ST_AsGeoJSON(ST_Buffer(ends.p::geography, ${stretchM})::geometry) AS zone
    FROM (SELECT t.i, ST_SetSRID(ST_MakePoint(t.lon, t.lat), 4326) AS p
      FROM unnest(${ends.map((x) => x[0])}::float8[], ${ends.map((x) => x[1])}::float8[])
        WITH ORDINALITY AS t(lon, lat, i)) ends
    JOIN resolved_geometry rg ON ST_DWithin(rg.geom::geography, ends.p::geography, ${STREET_SEARCH_M})
    JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind = ${entityKind}
    ORDER BY ends.i, ST_Distance(rg.geom::geography, ends.p::geography), e.stable_key`;
}

export async function roadsNearWalkEnds(
  sql: Sql,
  townId: string,
  entityKind: string,
  ends: readonly (readonly [number, number])[],
  stretchM: number,
): Promise<{ id: string; zone: string }[]> {
  return roadsNearWalkEndsQuery(sql, townId, entityKind, ends, stretchM);
}
