// Builds a chunk's merged building arrays off the main thread. Buffers come from a pool and go back as
// transferables, so a chunk costs no copy and little garbage.
import type { ChunkArrays } from "../render/chunk-mesh";

export class BufferPool {
  private free = new Map<number, ArrayBuffer[]>();
  /** Sizes round up to a power of two so a returned buffer fits the next chunk of similar size. */
  static sizeFor(bytes: number): number {
    return 2 ** Math.ceil(Math.log2(Math.max(16, bytes)));
  }
  acquire(bytes: number): ArrayBuffer {
    const size = BufferPool.sizeFor(bytes);
    return this.free.get(size)?.pop() ?? new ArrayBuffer(size);
  }
  /** Takes a buffer back. A buffer already transferred away (length 0) or of odd size is dropped. */
  release(buf: ArrayBuffer): boolean {
    if (buf.byteLength === 0 || BufferPool.sizeFor(buf.byteLength) !== buf.byteLength) return false;
    const list = this.free.get(buf.byteLength) ?? [];
    if (list.includes(buf) || list.length >= 8) return false;
    list.push(buf);
    this.free.set(buf.byteLength, list);
    return true;
  }
  get pooled(): number {
    let n = 0;
    for (const l of this.free.values()) n += l.length;
    return n;
  }
}

export interface Triangles {
  /** 9 floats per triangle, local metres. */
  position: Float32Array;
  /** 6 floats per triangle. */
  uv: Float32Array;
  /** One per triangle. */
  version: Uint32Array;
  layer: Uint32Array;
  /** One per triangle: the wall it belongs to; UVs restart at each wall. */
  wall: Uint32Array;
  /** One per triangle, 1 for glass. */
  glass: Uint8Array;
  /** Three per triangle, one per vertex: the carried wall shade, 1 on roofs. */
  shade: Float32Array;
}

/** Shift each wall's UVs so they start near zero: float32 keeps its precision however far the town runs. */
export function resetWallUVs(uv: Float32Array, wall: Uint32Array): Float32Array {
  const min = new Map<number, [number, number]>();
  wall.forEach((w, t) => {
    const m = min.get(w) ?? [Infinity, Infinity];
    for (let j = 0; j < 3; j++) {
      m[0] = Math.min(m[0], uv[t * 6 + j * 2]!);
      m[1] = Math.min(m[1], uv[t * 6 + j * 2 + 1]!);
    }
    min.set(w, m);
  });
  const out = new Float32Array(uv.length);
  wall.forEach((w, t) => {
    const m = min.get(w)!;
    // Whole tiles only, so the texture pattern does not slide.
    const ox = Math.floor(m[0]);
    const oy = Math.floor(m[1]);
    for (let j = 0; j < 3; j++) {
      out[t * 6 + j * 2] = uv[t * 6 + j * 2]! - ox;
      out[t * 6 + j * 2 + 1] = uv[t * 6 + j * 2 + 1]! - oy;
    }
  });
  return out;
}

export interface BuiltChunk {
  opaque: ChunkArrays;
  transparent: ChunkArrays;
  transfer: ArrayBuffer[];
}

function emit(tris: Triangles, pick: number[], pool: BufferPool, uv: Float32Array): ChunkArrays {
  const verts = pick.length * 3;
  const position = new Float32Array(pool.acquire(verts * 12), 0, verts * 3);
  const uvs = new Float32Array(pool.acquire(verts * 8), 0, verts * 2);
  const aVersionIdx = new Uint32Array(pool.acquire(verts * 4), 0, verts);
  const aLayer = new Uint32Array(pool.acquire(verts * 4), 0, verts);
  const aShade = new Float32Array(pool.acquire(verts * 4), 0, verts);
  pick.forEach((t, i) => {
    position.set(tris.position.subarray(t * 9, t * 9 + 9), i * 9);
    uvs.set(uv.subarray(t * 6, t * 6 + 6), i * 6);
    aVersionIdx.fill(tris.version[t]!, i * 3, i * 3 + 3);
    aLayer.fill(tris.layer[t]!, i * 3, i * 3 + 3);
    aShade.set(tris.shade.subarray(t * 3, t * 3 + 3), i * 3);
  });
  return { position, uv: uvs, aVersionIdx, aLayer, aShade };
}

/** Splits into the opaque pass and the glass pass, glass sorted far to near from `eye`. */
export function buildChunk(
  tris: Triangles,
  eye: readonly [number, number, number],
  pool: BufferPool,
): BuiltChunk {
  const uv = resetWallUVs(tris.uv, tris.wall);
  const opaque: number[] = [];
  const glass: { t: number; d: number }[] = [];
  for (let t = 0; t < tris.version.length; t++) {
    if (!tris.glass[t]) {
      opaque.push(t);
      continue;
    }
    const p = tris.position;
    const cx = (p[t * 9]! + p[t * 9 + 3]! + p[t * 9 + 6]!) / 3 - eye[0];
    const cy = (p[t * 9 + 1]! + p[t * 9 + 4]! + p[t * 9 + 7]!) / 3 - eye[1];
    const cz = (p[t * 9 + 2]! + p[t * 9 + 5]! + p[t * 9 + 8]!) / 3 - eye[2];
    glass.push({ t, d: cx * cx + cy * cy + cz * cz });
  }
  glass.sort((a, b) => b.d - a.d);
  const o = emit(tris, opaque, pool, uv);
  const g = emit(
    tris,
    glass.map((x) => x.t),
    pool,
    uv,
  );
  const transfer = [o, g].flatMap(
    (c) =>
      [
        c.position.buffer,
        c.uv.buffer,
        c.aVersionIdx.buffer,
        c.aLayer.buffer,
        c.aShade.buffer,
      ] as ArrayBuffer[],
  );
  return { opaque: o, transparent: g, transfer };
}

export interface ChunkRequest {
  id: number;
  tris: Triangles;
  eye: [number, number, number];
}

/** Worker entry: `{ id, tris, eye }` in, `{ id, built }` out with the buffers transferred; `{ recycle }` refills the pool. */
export function installWorker(scope: {
  onmessage: ((e: { data: ChunkRequest | { recycle: ArrayBuffer[] } }) => void) | null;
  postMessage(msg: unknown, transfer: ArrayBuffer[]): void;
}) {
  const pool = new BufferPool();
  scope.onmessage = (e) => {
    const d = e.data;
    if ("recycle" in d) {
      for (const b of d.recycle) pool.release(b);
      return;
    }
    const built = buildChunk(d.tris, d.eye, pool);
    scope.postMessage({ id: d.id, built }, built.transfer);
  };
}
