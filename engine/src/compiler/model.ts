// A described house as a finished house model: the same `house.model` value a pack may claim (contracts/src/model.ts),
// so the page keeps one way to draw a real house. The near version is written: what a walker close by sees, with
// every part and finish the plan asks for. Pure and deterministic: the same plan and description give the same bytes.
import type { HouseModelClaim, Method, Pattern } from "@opentown/contracts";
import { compileHouse, faceAt, garageDrive, type Palette } from "./compile";
import { assertFinished, FINISHES, type FinishName, type Mesh, triangles } from "./mesh";
import { tierMesh } from "./pack";
import { readDescription, readPlan } from "./plan";

/** What a tap calls each finish. */
const TITLES: Record<FinishName, string> = {
  wall: "Siding",
  wall2: "Upper siding",
  stone: "Stone",
  block: "Block",
  trim: "Trim",
  roof: "Roof",
  door: "Door",
  shutter: "Shutters and vents",
  foundation: "Foundation",
  porch_floor: "Steps and porch floor",
  railing: "Railing",
  garage: "Garage door",
  glass: "Glass",
  fence: "Fence",
  leaf: "Leaves",
  trunk: "Trunk",
  light: "Lamp",
  walk: "Walk",
  hedge: "Hedge and shrubs",
  drive: "Drive",
  door2: "Door",
  chimney: "Chimney",
  garage2: "Garage door",
  bed: "Planting bed",
  metal: "Mailbox, vent pipe, path light or drain",
  utility: "Meter, air conditioner or electric service",
  leaf2: "Leaves",
};

/** The pattern a finish takes when the description names none. */
const DEFAULT_PATTERN: Partial<Record<FinishName, Pattern>> = {
  glass: "glass",
  leaf: "leaf",
  leaf2: "leaf",
  hedge: "leaf",
};

/** One GLB: a material a finish, each with its triangles welded into an indexed primitive. */
export function glbOfMesh(m: Mesh): { glb: Uint8Array; finishes: FinishName[] } {
  const used = [...new Set(m.finish)].sort((a, b) => a - b);
  const chunks: ArrayBuffer[] = [];
  const views: { byteOffset: number; byteLength: number; target: number }[] = [];
  const accessors: unknown[] = [];
  let offset = 0;
  const put = (data: Float32Array | Uint32Array, target: number) => {
    const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    chunks.push(bytes);
    views.push({ byteOffset: offset, byteLength: bytes.byteLength, target });
    offset += bytes.byteLength;
    return views.length - 1;
  };
  const n = triangles(m);
  const kept: number[] = [];
  const made = used.map((f) => {
    const key = new Map<string, number>();
    const pos: number[] = [];
    const nor: number[] = [];
    const index: number[] = [];
    for (let t = 0; t < n; t++) {
      if (m.finish[t] !== f) continue;
      const p = m.pos.subarray(t * 9, t * 9 + 9);
      const ux = p[3]! - p[0]!;
      const uy = p[4]! - p[1]!;
      const uz = p[5]! - p[2]!;
      const vx = p[6]! - p[0]!;
      const vy = p[7]! - p[1]!;
      const vz = p[8]! - p[2]!;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len === 0) continue;
      const nn = [nx / len, ny / len, nz / len].map((x) => Math.round(x * 1000) / 1000);
      for (let k = 0; k < 3; k++) {
        const id = `${p[k * 3]},${p[k * 3 + 1]},${p[k * 3 + 2]},${nn.join(",")}`;
        let at = key.get(id);
        if (at === undefined) {
          at = pos.length / 3;
          key.set(id, at);
          pos.push(p[k * 3]!, p[k * 3 + 1]!, p[k * 3 + 2]!);
          nor.push(...nn);
        }
        index.push(at);
      }
    }
    // A finish whose triangles all collapse to nothing has no primitive to write.
    if (index.length === 0) return null;
    const material = kept.length;
    kept.push(f);
    // Looped, not spread into Math.min: a dense finish would overflow the call stack.
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i++) {
      const k = i % 3;
      if (pos[i]! < lo[k]!) lo[k] = pos[i]!;
      if (pos[i]! > hi[k]!) hi[k] = pos[i]!;
    }
    const at = (data: number[], type: "VEC3", extra: object) => {
      accessors.push({
        bufferView: put(new Float32Array(data), 34962),
        componentType: 5126,
        count: data.length / 3,
        type,
        ...extra,
      });
      return accessors.length - 1;
    };
    const position = at(pos, "VEC3", {
      min: lo,
      max: hi,
    });
    const normal = at(nor, "VEC3", {});
    accessors.push({
      bufferView: put(new Uint32Array(index), 34963),
      componentType: 5125,
      count: index.length,
      type: "SCALAR",
    });
    return {
      name: FINISHES[f]!,
      primitives: [
        { material, attributes: { POSITION: position, NORMAL: normal }, indices: accessors.length - 1 },
      ],
    };
  });
  const meshes = made.filter((x) => x !== null);
  const doc = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: meshes.map((_, i) => i) }],
    nodes: meshes.map((_, mesh) => ({ mesh })),
    meshes,
    materials: meshes.map((x) => ({ name: x.name })),
    accessors,
    bufferViews: views.map((v) => ({ buffer: 0, ...v })),
    buffers: [{ byteLength: offset }],
  };
  let json = JSON.stringify(doc);
  while (json.length % 4) json += " ";
  const out = new Uint8Array(12 + 8 + json.length + 8 + offset);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, json.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(new TextEncoder().encode(json), 20);
  const bin = 20 + json.length;
  dv.setUint32(bin, offset, true);
  dv.setUint32(bin + 4, 0x004e4942, true);
  let at = bin + 8;
  for (const c of chunks) {
    out.set(new Uint8Array(c), at);
    at += c.byteLength;
  }
  return { glb: out, finishes: kept.map((f) => FINISHES[f]!) };
}

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

