// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { type GeometryBounds, type PlainMeshPart } from './types'

function point(part: PlainMeshPart, offset: number, instance = 0): [number, number, number] {
  let x = part.positions[offset]!,
    y = part.positions[offset + 1]!,
    z = part.positions[offset + 2]!
  const im = part.instanceMatrices
  if (im) {
    const i = instance * 16
    const px = im[i]! * x + im[i + 4]! * y + im[i + 8]! * z + im[i + 12]!
    const py = im[i + 1]! * x + im[i + 5]! * y + im[i + 9]! * z + im[i + 13]!
    z = im[i + 2]! * x + im[i + 6]! * y + im[i + 10]! * z + im[i + 14]!
    x = px
    y = py
  }
  const m = part.localMatrix
  return m
    ? [
        m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
        m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
        m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
      ]
    : [x, y, z]
}

export function geometryBounds(parts: readonly PlainMeshPart[]): GeometryBounds {
  const bounds: [number, number, number, number, number, number] = [
    Infinity,
    Infinity,
    Infinity,
    -Infinity,
    -Infinity,
    -Infinity,
  ]
  let count = 0
  for (const part of parts) {
    for (
      let instance = 0;
      instance < (part.instanceMatrices ? part.instanceMatrices.length / 16 : 1);
      instance++
    )
      for (let offset = 0; offset < part.positions.length; offset += 3) {
        const position = point(part, offset, instance)
        for (let axis = 0; axis < 3; axis++) {
          bounds[axis] = Math.min(bounds[axis]!, position[axis]!)
          bounds[axis + 3] = Math.max(bounds[axis + 3]!, position[axis]!)
        }
        count++
      }
  }
  return count ? bounds : [0, 0, 0, 0, 0, 0]
}

export function geometryBufferHash(part: PlainMeshPart): string {
  // Two independent 32-bit streams avoid allocating JSON for large imported buffers.
  let a = 0x811c9dc5,
    b = 0x9e3779b9
  for (const array of [
    part.positions,
    part.normals,
    part.colors,
    part.uvs,
    part.uvs2,
    part.indices,
  ]) {
    const tag = array ? (array.BYTES_PER_ELEMENT << 1) | 1 : 0
    a = Math.imul(a ^ tag, 0x01000193)
    b = Math.imul(b ^ tag, 0x85ebca6b)
    const byteLength = array?.byteLength ?? 0
    a = Math.imul(a ^ byteLength, 0x01000193)
    b = Math.imul(b ^ byteLength, 0x85ebca6b)
    if (!array) continue
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
    for (const value of bytes) {
      a = Math.imul(a ^ value, 0x01000193)
      b = Math.imul(b ^ value, 0x85ebca6b)
    }
  }
  return `${a >>> 0}:${b >>> 0}`
}
