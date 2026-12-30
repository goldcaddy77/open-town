// The triangles of a finished house model, in the model's own metres (x along the front, y up, z out of the front),
// and where they stand on the ground. Plain buffers and meshopt-packed ones are read; anything else gives none,
// and the caller treats that as nothing drawn that a wire could end on.
import { bytesOfBase64, type HouseModel } from "@opentown/contracts";
import { meshoptDecoder } from "../../../engine/src/house/meshopt";
import type { Tri } from "../estimators/wires";

interface Doc {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: {
    mesh?: number;
    children?: number[];
    matrix?: number[];
    translation?: number[];
    rotation?: number[];
    scale?: number[];
  }[];
  accessors?: {
    bufferView?: number;
    byteOffset?: number;
    componentType: number;
    normalized?: boolean;
    count: number;
    type: string;
    sparse?: unknown;
  }[];
  bufferViews?: {
    byteOffset?: number;
    byteLength: number;
    byteStride?: number;
    extensions?: {
      EXT_meshopt_compression?: {
        byteOffset?: number;
        byteLength: number;
        byteStride: number;
        count: number;
        mode: string;
        filter?: string;
      };
    } & Record<string, unknown>;
  }[];
  materials?: { name?: string }[];
  meshes?: {
    primitives: { mode?: number; indices?: number; material?: number; attributes: Record<string, number> }[];
  }[];
}

/** Finishes that are the yard or a fixture on the wall, not the building: a wire never ends on them. */
const YARD_FINISHES = new Set([
  "fence",
  "leaf",
  "leaf2",
  "trunk",
  "hedge",
  "drive",
  "walk",
  "bed",
  "railing",
  "porch_floor",
  "metal",
  "utility",
]);
const YARD_PATTERNS = new Set(["leaf", "asphalt", "paver"]);

/** Whether a finish of a model is part of the building itself (its walls, roof, eaves), not its yard. */
export function isBuildingFinish(finish: string, finishes: HouseModel["finishes"]): boolean {
  if (YARD_FINISHES.has(finish)) return false;
  const pattern = Object.hasOwn(finishes, finish) ? finishes[finish]?.pattern : undefined;
  return !(pattern && YARD_PATTERNS.has(pattern));
}

const SIZE: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const NORM: Record<number, number> = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };
const PER: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

type M = number[];
const mul = (a: M, b: M): M =>
  Array.from({ length: 16 }, (_, i) =>
    [0, 1, 2, 3].reduce((s, k) => s + a[k * 4 + (i % 4)]! * b[i - (i % 4) + k]!, 0),
  );
const IDENTITY: M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function matrixOf(n: NonNullable<Doc["nodes"]>[number]): M {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [a, b, c] = n.scale ?? [1, 1, 1];
  const t = n.translation ?? [0, 0, 0];
  // biome-ignore format: one column a line
  return [
    (1 - 2 * (y! * y! + z! * z!)) * a!, 2 * (x! * y! + z! * w!) * a!, 2 * (x! * z! - y! * w!) * a!, 0,
    2 * (x! * y! - z! * w!) * b!, (1 - 2 * (x! * x! + z! * z!)) * b!, 2 * (y! * z! + x! * w!) * b!, 0,
    2 * (x! * z! + y! * w!) * c!, 2 * (y! * z! - x! * w!) * c!, (1 - 2 * (x! * x! + y! * y!)) * c!, 0,
    t[0]!, t[1]!, t[2]!, 1,
  ];
}

/**
 * The triangles of a GLB (base64) in the model's metres, of the primitives whose finish `keep` accepts (all by
 * default); empty when the mesh is not triangles in plain or meshopt-packed buffers.
 */
