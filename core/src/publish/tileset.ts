// The tile index: a standard 3D Tiles 1.1 `tileset.json` over the town pyramid. Each superchunk is a tile
// holding its LOD 2 overview; it refines to its LOD 1 neighbourhood files (one per 400 m square), which refine to the LOD 0 chunk
// files. Boxes are in local ENU metres (east, north, up) with the real heights of what is inside, and each
// tile's content is a content-hashed file in our own binary format. Pure.
import { CHUNK_M, squareIdOfChunkId, unpackCellId } from "@opentown/contracts";

/** Geometric error, metres, per tile level. It shrinks from the root down to the street-detail leaves. */
export const TILE_ERROR_M = { root: 4096, lod2: 256, lod1: 12, lod0: 0 } as const;

/** How far around the start camera the first street view loads street detail, metres. */
export const FIRST_VIEW_RADIUS_M = 200;

export interface TileFile {
  /** Path relative to the tile index, e.g. `<sha256>.bin`. */
  uri: string;
  /** [west, south, east, north] in local metres. */
  bounds: [number, number, number, number];
  /** [lowest, highest] elevation of what the file draws, metres. */
  z: [number, number];
}

export interface TileSuperchunk {
  id: number;
  bounds: [number, number, number, number];
  z: [number, number];
  lod2: TileFile | null;
  /** One file per 400 m square that has buildings; `id` is the square's south-west chunk id. */
  lod1: (TileFile & { id: number })[];
  chunks: (TileFile & { id: number })[];
}

export interface Tile {
  boundingVolume: { box: number[] };
  geometricError: number;
  refine?: "REPLACE" | "ADD";
  content?: { uri: string };
  children?: Tile[];
  extras?: Record<string, unknown>;
}

export interface Tileset {
  asset: { version: "1.1"; generator: string };
  geometricError: number;
  root: Tile;
}

/** A 3D Tiles box: centre, then the three half-axes. */
export function boxOf(bounds: [number, number, number, number], z: [number, number]): number[] {
  const hz = Math.max((z[1] - z[0]) / 2, 0.5);
  return [
    (bounds[0] + bounds[2]) / 2,
    (bounds[1] + bounds[3]) / 2,
    (z[0] + z[1]) / 2,
    (bounds[2] - bounds[0]) / 2,
    0,
    0,
    0,
    (bounds[3] - bounds[1]) / 2,
    0,
    0,
    0,
    hz,
  ];
}

/** The heights as `boxOf` draws them: never thinner than a metre, so a parent's box holds a flat child's. */
const thick = (z: [number, number]): [number, number] =>
  z[1] - z[0] >= 1 ? z : [(z[0] + z[1]) / 2 - 0.5, (z[0] + z[1]) / 2 + 0.5];

const union = (files: readonly { bounds: [number, number, number, number]; z: [number, number] }[]) => ({
  bounds: [
    Math.min(...files.map((f) => f.bounds[0])),
    Math.min(...files.map((f) => f.bounds[1])),
    Math.max(...files.map((f) => f.bounds[2])),
    Math.max(...files.map((f) => f.bounds[3])),
  ] as [number, number, number, number],
  z: [Math.min(...files.map((f) => thick(f.z)[0])), Math.max(...files.map((f) => thick(f.z)[1]))] as [
    number,
    number,
  ],
});

/** How far past its square a full street may reach, metres: a road along the edge is drawn by one square, sidewalks and all. */
export const STREET_OVERHANG_M = 15;

/**
 * A chunk file with the bounds of its whole square. The page hangs the square's full street on this tile, lawn and all,
 * and shows it while the tile's box is in view: a box round only the houses would take the ground from under a walker
 * who stands in a park or on a shore with the houses behind them. It reaches down to the lowest thing drawn nearby,
 * as the ground lies under what stands on it.
 */
const wholeSquare = <T extends TileFile & { id: number }>(c: T, lowest: number): T => {
  const [i, j] = unpackCellId(c.id);
  const [w, s, e, n] = c.bounds;
  return {
    ...c,
    bounds: [
      Math.min(w, i * CHUNK_M - STREET_OVERHANG_M),
      Math.min(s, j * CHUNK_M - STREET_OVERHANG_M),
      Math.max(e, (i + 1) * CHUNK_M + STREET_OVERHANG_M),
      Math.max(n, (j + 1) * CHUNK_M + STREET_OVERHANG_M),
    ],
    z: [Math.min(c.z[0], lowest), c.z[1]],
  };
};

