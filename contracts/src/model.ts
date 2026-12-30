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
      method: z.enum(METHODS),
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

/** Reads a claim, and checks that the mesh is a GLB whose every material has a finish. Throws with the reason. */
export function readModelClaim(raw: unknown): HouseModelClaim {
  const model = HouseModelClaim.parse(raw);
  const bytes = bytesOfBase64(model.glb);
  const view = new DataView(bytes.buffer);
  if (bytes.length < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(8, true) !== bytes.length)
    throw new Error("the mesh is not a whole GLB file");
  const doc = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true)))) as {
    materials?: { name?: string }[];
    meshes?: { primitives: { material?: number }[] }[];
  };
  for (const mesh of doc.meshes ?? [])
    for (const p of mesh.primitives) {
      const name = p.material === undefined ? undefined : doc.materials?.[p.material]?.name;
      if (!name || !model.finishes[name])
        throw new Error(`the mesh names no known finish: ${name ?? "none"}`);
    }
  if (model.drive?.apron_m && !model.finishes[model.drive.finish])
    throw new Error(`the drive names no known finish: ${model.drive.finish}`);
  if (!doc.meshes?.length) throw new Error("the mesh is empty");
  return model;
}
