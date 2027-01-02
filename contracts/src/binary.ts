// The locked binary chunk wire contract (format v1), shared by the publisher and the WebGL2 engine.
// Every blob is little-endian and starts with the fixed header below. Coordinates are snapped to a
// global integer centimetre grid first, then stored as integer offsets from the blob origin. A value
// that does not fit its storage class is a build failure (BinaryRangeError), never a clamp or wrap.

import { TREE_HABITS, type TreeHabit } from "./vocab";

export const BINARY_MAGIC = "OTBC";
export const BUNDLE_MAGIC = "OTSB";
export const FORMAT_VERSION = 1;
/** The engine version this contract revision requires; a blob may ask for an older one. */
export const ENGINE_VERSION = 1;

export type Lod = 0 | 1 | 2;
export const LODS: readonly Lod[] = [0, 1, 2];

export const CHUNK_M = 200;
export const SUPERCHUNK_M = 800;
export const CHUNKS_PER_SUPERCHUNK_SIDE = SUPERCHUNK_M / CHUNK_M;
export const CHUNKS_PER_SUPERCHUNK = CHUNKS_PER_SUPERCHUNK_SIDE ** 2;
export const CHUNK_CM = CHUNK_M * 100;
export const SUPERCHUNK_CM = SUPERCHUNK_M * 100;
/** The middle level: one neighbourhood file per 400 m square, four squares to a superchunk. */
export const SQUARE_M = 400;
export const CHUNKS_PER_SQUARE_SIDE = SQUARE_M / CHUNK_M;
export const SQUARE_CM = SQUARE_M * 100;

/** Stored grid step per LOD, in centimetres (int16 at 1 cm, 5 cm, 5 cm). */
export const LOD_QUANTUM_CM: Record<Lod, number> = { 0: 1, 1: 5, 2: 5 };
export const LOD1_SIMPLIFY_M = 0.5;
export const LOD2_SIMPLIFY_M = 1.5;
export const DEFAULT_SKIRT_CM = 300;

/** Spare `facade.flags` bits the town pyramid sets: a road on a bridge or in a tunnel, and a tree canopy. */
export const FLAG_GRADE_SEPARATED = 0x80;
export const FLAG_CANOPY = 0x40;

/**
 * A canopy's kind rides in its facade, whose wall columns and rows mean nothing to a tree: `window_cols` is its place in
 * `TREE_HABITS` plus one (0 when the release recorded none), `window_rows` is 1 for a tree not in leaf.
 */
export const canopyFacade = (habit: TreeHabit, inLeaf: boolean): Partial<Facade> => ({
  window_cols: TREE_HABITS.indexOf(habit) + 1,
  window_rows: inLeaf ? 0 : 1,
});

/** The habit a canopy's facade records, or null when it records none. */
export const canopyHabit = (f: Pick<Facade, "window_cols">): TreeHabit | null =>
  TREE_HABITS[f.window_cols - 1] ?? null;
/** A road line: its surface width, centimetres, is in `facade.uv_cm`. Other lines (fences, walls) are not drawn by the town's coarser levels. */
export const FLAG_ROAD = 0x01;

export const LIVE_SEQ = 0xffffffff;
export const INT16_MAX = 32767;
export const INT32_MAX = 2147483647;
export const ELEVATION_MIN_M = -1000;
export const ELEVATION_MAX_M = 10000;

export const HEADER_BYTES = 120;
export const FEATURE_BYTES = 36;
export const INLINE_POINT_BYTES = 4;
export const OVERFLOW_POINT_BYTES = 8;
export const VERSION_ROW_BYTES = 16;
export const OBB_BYTES = 16;
export const PAST_ROW_BYTES = 20;
export const LINEAGE_ROW_BYTES = 12;

export const BUNDLE_HEADER_BYTES = 16 + 8 * CHUNKS_PER_SUPERCHUNK;

export class BinaryRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BinaryRangeError";
  }
}

export type Cm = [number, number];

export interface Facade {
  floors: number; // u8
  window_cols: number; // u8
  window_rows: number; // u8
  flags: number; // u8, spare bits reserved for later visual eras
  uv_cm: number; // u16, centimetres per wall-local UV unit
}

export const DEFAULT_FACADE: Facade = { floors: 0, window_cols: 0, window_rows: 0, flags: 0, uv_cm: 100 };

export type FeatureKind = "polygon" | "line";

/** A feature as the compiler receives it: global ENU metres, absolute elevation. */
export interface FeatureInput {
  entity_id: number;
  part_idx?: number;
  kind: FeatureKind;
  points: [number, number][];
  z?: number;
  skirt_cm?: number;
  facade?: Partial<Facade>;
  chunk_id?: number;
  /** Provenance string: never written to a binary blob, only to the inspect sidecar. */
  _p?: string;
}

/** A feature as decoded: global centimetre grid points, offsets exact. */
export interface FeatureRecord {
  entity_id: number;
  part_idx: number;
  kind: FeatureKind;
  overflow: boolean;
  chunk_id: number;
  superchunk_id: number;
  base_z_offset_cm: number;
  skirt_cm: number;
  facade: Facade;
  points_cm: Cm[];
}

export interface VersionRow {
  geom_idx: number;
  born_seq: number;
  died_seq: number;
  wave_offset: number;
  flags: number;
}

export interface ObbRecord {
  feature_idx: number;
  cx_cm: number;
  cy_cm: number;
  hw_cm: number;
  hh_cm: number;
  /** Angle in units of pi/65536, in [0, 65536). */
  angle_u16: number;
}