export async function modelTriangles(
  glbBase64: string,
  keep: (finish: string) => boolean = () => true,
): Promise<Tri[]> {
  try {
    const bytes = bytesOfBase64(glbBase64);
    const view = new DataView(bytes.buffer);
    const jsonLen = view.getUint32(12, true);
    const doc = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen))) as Doc;
    const bin = 20 + jsonLen + 8;
    // Meshopt-packed views, unpacked once: their rows start at 0 of the unpacked bytes.
    const unpacked = new Map<number, { view: DataView; stride: number }>();
    const packed = (doc.bufferViews ?? []).flatMap((v, i) =>
      v.extensions?.EXT_meshopt_compression ? [[i, v.extensions.EXT_meshopt_compression] as const] : [],
    );
    if (packed.length) {
      const decoder = await meshoptDecoder();
      for (const [i, e] of packed) {
        const source = bytes.subarray(bin + (e.byteOffset ?? 0), bin + (e.byteOffset ?? 0) + e.byteLength);
        const target = new Uint8Array(e.count * e.byteStride);
        decoder.decodeGltfBuffer(target, e.count, e.byteStride, source, e.mode, e.filter ?? "NONE");
        unpacked.set(i, { view: new DataView(target.buffer), stride: e.byteStride });
      }
    }
    const read = (index: number, want: number): number[][] | null => {
      const a = doc.accessors?.[index];
      const v = a?.bufferView === undefined ? undefined : doc.bufferViews?.[a.bufferView];
      if (!a || !v || a.sparse || PER[a.type] !== want || !SIZE[a.componentType]) return null;
      const pack = unpacked.get(a.bufferView!);
      if (v.extensions && !pack) return null;
      const data = pack?.view ?? view;
      const base = pack ? 0 : bin + (v.byteOffset ?? 0);
      const size = SIZE[a.componentType]!;
      const stride = pack?.stride || v.byteStride || size * want;
      const out: number[][] = [];
      for (let i = 0; i < a.count; i++) {
        const row: number[] = [];
        for (let k = 0; k < want; k++) {
          const at = base + (a.byteOffset ?? 0) + i * stride + k * size;
          let x: number;
          switch (a.componentType) {
            case 5126:
              x = data.getFloat32(at, true);
              break;
            case 5120:
              x = data.getInt8(at);
              break;
            case 5121:
              x = data.getUint8(at);
              break;
            case 5122:
              x = data.getInt16(at, true);
              break;
            case 5123:
              x = data.getUint16(at, true);
              break;
            default:
              x = data.getUint32(at, true);
          }
          row.push(a.normalized ? Math.max(x / (NORM[a.componentType] ?? 1), -1) : x);
        }
        out.push(row);
      }
      return out;
    };
    const tris: Tri[] = [];
    const visit = (nodes: number[] = [], parent: M = IDENTITY): void => {
      for (const i of nodes) {
        const node = doc.nodes?.[i];
        if (!node) continue;
        const m = mul(parent, matrixOf(node));
        for (const p of node.mesh === undefined ? [] : (doc.meshes?.[node.mesh]?.primitives ?? [])) {
          if ((p.mode ?? 4) !== 4 || p.attributes.POSITION === undefined) continue;
          const finish = p.material === undefined ? undefined : doc.materials?.[p.material]?.name;
          if (finish !== undefined && !keep(finish)) continue;
          const pos = read(p.attributes.POSITION, 3);
          if (!pos) continue;
          const idx = p.indices === undefined ? null : read(p.indices, 1);
          if (p.indices !== undefined && !idx) continue;
          const at = (j: number): [number, number, number] => {
            const [x, y, z] = pos[idx ? idx[j]![0]! : j]!;
            return [
              m[0]! * x! + m[4]! * y! + m[8]! * z! + m[12]!,
              m[1]! * x! + m[5]! * y! + m[9]! * z! + m[13]!,
              m[2]! * x! + m[6]! * y! + m[10]! * z! + m[14]!,
            ];
          };
          const n = idx ? idx.length : pos.length;
          for (let j = 0; j + 2 < n; j += 3) tris.push([at(j), at(j + 1), at(j + 2)]);
        }
        visit(node.children, m);
      }
    };
    visit(doc.scenes?.[doc.scene ?? 0]?.nodes);
    return tris;
  } catch {
    return [];
  }
}

/**
 * The model's triangles on the ground, in local metres (east, north, up): x runs along the front, which faces
 * `bearing_deg`, and the model's origin stands at `origin`. Rotating a bearing clockwise from north.
 */
export function modelOnGround(tris: readonly Tri[], origin: [number, number], bearing_deg: number): Tri[] {
  const b = (bearing_deg * Math.PI) / 180;
  const at = ([x, y, z]: [number, number, number]): [number, number, number] => [
    origin[0] - x * Math.cos(b) + z * Math.sin(b),
    origin[1] + x * Math.sin(b) + z * Math.cos(b),
    y,
  ];
  return tris.map(([a, c, d]) => [at(a), at(c), at(d)]);
}
