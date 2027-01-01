// Smaller vertex buffers where nothing visible changes: the narrowest integers that hold a value exactly, and bytes
// for the fractions and directions a shader reads as 0 to 1 or -1 to 1. Position and texture coordinates stay floats:
// a step is too coarse near the walker, and a tile's coordinates run into the tens.
import * as THREE from "three";

/** The narrowest unsigned array that holds every value exactly: bytes where the numbers are small, never a lossy cut. */
export function narrowest(values: Uint32Array): Uint8Array | Uint16Array | Uint32Array {
  let top = 0;
  for (let i = 0; i < values.length; i++) if (values[i]! > top) top = values[i]!;
  return top < 256 ? new Uint8Array(values) : top < 65536 ? new Uint16Array(values) : values;
}

/** Fractions (colour, shade) as one byte each, a step of 1/255, when every value is in 0 to 1; else whole floats. */
export function unitBytes(values: ArrayLike<number>, itemSize: number): THREE.BufferAttribute {
  const bytes = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (!(v >= 0 && v <= 1)) return new THREE.BufferAttribute(Float32Array.from(values), itemSize);
    bytes[i] = Math.round(v * 255);
  }
  return new THREE.BufferAttribute(bytes, itemSize, true);
}

/**
 * Replaces the normals `computeVertexNormals` made with one signed byte a component, normalized: a step of 1/127,
 * under half a degree on a face the sun lights by the cosine, and a quarter of the bytes of float normals.
 */
export function compactNormals(g: THREE.BufferGeometry): void {
  const n = g.getAttribute("normal") as THREE.BufferAttribute | undefined;
  if (!n || n.array instanceof Int8Array) return;
  const bytes = new Int8Array(n.array.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.round(Math.max(-1, Math.min(1, n.array[i]!)) * 127);
  g.setAttribute("normal", new THREE.BufferAttribute(bytes, 3, true));
}

/** The smallest index buffer for `vertexCount` vertices: 16 bits up to 65,535, else 32. */
export function indexArray(length: number, vertexCount: number): Uint16Array | Uint32Array {
  return vertexCount <= 65535 ? new Uint16Array(length) : new Uint32Array(length);
}
