// The outline of a coverage area: the buffered union of the entities its selector picks. Publish and
// resolve both cut it with this one function, so they cannot disagree about where an area ends.
import type { Where } from "@opentown/contracts";
import type { Sql } from "./db";
import { matchesWhere } from "./ingest";

export interface AreaRow {
  id: string;
  slug: string;
  selector: unknown;
}

export interface AreaOutline {
  area: string;
  w: number;
  s: number;
  e: number;
  n: number;
  chosen: string[];
}

/** Entities of a kind with their resolved values, read from the resolved table. */
export async function resolvedCandidates(
  sql: Sql,
  townId: string,
  kind: string,
): Promise<{ id: string; vals: Record<string, unknown> }[]> {
  return sql<{ id: string; vals: Record<string, unknown> }[]>`
    SELECT e.id, COALESCE(jsonb_object_agg(r.key, r.value) FILTER (WHERE r.key IS NOT NULL), '{}') AS vals
    FROM entities e LEFT JOIN resolved r ON r.entity_id = e.id
    WHERE e.town_id = ${townId} AND e.kind = ${kind} GROUP BY e.id`;
}

/** Whether an area's outline depends on the entities its selector picks: the town's own boundary does not. */
export const picksEntities = (selector: unknown): boolean =>
  (selector as { edge?: string }).edge !== "town_line";

/**
 * Cut one area from its selector and store the outline. Returns null when the selector matches
 * nothing (the caller decides whether that is an error).
 */
export async function cutArea(
  sql: Sql,
  area: AreaRow,
  candidates: { id: string; vals: Record<string, unknown> }[],
): Promise<AreaOutline | null> {
  const sel = area.selector as { where: Where; buffer_m: number; edge?: "buffer" | "town_line" };
  const townLine = sel.edge === "town_line";
  const chosen = townLine ? [] : candidates.filter((c) => matchesWhere(c.vals, sel.where)).map((c) => c.id);
  if (!townLine && !chosen.length) {
    await sql`UPDATE coverage_areas SET area = NULL WHERE id = ${area.id}`;
    return null;
  }
  // A town-line area is the town's own boundary, so nothing at the edge is cut off by a buffer.
  const [geo] = await sql<AreaOutline[]>`
    WITH u AS (
      ${
        townLine
          ? sql`SELECT t.boundary AS g FROM coverage_areas ca JOIN towns t ON t.id = ca.town_id WHERE ca.id = ${area.id}`
          : sql`SELECT ST_Union(ST_Buffer(rg.geom::geography, ${sel.buffer_m})::geometry) AS g
              FROM resolved_geometry rg WHERE rg.entity_id IN ${sql(chosen)}`
      }
    )
    SELECT ST_AsGeoJSON(g) AS area, ST_XMin(g) AS w, ST_YMin(g) AS s, ST_XMax(g) AS e, ST_YMax(g) AS n FROM u`;
  if (!geo?.area) {
    await sql`UPDATE coverage_areas SET area = NULL WHERE id = ${area.id}`;
    return null;
  }
  await sql`UPDATE coverage_areas SET area = ST_SetSRID(ST_GeomFromGeoJSON(${geo.area}), 4326) WHERE id = ${area.id}`;
  return { ...geo, chosen };
}
