// The roads of the town on a grid by box. Rows arrive in whatever order the database gives, so the
// grid is filled in a fixed order: when two roads are equally near a pole or a door, the estimators
// take the first one they meet, and it must be the same one on every build.

import type { NearRoad } from "../estimators/entrances";
import { boxOf, Grid } from "./grid";

export interface RoadRow {
  id: string;
  stable_key: string;
  /** The entity kind: a stable key is only unique within one kind. */
  kind: string;
  /** The road's lines, in local metres. */
  lines: [number, number][][];
  surface_width_m: number | null;
  sidewalk_left_m: number | null;
  sidewalk_right_m: number | null;
}

export interface GridRoad {
  road: NearRoad;
  box: ReturnType<typeof boxOf>;
  /** The place in the fixed order: what `nearRoads` sorts by. */
  seq: number;
}

const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function buildRoadGrid(rows: RoadRow[]): Grid<GridRoad> {
  const grid = new Grid<GridRoad>(100);
  let seq = 0;
  const sorted = [...rows].sort(
    (a, b) => byCode(a.stable_key, b.stable_key) || byCode(a.kind, b.kind) || byCode(a.id, b.id),
  );
  for (const r of sorted)
    for (const line of r.lines) {
      const item: GridRoad = {
        road: {
          entity_id: r.id,
          line,
          surface_width_m: r.surface_width_m,
          sidewalk_left_m: r.sidewalk_left_m,
          sidewalk_right_m: r.sidewalk_right_m,
        },
        box: boxOf(line),
        seq: seq++,
      };
      grid.add(item, item.box);
    }
  return grid;
}

/** The roads within `padM` metres of a box, in the fixed order, whatever order the grid was filled in. */
export function nearRoads(grid: Grid<GridRoad>, box: ReturnType<typeof boxOf>, padM: number): NearRoad[] {
  return grid
    .near(box, padM)
    .sort((a, b) => a.seq - b.seq)
    .map((x) => x.road);
}
