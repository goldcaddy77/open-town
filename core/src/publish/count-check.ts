// The count check: for every kind a release draws, what the source holds, what was published, and the reason for
// each one that was not. The reasons add up to the gap, and anything with no reason is counted as unexplained so a
// release that loses things quietly shows it.
import type { Sql } from "../db";

export const GAP_REASONS = [
  "hidden",
  "duplicate",
  "in_road",
  "not_redistributable",
  "gone",
  "past_edge",
] as const;
export type GapReason = (typeof GAP_REASONS)[number];

/** One source entity as the check sees it. */
export interface SourceEntity {
  id: string;
  /** Hidden by a person's restriction. */
  hidden: boolean;
  /** Joined to another record that stands for it. */
  suppressed: boolean;
  /** Stood too far into a road to move, so it was left out. */
  leftOut: boolean;
  /** Its source may not be redistributed. */
  forbidden: boolean;
  /** A pack or a person says it is not there. */
  gone: boolean;
  /** Inside a published area. */
  inside: boolean;
}

export interface KindCount {
  layer: string;
  source: number;
  published: number;
  /** Published although outside every area, because a wire serves a house in one. Part of `published`. */
  keptForServiceDrop: number;
  gaps: Record<GapReason | "unexplained", number>;
}

/** The first reason an unpublished entity has, in the order the publisher applies them; null when none. */
export function gapReason(e: SourceEntity): GapReason | null {
  if (e.hidden) return "hidden";
  if (e.suppressed) return "duplicate";
  if (e.leftOut) return "in_road";
  if (e.forbidden) return "not_redistributable";
  if (e.gone) return "gone";
  if (!e.inside) return "past_edge";
  return null;
}

export function reconcileKind(
  layer: string,
  source: readonly SourceEntity[],
  published: ReadonlySet<string>,
): KindCount {
  const gaps = Object.fromEntries([...GAP_REASONS, "unexplained"].map((r) => [r, 0])) as KindCount["gaps"];
  let count = 0;
  let kept = 0;
  for (const e of source) {
    if (published.has(e.id)) {
      count++;
      if (!e.inside) kept++;
      continue;
    }
    gaps[gapReason(e) ?? "unexplained"]++;
  }
  return { layer, source: source.length, published: count, keptForServiceDrop: kept, gaps };
}

/** True when source = published + every gap, and nothing is unexplained. */
export const addsUp = (c: KindCount): boolean =>
  c.gaps.unexplained === 0 && c.source === c.published + GAP_REASONS.reduce((n, r) => n + c.gaps[r], 0);

export const describeCount = (c: KindCount): string =>
  `${c.layer}: source ${c.source}, published ${c.published}` +
  `${c.keptForServiceDrop ? ` (${c.keptForServiceDrop} kept from outside the area, for a wire or a street stretch that reaches in)` : ""}; not published: ` +
  ([...GAP_REASONS, "unexplained"] as const)
    .filter((r) => c.gaps[r])
    .map((r) => `${c.gaps[r]} ${r.replace(/_/g, " ")}`)
    .join(", ")
    .replace(/^$/, "none");

/**
 * Every entity of a kind with the facts the check needs, in one statement. One run per publish, a read of the
 * town's entities of that kind through the town and kind index, and a spatial test against the published areas.
 */
export async function sourceEntities(
  sql: Sql,
  townId: string,
  entityKind: string,
  geometryType: string,
  hidden: ReadonlySet<string>,
  forbiddenSources: ReadonlySet<string>,
  versionIds: readonly string[],
  /** A building is marked gone by its own key only; any other kind also by a joined duplicate. */
  isBuilding = false,
  /** A water outline is inside an area it touches, not only one that holds a point on it. */
  touching = false,
): Promise<SourceEntity[]> {
  const rows = await sql<
    {
      id: string;
      suppressed: boolean;
      flags: Record<string, unknown> | null;
      source_key: string | null;
      inside: boolean;
      gone: boolean;
    }[]
  >`
    WITH dup_gone AS (
      -- Survivors of a joined duplicate marked gone, found once through the town and kind index.
      SELECT DISTINCT d.suppressed_by AS id FROM entities d JOIN resolved r ON r.entity_id = d.id
      WHERE NOT ${isBuilding} AND d.town_id = ${townId} AND d.kind = ${entityKind} AND d.suppressed_by IS NOT NULL
        AND r.key = 'thing.present' AND r.value = 'false'::jsonb
        AND (r.source_key IS NULL OR r.source_key <> ALL(${[...forbiddenSources]}::text[])))
    SELECT DISTINCT ON (e.id) e.id::text AS id, e.suppressed_by IS NOT NULL AS suppressed, rg.flags, rg.source_key,
      EXISTS (SELECT 1 FROM coverage_areas ca WHERE ca.town_id = e.town_id AND ca.published AND ca.area IS NOT NULL
        AND ca.pack_version_id IN ${sql(versionIds)}
        AND CASE WHEN ${geometryType} = 'line'
          THEN ST_CoveredBy(rg.geom, ca.area)
            OR (ST_Intersects(rg.geom, ca.area) AND NOT ST_IsEmpty(ST_Intersection(rg.geom, ca.area))
              AND ST_Dimension(ST_Intersection(rg.geom, ca.area)) = 1)
          WHEN ${touching} THEN ST_Intersects(rg.geom, ca.area)
          ELSE ST_Within(ST_PointOnSurface(rg.geom), ca.area) END) AS inside,
      EXISTS (SELECT 1 FROM resolved r WHERE r.entity_id = e.id AND r.value = 'false'::jsonb
        AND r.key IN ('thing.present', 'building.standing'))
      OR dg.id IS NOT NULL AS gone
    FROM entities e JOIN resolved_geometry rg ON rg.entity_id = e.id
    LEFT JOIN dup_gone dg ON dg.id = e.id
    WHERE e.town_id = ${townId} AND e.kind = ${entityKind}
    ORDER BY e.id`;
  return rows.map((r) => ({
    id: r.id,
    hidden: hidden.has(r.id),
    suppressed: r.suppressed,
    leftOut: r.flags?.left_out === true || r.flags?.left_out === "true",
    forbidden: r.source_key !== null && forbiddenSources.has(r.source_key),
    gone: r.gone,
    inside: r.inside,
  }));
}