export interface Place {
  /** Longitude and latitude where the plan's origin stands. */
  at: [number, number];
  front_bearing_deg: number;
  /** How the house is known: what a tap says of it. */
  method: Exclude<Method, "seen">;
}

/** A plan and a description as the finished model a pack could have claimed. */
export function compileModel(planRaw: unknown, descRaw: unknown, place: Place): HouseModelClaim {
  const plan = readPlan(planRaw);
  const d = readDescription(descRaw);
  if (plan.garages.length > 1)
    throw new Error("a house model has one drive: the plan has more than one garage");
  const { mesh, palette } = compileHouse(plan, d);
  assertFinished(mesh, plan.id);
  const { glb, finishes } = glbOfMesh(tierMesh(mesh, 0));
  const unknown = d.estimated.filter((f) => !finishes.includes(f as FinishName));
  if (unknown.length) throw new Error(`estimated names what nothing wears: ${unknown.join(", ")}`);
  const out: Record<string, HouseModelClaim["finishes"][string]> = {};
  for (const f of finishes)
    out[f] = {
      color: (palette as Palette)[f],
      pattern: d.pattern[f as keyof typeof d.pattern] ?? DEFAULT_PATTERN[f] ?? "plain",
      title: TITLES[f],
      method: d.estimated.includes(f) ? "estimated" : place.method,
    };
  const garage = plan.garages[0];
  const drive = garage && garageDrive(garage, plan);
  return {
    v: 1,
    at: place.at,
    front_bearing_deg: place.front_bearing_deg,
    finishes: out,
    glb: base64(glb),
    trees: plan.yard.trees.map((t) => [t.x, t.z] as [number, number]),
    marks: plan.numbers.map((n) => {
      const b = plan.blocks.find((x) => x.id === n.block)!;
      const face = Math.max(n.out, faceAt(plan, n.block, n.side, b.w, n.at * b.w, n.y - n.size / 2, n.size));
      const at = [b.x + n.at * b.w, n.y, b.z + b.d + 0.03 + face].map((v) => Math.round(v * 1000) / 1000);
      return { text: d.numbers[n.id]!, at: at as [number, number, number], size_m: n.size };
    }),
    ...(d.seen_from_z === undefined ? {} : { seen_from_z: d.seen_from_z }),
    ...(garage && drive
      ? { drive: { x: drive.x, z: drive.z, drop_m: garage.drop_m, apron_m: garage.apron_m, finish: "drive" } }
      : {}),
  };
}