export interface PastRow {
  entity_id: number;
  valid_from_min: number;
  valid_from_max: number;
  valid_to_min: number;
  valid_to_max: number;
}

export interface LineageEdge {
  from_entity: number;
  to_entity: number;
  kind: number; // u16
}

export interface BinaryHeader {
  magic: string;
  format_version: number;
  min_engine_version: number;
  lod: Lod;
  skirt_cm: number;
  origin_enu_f64: [number, number, number];
  quantum_m: number;
  base_z: number;
  bounds: [number, number, number, number];
  chunk_id: number;
  superchunk_id: number;
  counts: {
    features: number;
    inline_points: number;
    overflow_points: number;
    versions: number;
    obbs: number;
    past: number;
    lineage: number;
  };
}

export interface DecodedBlob {
  header: BinaryHeader;
  features: FeatureRecord[];
  versions: VersionRow[];
  obbs: ObbRecord[];
  past: PastRow[];
  lineage: LineageEdge[];
}

export interface InspectSidecar {
  schema: "inspect.v1";
  /** `_id` is the entity's id, so the privacy firewall can see which entity an entry is about. */
  entries: { entity_id: number; part_idx: number; _p: string; _id?: string }[];
}

export function assertUint(name: string, v: number, bits: 8 | 16 | 32): void {
  const max = 2 ** bits - 1;
  if (!Number.isInteger(v) || v < 0 || v > max) {
    throw new BinaryRangeError(`${name} ${v} is outside uint${bits}`);
  }
}

export function assertInt(name: string, v: number, bits: 16 | 32): void {
  const max = bits === 16 ? INT16_MAX : INT32_MAX;
  if (!Number.isInteger(v) || v < -max || v > max) {
    throw new BinaryRangeError(`${name} ${v} is outside int${bits}`);
  }
}

/** Snap a global ENU metre value to the integer centimetre grid. */
export function snapCm(m: number): number {
  if (!Number.isFinite(m)) throw new BinaryRangeError(`coordinate ${m} is not finite`);
  return Math.round(m * 100);
}

export function cmToM(cm: number): number {
  return cm / 100;
}

const ID_BIAS = 32768;

export function packCellId(x: number, y: number): number {
  for (const [n, v] of [
    ["cell x", x],
    ["cell y", y],
  ] as const) {
    if (!Number.isInteger(v) || v < -ID_BIAS || v >= ID_BIAS) {
      throw new BinaryRangeError(`${n} ${v} is outside the id grid`);
    }
  }
  return (((y + ID_BIAS) << 16) | (x + ID_BIAS)) >>> 0;
}

export function unpackCellId(id: number): [number, number] {
  return [(id & 0xffff) - ID_BIAS, (id >>> 16) - ID_BIAS];
}

export function chunkCellOfCm(xcm: number, ycm: number): [number, number] {
  return [Math.floor(xcm / CHUNK_CM), Math.floor(ycm / CHUNK_CM)];
}

export function superchunkCellOfChunk(cx: number, cy: number): [number, number] {
  return [Math.floor(cx / CHUNKS_PER_SUPERCHUNK_SIDE), Math.floor(cy / CHUNKS_PER_SUPERCHUNK_SIDE)];
}

export function chunkIdOfCm(xcm: number, ycm: number): number {
  const [cx, cy] = chunkCellOfCm(xcm, ycm);
  return packCellId(cx, cy);
}

export function superchunkIdOfChunkId(chunkId: number): number {
  const [cx, cy] = unpackCellId(chunkId);
  const [sx, sy] = superchunkCellOfChunk(cx, cy);
  return packCellId(sx, sy);
}

/** Slot 0..15 of a chunk inside its superchunk (row-major, south-west first). */
export function slotOfChunkId(chunkId: number): number {
  const [cx, cy] = unpackCellId(chunkId);
  const [sx, sy] = superchunkCellOfChunk(cx, cy);
  return (
    (cy - sy * CHUNKS_PER_SUPERCHUNK_SIDE) * CHUNKS_PER_SUPERCHUNK_SIDE +
    (cx - sx * CHUNKS_PER_SUPERCHUNK_SIDE)
  );
}

/** Centre of a chunk, in global centimetres. */
export function chunkCenterCm(chunkId: number): Cm {
  const [cx, cy] = unpackCellId(chunkId);
  return [cx * CHUNK_CM + CHUNK_CM / 2, cy * CHUNK_CM + CHUNK_CM / 2];
}

export function superchunkCenterCm(superchunkId: number): Cm {
  const [sx, sy] = unpackCellId(superchunkId);
  return [sx * SUPERCHUNK_CM + SUPERCHUNK_CM / 2, sy * SUPERCHUNK_CM + SUPERCHUNK_CM / 2];
}

/** The 400 m square a chunk is in, named by the id of its south-west chunk (so it is a valid chunk id). */
export function squareIdOfChunkId(chunkId: number): number {
  const [cx, cy] = unpackCellId(chunkId);
  return packCellId(
    Math.floor(cx / CHUNKS_PER_SQUARE_SIDE) * CHUNKS_PER_SQUARE_SIDE,
    Math.floor(cy / CHUNKS_PER_SQUARE_SIDE) * CHUNKS_PER_SQUARE_SIDE,
  );
}

/** Centre of a 400 m square, in global centimetres. */
export function squareCenterCm(squareId: number): Cm {
  const [cx, cy] = unpackCellId(squareId);
  return [cx * CHUNK_CM + SQUARE_CM / 2, cy * CHUNK_CM + SQUARE_CM / 2];
}
