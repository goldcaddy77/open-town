// A finished house model: a mesh drawn elsewhere (by Pascal's part code, say) that stands in for a building's
// estimated shape. A pack claims it as `house.model`; the release carries the mesh as its own file, so a
// chunk stays small. The mesh has one material a finish; this value says what each finish looks like and how it is known.
import { z } from "zod";
import { METHODS } from "./vocab";

/** Surface patterns the engine draws by code. `leaf` is plain and two sided. */
export const PATTERNS = [
  "plain",
  "clapboard",
  "shake",
  "shingle",
  "louver",
  "fieldstone",
  "block",
  "brick",
  "paver",
  "asphalt",
  "glass",
  "metal",
  "leaf",
] as const;
export type Pattern = (typeof PATTERNS)[number];

const m = z.number().finite();
const span = z.tuple([m, m]).refine(([a, b]) => a < b, "a span runs from low to high");

const Placed = z.object({
  v: z.literal(1),
  /** Where the model's origin stands: longitude, latitude. */
  at: z.tuple([m, m]),
  /** The bearing its front (+z in the mesh) faces, degrees. The mesh is metres: x along the front, y up from the ground. */
  front_bearing_deg: m,
  /** By material name in the mesh. */
  finishes: z.record(
    z.string(),
    z.object({
      color: z.string().regex(/^#[0-9a-f]{6}$/i),
      pattern: z.enum(PATTERNS).default("plain"),
      /** What a tap calls it. */
      title: z.string().min(1),
      /** Not `seen`: that says who looked and when, which a claim of its own says. */
      method: z.enum(METHODS).exclude(["seen"]),
    }),
  ),
  /** Surfaces behind this z were in no photo: a tap calls them estimated, whatever their finish says. */
  seen_from_z: m.optional(),
  /**
   * A drive in the mesh that runs down to a garage: the ground opens over it. z runs from the house to the street.
   * `apron_m` paves on from there to the street, level, in the finish `drive` names.
   */
  drive: z
    .object({
      x: span,
      z: span,
      drop_m: m.min(0.15).max(4),
      apron_m: m.min(0).max(20).default(0),
      finish: z.string().default("drive"),
    })
    .optional(),
  /** Trees in the mesh that the town's list may hold too, as x and z: the town's copy is not drawn. */
  trees: z.array(z.tuple([m, m])).default([]),
  /** Short text on the front (house numbers), centred at a point, facing the front. */
  marks: z
    .array(z.object({ text: z.string().min(1).max(6), at: z.tuple([m, m, m]), size_m: m.positive().max(1) }))
    .default([]),
});

/** What a pack claims: the mesh is a GLB, in base64. */
export const HouseModelClaim = Placed.extend({ glb: z.string().min(1) });
export type HouseModelClaim = z.infer<typeof HouseModelClaim>;

/** What a release says: the mesh is a file `{ "glb": base64 }` beside the chunks. */
export const HouseModel = Placed.extend({
  mesh: z.object({ url: z.string(), sha256: z.string().length(64), bytes: z.number().int() }),
});
export type HouseModel = z.infer<typeof HouseModel>;

export function bytesOfBase64(text: string): Uint8Array<ArrayBuffer> {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];
export interface Box {
  lo: Vec3;
  hi: Vec3;
}
export const emptyBox = (): Box => ({
  lo: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
  hi: [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
});
export function growBox({ lo, hi }: Box, p: ArrayLike<number>, at = 0): void {
  for (const k of [0, 1, 2] as const) {
    lo[k] = Math.min(lo[k], p[at + k]!);
    hi[k] = Math.max(hi[k], p[at + k]!);
  }
}

/**
 * False for a mesh in the wrong units or left where it was made: the building it replaces would seem to vanish.
 * Metres: it comes within 10 of its origin, is 2 wide or more, and stands on the ground at least 2 tall.
 */
export function standsLikeAHouse({ lo, hi }: Box): boolean {
  const near = (k: 0 | 2) => lo[k] <= 10 && hi[k] >= -10 && hi[k] - lo[k] <= 300;
  const wide = Math.max(hi[0] - lo[0], hi[2] - lo[2]) >= 2;
  return near(0) && near(2) && wide && lo[1] <= 2 && lo[1] >= -20 && hi[1] >= 2 && hi[1] <= 300;
}
export const NOT_A_HOUSE = "the mesh is not a house standing at its own origin, in metres";

/** A glTF node's own matrix, by columns. */
function matrixOf(n: GlbNode): number[] {
  if (n.matrix) return n.matrix;
  const [x, y, z, w]: Quat = n.rotation ?? [0, 0, 0, 1];
  const [a, b, c]: Vec3 = n.scale ?? [1, 1, 1];
  // biome-ignore format: one column a line
  return [
    (1 - 2 * (y * y + z * z)) * a, 2 * (x * y + z * w) * a, 2 * (x * z - y * w) * a, 0,
    2 * (x * y - z * w) * b, (1 - 2 * (x * x + z * z)) * b, 2 * (y * z + x * w) * b, 0,
    2 * (x * z + y * w) * c, 2 * (y * z - x * w) * c, (1 - 2 * (x * x + y * y)) * c, 0,
    ...(n.translation ?? [0, 0, 0]), 1,
  ];
}
const times = (a: number[], b: number[]) =>
  Array.from({ length: 16 }, (_, i) =>
    [0, 1, 2, 3].reduce((s, k) => s + a[k * 4 + (i % 4)]! * b[i - (i % 4) + k]!, 0),
  );
/** What a whole number stands for in a normalized accessor, by component type. */
const NORMALIZED: Record<number, number> = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };

interface GlbNode {
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: Quat;
  scale?: Vec3;
}
interface GlbDoc {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: GlbNode[];
  accessors?: { componentType: number; normalized?: boolean; min?: number[]; max?: number[] }[];
  meshes?: { primitives: { material?: number; mode?: number; attributes: Record<string, number> }[] }[];
  materials?: { name?: string }[];
  images?: unknown[];
  textures?: unknown[];
  buffers?: { uri?: string; byteLength: number }[];
  extensionsRequired?: string[];
}
/** What the page can read beyond plain glTF. */
const GLB_EXTENSIONS = ["EXT_meshopt_compression", "KHR_mesh_quantization"];

/** Reads a claim, and checks that the page can draw its mesh and every material has a finish. Throws with the reason. */
export function readModelClaim(raw: unknown): HouseModelClaim {
  const model = HouseModelClaim.parse(raw);
  const bytes = bytesOfBase64(model.glb);
  const view = new DataView(bytes.buffer);
  const whole = () => {
    if (bytes.length < 28 || view.getUint32(0, true) !== 0x46546c67) return null;
    if (view.getUint32(8, true) !== bytes.length) return null;
    const json = view.getUint32(12, true);
    if (28 + json > bytes.length || 28 + json + view.getUint32(20 + json, true) > bytes.length) return null;
    const doc = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + json))) as GlbDoc;
    return (doc.buffers?.[0]?.byteLength ?? 0) <= view.getUint32(20 + json, true) ? doc : null;
  };
  const doc = whole();
  if (!doc) throw new Error("the mesh is not a whole GLB file");
  if (doc.images?.length || doc.textures?.length) throw new Error("the mesh carries a texture");
  if (doc.buffers?.some((b) => b.uri !== undefined)) throw new Error("the mesh points at another file");
  const unread = doc.extensionsRequired?.filter((x) => !GLB_EXTENSIONS.includes(x)) ?? [];
  if (unread.length) throw new Error(`the mesh needs what the page cannot read: ${unread.join(", ")}`);
  const drawn: { mesh: number; matrix: number[] }[] = [];
  const visit = (nodes: number[] = [], parent = matrixOf({})) => {
    for (const i of nodes) {
      const node = doc.nodes?.[i];
      if (!node) throw new Error("the mesh is not a whole GLB file");
      const matrix = times(parent, matrixOf(node));
      if (node.mesh !== undefined) drawn.push({ mesh: node.mesh, matrix });
      visit(node.children, matrix);
    }
  };
  visit(doc.scenes?.[doc.scene ?? 0]?.nodes);
  const primitives = drawn.flatMap(({ mesh, matrix }) =>
    (doc.meshes?.[mesh]?.primitives ?? []).map((p) => ({ ...p, matrix })),
  );
  if (!primitives.length) throw new Error("the mesh is empty");
  const box = emptyBox();
  for (const p of primitives) {
    const name = p.material === undefined ? undefined : doc.materials?.[p.material]?.name;
    if (!name || !Object.hasOwn(model.finishes, name))
      throw new Error(`the mesh names no known finish: ${name ?? "none"}`);
    if ((p.mode ?? 4) !== 4 || p.attributes.POSITION === undefined || p.attributes.NORMAL === undefined)
      throw new Error(`the mesh's ${name} is not triangles with positions and normals`);
    const { min, max, componentType, normalized } = doc.accessors?.[p.attributes.POSITION] ?? {};
    if (min?.length !== 3 || max?.length !== 3) throw new Error(`the mesh's ${name} does not say its size`);
    const unit = normalized ? (NORMALIZED[componentType!] ?? 1) : 1;
    for (let corner = 0; corner < 8; corner++) {
      const c = [0, 1, 2].map((k) => (corner & (1 << k) ? max : min)[k]! / unit);
      const m = p.matrix;
      growBox(
        box,
        [0, 1, 2].map((r) => m[r]! * c[0]! + m[4 + r]! * c[1]! + m[8 + r]! * c[2]! + m[12 + r]!),
      );
    }
  }
  if (!standsLikeAHouse(box)) throw new Error(NOT_A_HOUSE);
  if (model.drive?.apron_m && !Object.hasOwn(model.finishes, model.drive.finish))
    throw new Error(`the drive names no known finish: ${model.drive.finish}`);
  return model;
}
