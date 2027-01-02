// The pyramid manifest: which file holds what, per superchunk, pinned to one release and its world events.
// It is the directory the tile index is built from, and the one file a loader reads before the tile index.
import {
  type BlobRef,
  type BuildingYears,
  CHUNK_M,
  ENGINE_VERSION,
  FORMAT_VERSION,
  PyramidManifest,
  SUPERCHUNK_M,
  slotOfChunkId,
  unpackCellId,
} from "@opentown/contracts";
import type { PyramidBlob } from "./lod";
import {
  buildTileset,
  FIRST_VIEW_RADIUS_M,
  firstViewFiles,
  type TileFile,
  type TileSuperchunk,
  type Tileset,
} from "./tileset";

export interface WorldEventRow {
  seq: number;
  kind: string;
  title: string;
  occurred_at: string;
  era_level: number;
  era_extras: unknown;
  /** What the step says in plain words; absent when nothing in it can be seen. */
  caption?: string;
}

export const blobUri = (ref: { url: string }) => ref.url.replace(/^blobs\//, "");

/** One superchunk's files, with the boxes the tile index needs. */
export function superchunkLayout(
  blobs: readonly PyramidBlob[],
  refs: ReadonlyMap<PyramidBlob, BlobRef>,
): { tiles: TileSuperchunk[]; entries: PyramidManifest["superchunks"] } {
  const ids = [...new Set(blobs.map((b) => b.superchunk_id))].sort((a, b) => a - b);
  const tiles: TileSuperchunk[] = [];
  const entries: PyramidManifest["superchunks"] = [];
  for (const id of ids) {
    const mine = blobs.filter((b) => b.superchunk_id === id);
    const of = (role: PyramidBlob["role"]) => mine.find((b) => b.role === role);
    const file = (b: PyramidBlob | undefined): TileFile | null =>
      b ? { uri: blobUri(refs.get(b)!), bounds: b.bounds, z: b.z } : null;
    const chunks = mine
      .filter((b) => b.role === "lod0")
      .sort((a, b) => a.chunk_id - b.chunk_id)
      .map((b) => ({ ...file(b)!, id: b.chunk_id }));
    const [sx, sy] = unpackCellId(id);
    const cell: [number, number, number, number] = [
      sx * SUPERCHUNK_M,
      sy * SUPERCHUNK_M,
      (sx + 1) * SUPERCHUNK_M,
      (sy + 1) * SUPERCHUNK_M,
    ];
    const lod2 = file(of("lod2"));
    const squares = mine
      .filter((b) => b.role === "lod1")
      .sort((a, b) => a.chunk_id - b.chunk_id)
      .map((b) => ({ ...file(b)!, id: b.chunk_id }));
    const drawn = [...chunks, ...squares, ...(lod2 ? [lod2] : [])];
    // The tile's box holds the whole cell and everything drawn in it, collision neighbours that cross an edge included.
    const bounds: [number, number, number, number] = [
      Math.min(cell[0], ...drawn.map((f) => f.bounds[0])),
      Math.min(cell[1], ...drawn.map((f) => f.bounds[1])),
      Math.max(cell[2], ...drawn.map((f) => f.bounds[2])),
      Math.max(cell[3], ...drawn.map((f) => f.bounds[3])),
    ];
    const z: [number, number] = drawn.length
      ? [Math.min(...drawn.map((f) => f.z[0])), Math.max(...drawn.map((f) => f.z[1]))]
      : [0, 0];
    tiles.push({ id, bounds, z, lod2, lod1: squares, chunks });
    const ref = (role: PyramidBlob["role"]) => {
      const b = of(role);
      return b ? refs.get(b)! : null;
    };
    entries.push({
      id,
      bounds,
      z,
      lod2: ref("lod2"),
      lod1: mine
        .filter((b) => b.role === "lod1")
        .sort((a, b) => a.chunk_id - b.chunk_id)
        .map((b) => ({ id: b.chunk_id, lod1: refs.get(b)! })),
      land: ref("land"),
      inspect: ref("inspect"),
      past: ref("past"),
      chunks: mine
        .filter((b) => b.role === "lod0")
        .sort((a, b) => a.chunk_id - b.chunk_id)
        .map((b) => ({ id: b.chunk_id, slot: slotOfChunkId(b.chunk_id), lod0: refs.get(b)! })),
    });
  }
  return { tiles, entries };
}

export interface PyramidPlan {
  tileset: Tileset;
  tiles: TileSuperchunk[];
  entries: PyramidManifest["superchunks"];
}

export function planPyramid(
  blobs: readonly PyramidBlob[],
  refs: ReadonlyMap<PyramidBlob, BlobRef>,
): PyramidPlan {
  const { tiles, entries } = superchunkLayout(blobs, refs);
  return { tileset: buildTileset(tiles), tiles, entries };
}

/** The manifest, once the tile index itself has been written and has a reference. */
export function buildPyramidManifest(args: {
  plan: PyramidPlan;
  tilesetRef: BlobRef;
  highWaterSeq: number;
  originH: number;
  worldEvents: readonly WorldEventRow[];
  buildingYears?: BuildingYears;
  startAt: [number, number] | null;
}): PyramidManifest {
  const uris = args.startAt
    ? firstViewFiles({ uri: blobUri(args.tilesetRef) }, args.plan.tiles, args.startAt)
    : [blobUri(args.tilesetRef)];
  return PyramidManifest.parse({
    schema: "pyramid.v1",
    format_version: FORMAT_VERSION,
    min_engine_version: ENGINE_VERSION,
    origin_enu_f64: [0, 0, args.originH],
    high_water_seq: args.highWaterSeq,
    chunk_m: CHUNK_M,
    superchunk_m: SUPERCHUNK_M,
    world_events: [...args.worldEvents].sort((a, b) => a.seq - b.seq),
    ...(args.buildingYears?.total ? { building_years: args.buildingYears } : {}),
    tileset: args.tilesetRef,
    first_view: { radius_m: FIRST_VIEW_RADIUS_M, files: uris.length, urls: uris },
    superchunks: args.plan.entries,
  });
}
