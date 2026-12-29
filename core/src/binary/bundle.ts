// Superchunk bundle: up to 16 LOD 0 chunks of one 800 m superchunk in a single object. A fixed
// directory header lists a (offset, length) byte range per slot, so a client can fetch the whole
// object or any one chunk with an HTTP Range request.
import {
  assertUint,
  BinaryRangeError,
  BUNDLE_HEADER_BYTES,
  BUNDLE_MAGIC,
  CHUNKS_PER_SUPERCHUNK,
  FORMAT_VERSION,
} from "@opentown/contracts";

export interface BundleEntry {
  offset: number;
  length: number;
}

export interface BundleDirectory {
  superchunk_id: number;
  slots: (BundleEntry | null)[];
}

/** Pack chunk blobs by slot (0..15). Each chunk starts on a 4-byte boundary. */
export function packBundle(
  superchunkId: number,
  chunks: Map<number, Uint8Array> | { slot: number; bytes: Uint8Array }[],
): Uint8Array {
  assertUint("superchunk_id", superchunkId, 32);
  const list = chunks instanceof Map ? [...chunks].map(([slot, bytes]) => ({ slot, bytes })) : chunks;
  const seen = new Set<number>();
  let size = BUNDLE_HEADER_BYTES;
  for (const { slot, bytes } of list) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= CHUNKS_PER_SUPERCHUNK)
      throw new BinaryRangeError(`slot ${slot} is outside 0..15`);
    if (seen.has(slot)) throw new BinaryRangeError(`slot ${slot} is packed twice`);
    seen.add(slot);
    size += Math.ceil(bytes.length / 4) * 4;
  }
  if (size > 0xffffffff) throw new BinaryRangeError("bundle is larger than uint32 offsets");
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) out[i] = BUNDLE_MAGIC.charCodeAt(i);
  dv.setUint16(4, FORMAT_VERSION, true);
  dv.setUint16(6, CHUNKS_PER_SUPERCHUNK, true);
  dv.setUint32(8, superchunkId, true);
  dv.setUint32(12, size, true);
  let at = BUNDLE_HEADER_BYTES;
  for (const { slot, bytes } of [...list].sort((a, b) => a.slot - b.slot)) {
    dv.setUint32(16 + slot * 8, at, true);
    dv.setUint32(20 + slot * 8, bytes.length, true);
    out.set(bytes, at);
    at += Math.ceil(bytes.length / 4) * 4;
  }
  return out;
}

/** Read the directory from the first BUNDLE_HEADER_BYTES of a bundle. */
export function readBundleDirectory(bytes: Uint8Array): BundleDirectory & { total_bytes: number } {
  if (bytes.length < BUNDLE_HEADER_BYTES) throw new BinaryRangeError("bundle is shorter than its directory");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic !== BUNDLE_MAGIC) throw new BinaryRangeError(`bad bundle magic ${JSON.stringify(magic)}`);
  if (dv.getUint16(4, true) !== FORMAT_VERSION)
    throw new BinaryRangeError("unsupported bundle format_version");
  if (dv.getUint16(6, true) !== CHUNKS_PER_SUPERCHUNK)
    throw new BinaryRangeError("bundle slot count is not " + CHUNKS_PER_SUPERCHUNK);
  const total = dv.getUint32(12, true);
  const slots: (BundleEntry | null)[] = [];
  for (let s = 0; s < CHUNKS_PER_SUPERCHUNK; s++) {
    const offset = dv.getUint32(16 + s * 8, true);
    const length = dv.getUint32(20 + s * 8, true);
    if (length === 0 && offset === 0) slots.push(null);
    else {
      if (offset < BUNDLE_HEADER_BYTES || offset + length > total)
        throw new BinaryRangeError(`slot ${s} range is outside the bundle`);
      slots.push({ offset, length });
    }
  }
  return { superchunk_id: dv.getUint32(8, true), slots, total_bytes: total };
}

/** Inclusive-start, exclusive-end byte range of one chunk (HTTP `bytes=start-(end-1)`). */
export function chunkRange(dir: BundleDirectory, slot: number): [number, number] | null {
  const e = dir.slots[slot];
  return e ? [e.offset, e.offset + e.length] : null;
}

export function fullRange(dir: { total_bytes: number }): [number, number] {
  return [0, dir.total_bytes];
}

export function sliceChunk(bundle: Uint8Array, slot: number): Uint8Array | null {
  const r = chunkRange(readBundleDirectory(bundle), slot);
  if (!r) return null;
  if (r[1] > bundle.length) throw new BinaryRangeError(`slot ${slot} range ends past the supplied bytes`);
  return bundle.subarray(r[0], r[1]);
}
