// An invented pack of two roads past the invented town's east line, for tests: one crosses the line from well inside the
// town, one lies wholly past it. Both say `clip_to_town: false`; only the first is walkable.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The invented town's east line, degrees of longitude. */
export const EAST_LINE = 174.7852755;
/** The crossing road runs from well inside the town to past its east line. */
export const CROSSING = [
  [174.7815, -41.2895],
  [174.7835, -41.2895],
  [174.7862, -41.2893],
  [174.7878, -41.2893],
];
/** The road wholly past the line. */
export const FAR = [
  [174.7858, -41.2915],
  [174.787, -41.2914],
  [174.7878, -41.2912],
];

/** A road that leaves the town over its east line and comes back in: two crossings, one far stretch between them. */
export const WEAVE = [
  [174.7815, -41.2885],
  [174.7862, -41.2885],
  [174.7862, -41.2882],
  [174.783, -41.2882],
];

/** `withWeave` adds the road that crosses twice, as a layer of its own so other tests' scenes stay as they are. */
export function writePastLinePack(dir: string, withWeave = false): void {
  mkdirSync(join(dir, "data"), { recursive: true });
  const line = (seg: string, at: number[][]) => ({
    type: "Feature",
    properties: { seg, carriage_m: 9 },
    geometry: { type: "LineString", coordinates: at },
  });
  const fc = (features: unknown[]) => JSON.stringify({ type: "FeatureCollection", features });
  writeFileSync(join(dir, "data/crossing.geojson"), fc([line("X-1", CROSSING)]));
  writeFileSync(join(dir, "data/far.geojson"), fc([line("F-1", FAR)]));
  if (withWeave) writeFileSync(join(dir, "data/weave.geojson"), fc([line("W-1", WEAVE)]));
  const source = (key: string) => ({
    key,
    connector: "geojson-file",
    path: `data/${key}.geojson`,
    publisher: "Testville Council",
    license: "testville-open",
    attribution: "Testville Council",
  });
  const layer = (key: string, kind: string, walkable: boolean) => ({
    key,
    title: key,
    entity_kind: kind,
    geometry: "line",
    from: key,
    id: "seg",
    fields: { "road.surface_width_m": { from: "carriage_m" } },
    method: "recorded",
    render: { recipe: "ribbon", ...(walkable ? { walkable: true } : {}) },
    clip_to_town: false,
  });
  writeFileSync(
    join(dir, "pack.json"),
    JSON.stringify({
      name: "zz-past",
      version: "1.0.0",
      kind: "layer",
      title: "Roads past the town line (invented)",
      applies_to: { towns: "*" },
      licenses: [
        {
          id: "testville-open",
          name: "Testville Open Data (invented)",
          redistribution: "allowed",
          attribution_required: false,
        },
      ],
      sources: [source("crossing"), source("far"), ...(withWeave ? [source("weave")] : [])],
      layers: [
        layer("crossing", "crossing_road", true),
        layer("far", "far_road", false),
        ...(withWeave ? [layer("weave", "weave_road", true)] : []),
      ],
    }),
  );
}

/**
 * A pack holding one area that ends at the invented town's line, listed by link only, starting on the crossing road.
 * `townId` is the town it belongs to. `extra` carries settings and the precedence that makes them win over the town's own.
 */
export function writeTownLineAreaPack(
  dir: string,
  townId: string,
  extra?: { settings: Record<string, unknown>; precedence: number },
): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "pack.json"),
    JSON.stringify({
      name: "zz-whole",
      version: "1.0.0",
      kind: "area",
      title: "The whole invented town (invented)",
      town_id: townId,
      precedence: 20,
      ...(extra ?? {}),
      areas: [
        {
          slug: "whole",
          title: "Whole town",
          select: { layer: "addresses", where: {}, buffer_m: 0, edge: "town_line", read_cards: false },
          published: true,
          start_camera: { position: { e: 0, n: 0, u: 1.6 }, yaw_deg: 0 },
        },
      ],
    }),
  );
}