export function buildTileset(superchunks: readonly TileSuperchunk[]): Tileset {
  const chunkTile = (c: TileFile & { id: number }): Tile => ({
    boundingVolume: { box: boxOf(c.bounds, c.z) },
    geometricError: TILE_ERROR_M.lod0,
    content: { uri: c.uri },
    extras: { lod: 0, chunk_id: c.id, chunk: unpackCellId(c.id) },
  });
  const tiles = [...superchunks]
    .sort((a, b) => a.id - b.id)
    .map((sc): Tile => {
      const chunks = [...sc.chunks].sort((a, b) => a.id - b.id).map((c) => wholeSquare(c, sc.z[0]));
      const squares = [...sc.lod1].sort((a, b) => a.id - b.id);
      const squareIds = new Set(squares.map((q) => q.id));
      const mids = squares.map((q): Tile => {
        const kids = chunks.filter((c) => squareIdOfChunkId(c.id) === q.id).map(chunkTile);
        // The box holds the LOD 0 files below it too (roads and fences reach past the buildings).
        const own = union([q, ...chunks.filter((c) => squareIdOfChunkId(c.id) === q.id)]);
        return {
          boundingVolume: { box: boxOf(own.bounds, own.z) },
          geometricError: TILE_ERROR_M.lod1,
          refine: "REPLACE",
          content: { uri: q.uri },
          ...(kids.length ? { children: kids } : {}),
          extras: { lod: 1, square_id: q.id, superchunk_id: sc.id },
        };
      });
      // A square with only roads or fences has no neighbourhood file: its chunk files hang from the superchunk.
      const loose = chunks.filter((c) => !squareIds.has(squareIdOfChunkId(c.id))).map(chunkTile);
      const children = [...mids, ...loose];
      const whole = union([sc, ...squares, ...chunks]);
      return {
        // The parent box holds every child: the superchunk's own bounds and heights cover its LOD 2 file and below.
        boundingVolume: { box: boxOf(whole.bounds, whole.z) },
        geometricError: TILE_ERROR_M.lod2,
        refine: "REPLACE",
        ...(sc.lod2 ? { content: { uri: sc.lod2.uri } } : {}),
        ...(children.length ? { children } : {}),
        extras: { lod: 2, superchunk_id: sc.id, superchunk: unpackCellId(sc.id) },
      };
    });
  const all = superchunks.length
    ? union(superchunks.flatMap((sc) => [sc, ...sc.lod1, ...sc.chunks.map((c) => wholeSquare(c, sc.z[0]))]))
    : { bounds: [0, 0, 0, 0] as [number, number, number, number], z: [0, 0] as [number, number] };
  return {
    asset: { version: "1.1", generator: "opentown publish" },
    geometricError: TILE_ERROR_M.root,
    root: {
      boundingVolume: { box: boxOf(all.bounds, all.z) },
      geometricError: TILE_ERROR_M.root,
      refine: "REPLACE",
      ...(tiles.length ? { children: tiles } : {}),
    },
  };
}

/** Every content link of a tile index, in tree order. */
export function tileLinks(ts: Tileset): string[] {
  const out: string[] = [];
  const walk = (t: Tile) => {
    if (t.content) out.push(t.content.uri);
    for (const c of t.children ?? []) walk(c);
  };
  walk(ts.root);
  return out;
}

/**
 * What is wrong with a tile index, as plain sentences; empty when it is sound. `exists` says whether a link
 * resolves to a file. Checked: the version, every box has finite numbers and a real height, every tile has a
 * geometric error that is smaller than its parent's, and every link resolves.
 */
export function validateTileset(ts: Tileset, exists: (uri: string) => boolean): string[] {
  const bad: string[] = [];
  if (ts.asset?.version !== "1.1") bad.push("asset.version is not 1.1");
  const walk = (t: Tile, parentError: number | null, path: string, parentBox?: number[]) => {
    const box = t.boundingVolume?.box;
    if (!box || box.length !== 12 || box.some((n) => !Number.isFinite(n)))
      bad.push(`${path}: bad bounding box`);
    else if (!(box[11]! > 0)) bad.push(`${path}: the box has no height`);
    if (parentBox && box && box.length === 12) {
      const within = [
        [0, 3],
        [1, 7],
        [2, 11],
      ].every(
        ([c, h]) =>
          box[c!]! - box[h!]! >= parentBox[c!]! - parentBox[h!]! - 1e-6 &&
          box[c!]! + box[h!]! <= parentBox[c!]! + parentBox[h!]! + 1e-6,
      );
      if (!within) bad.push(`${path}: the box is not inside its parent's`);
    }
    if (typeof t.geometricError !== "number") bad.push(`${path}: no geometricError`);
    else if (parentError !== null && !(t.geometricError < parentError))
      bad.push(`${path}: error ${t.geometricError} does not shrink from its parent's ${parentError}`);
    if (t.content && !exists(t.content.uri)) bad.push(`${path}: ${t.content.uri} does not resolve`);
    for (const [i, c] of (t.children ?? []).entries()) walk(c, t.geometricError, `${path}/${i}`, box);
  };
  walk(ts.root, null, "root");
  return bad;
}

/**
 * The files the first street view fetches from a start point: the tile index itself, the LOD 2 file of the
 * superchunk it stands in, the LOD 1 files of the 400 m squares within `radius` of it, and the LOD 0 chunk files
 * whose boxes lie within `radius` of it.
 */
export function firstViewFiles(
  index: { uri: string },
  superchunks: readonly TileSuperchunk[],
  at: [number, number],
  radius = FIRST_VIEW_RADIUS_M,
): string[] {
  const inside = (b: [number, number, number, number], pad = 0) =>
    at[0] >= b[0] - pad && at[0] <= b[2] + pad && at[1] >= b[1] - pad && at[1] <= b[3] + pad;
  const out = [index.uri];
  // Every superchunk the view reaches counts, so a start near a border fetches the neighbour's files too.
  for (const sc of [...superchunks].sort((a, b) => a.id - b.id)) {
    if (!inside(sc.bounds, radius)) continue;
    if (inside(sc.bounds) && sc.lod2) out.push(sc.lod2.uri);
    for (const q of [...sc.lod1].sort((a, b) => a.id - b.id)) if (inside(q.bounds, radius)) out.push(q.uri);
    for (const c of [...sc.chunks].sort((a, b) => a.id - b.id)) if (inside(c.bounds, radius)) out.push(c.uri);
  }
  return out;
}
