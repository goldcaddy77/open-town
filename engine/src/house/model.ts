// Finished house models: a mesh from the release, stood on its spot in place of the building's estimated shape.
// Houses are merged into one mesh a pattern, so more houses never mean more draw calls. See docs/house-models.md.
import type { ChunkFeature, HouseModel, Pattern, Projector } from "@opentown/contracts";
import * as THREE from "three";
import type { PickedPart } from "../feature";
import { type Cut, insidePolygon, type Pt } from "../ground";
import { pointOf, ringsOf } from "../recipes/types";
import { patternMaterial, patternSize } from "./model-finishes";
import { partSentence } from "./words";

export interface ModelMesh {
  finish: string;
  /** Metres, in the model's own frame. */
  pos: Float32Array;
  nor: Float32Array;
  index: ArrayLike<number>;
}

export interface LoadedModel {
  spec: HouseModel;
  meshes: ModelMesh[];
}

/** Reads a GLB's meshes. The reader is fetched only by a town that has a model. */
export async function readModel(spec: HouseModel, glb: ArrayBuffer): Promise<LoadedModel> {
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
    import("three/examples/jsm/loaders/GLTFLoader.js"),
    import("three/examples/jsm/libs/meshopt_decoder.module.js"),
  ]);
  const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(glb, "");
  scene.updateMatrixWorld(true);
  const meshes: ModelMesh[] = [];
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const finish = (o.material as THREE.Material).name;
    if (!Object.hasOwn(spec.finishes, finish)) throw new Error(`a model's mesh has no finish ${finish}`);
    const P = o.geometry.getAttribute("position") as THREE.BufferAttribute;
    const N = o.geometry.getAttribute("normal") as THREE.BufferAttribute;
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(o.matrixWorld);
    const pos = new Float32Array(P.count * 3);
    const nor = new Float32Array(P.count * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i < P.count; i++) {
      v.fromBufferAttribute(P, i)
        .applyMatrix4(o.matrixWorld)
        .toArray(pos, i * 3);
      v.fromBufferAttribute(N, i)
        .applyMatrix3(normalMatrix)
        .normalize()
        .toArray(nor, i * 3);
    }
    const index = o.geometry.index?.array ?? Uint32Array.from({ length: P.count }, (_, i) => i);
    meshes.push({ finish, pos, nor, index });
  });
  if (!meshes.some((m) => m.index.length)) throw new Error("a model draws nothing");
  if (!standsLikeAHouse(meshes))
    throw new Error("a model is not a house standing at its own origin, in metres");
  return { spec, meshes };
}

/** False for a mesh in the wrong units or left where it was made: the building it replaces would seem to vanish. */
function standsLikeAHouse(meshes: ModelMesh[]): boolean {
  const lo = [0, 1, 2].map(() => Number.POSITIVE_INFINITY);
  const hi = [0, 1, 2].map(() => Number.NEGATIVE_INFINITY);
  for (const { pos, index } of meshes)
    for (const i of Array.from(index))
      for (const k of [0, 1, 2]) {
        lo[k] = Math.min(lo[k]!, pos[i * 3 + k]!);
        hi[k] = Math.max(hi[k]!, pos[i * 3 + k]!);
      }
  const near = (k: number) => lo[k]! <= 10 && hi[k]! >= -10 && hi[k]! - lo[k]! <= 300;
  const wide = Math.max(hi[0]! - lo[0]!, hi[2]! - lo[2]!) >= 2;
  return near(0) && near(2) && wide && lo[1]! <= 2 && lo[1]! >= -20 && hi[1]! >= 2 && hi[1]! <= 300;
}

/** From the model's frame (x along the front, z out of it) to local metres, east and north. */
export function modelPoint(spec: HouseModel, frame: Projector): (x: number, z: number) => Pt {
  const [e, n] = frame.toLocal(spec.at[0], spec.at[1], 0);
  const b = (spec.front_bearing_deg * Math.PI) / 180;
  return (x, z) => [e - x * Math.cos(b) + z * Math.sin(b), n + x * Math.sin(b) + z * Math.cos(b)];
}

/** How far past the drive's paving the curb still drops, metres: it may stop just short of the curb. */
const TO_CURB_M = 1;
/** A town's tree this close to one the model draws is the same tree, metres. */
const SAME_TREE_M = 1.5;
/** The apron lies this far above the ground: over the grass, under a raised sidewalk. */
const APRON_LIFT_M = 0.03;

/** The ground a model's drive opens, and the outline a road's curb drops for. */
export function modelDrive(spec: HouseModel, frame: Projector): { cut: Cut; ring: Pt[] } | null {
  if (!spec.drive) return null;
  const at = modelPoint(spec, frame);
  const { x, z, drop_m } = spec.drive;
  const mid = (x[0] + x[1]) / 2;
  const outline = (end: number): Pt[] => [at(x[0], z[0]), at(x[1], z[0]), at(x[1], end), at(x[0], end)];
  return {
    cut: { polygon: outline(z[1]), from: at(mid, z[1]), to: at(mid, z[0]), sill_m: -drop_m, lined: true },
    ring: outline(z[1] + spec.drive.apron_m + TO_CURB_M),
  };
}

/** Whether a feature of the town is something a model already draws: its drive, or one of its trees. */
export function modelDoubles(models: Iterable<LoadedModel>, frame: Projector) {
  const drives: Cut[] = [];
  const trees: Pt[] = [];
  for (const { spec } of models) {
    const drive = modelDrive(spec, frame);
    if (drive) drives.push(drive.cut);
    trees.push(...spec.trees.map(([x, z]) => modelPoint(spec, frame)(x, z)));
  }
  return (kind: string, f: ChunkFeature): boolean => {
    if (kind === "tree") {
      const p = pointOf(f, frame);
      return !!p && trees.some((t) => Math.hypot(t[0] - p[0], t[1] - p[1]) < SAME_TREE_M);
    }
    if (kind !== "driveway") return false;
    return ringsOf(f, frame).some((ring) => {
      const middle = (k: 0 | 1) => {
        const v = ring.map((p) => p[k]);
        return (Math.min(...v) + Math.max(...v)) / 2;
      };
      return drives.some((d) => insidePolygon(d.polygon, middle(0), middle(1)));
    });
  };
}

/** The level paving from the end of a model's drive to the street. */
function apronMesh(spec: HouseModel): ModelMesh[] {
  if (!spec.drive?.apron_m) return [];
  const { x, z, apron_m, finish } = spec.drive;
  const [y, z0, z1] = [APRON_LIFT_M, z[1] - 0.05, z[1] + apron_m];
  const pos = new Float32Array([x[0], y, z1, x[1], y, z1, x[1], y, z0, x[0], y, z0]);
  const nor = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
  return [{ finish, pos, nor, index: [0, 1, 2, 0, 2, 3] }];
}

/** Texture coordinates in metres: along a wall and up it, or flat on level ground. */
function layPattern(
  pos: ArrayLike<number>,
  nor: ArrayLike<number>,
  i: number,
  size: number,
): [number, number] {
  const [x, y, z] = [pos[i]!, pos[i + 1]!, pos[i + 2]!];
  const [nx, ny, nz] = [nor[i]!, nor[i + 1]!, nor[i + 2]!];
  const steep = Math.sqrt(Math.max(0, 1 - ny * ny));
  if (steep < 0.12) return [x / size, -z / size];
  const along = Math.abs(nx) > Math.abs(nz) ? -z * Math.sign(nx) : x * Math.sign(nz);
  return [along / size, y / steep / size];
}

export interface PlacedModel {
  /** Which feature of the layer it draws. */
  owner: number;
  model: LoadedModel;
  /** Height of the ground it stands on, metres. */
  ground: number;
}

export interface ModelPickable {
  mesh: THREE.Mesh;
  owner(face: number): number;
  part(face: number): PickedPart | null;
}

export function buildModels(
  placed: PlacedModel[],
  frame: Projector,
  material: (p: Pattern) => THREE.Material = patternMaterial,
): { object: THREE.Group; pickables: ModelPickable[] } {
  interface Batch {
    pos: number[];
    nor: number[];
    col: number[];
    uv: number[];
    index: number[];
    owners: number[];
    parts: PickedPart[];
  }
  const batches = new Map<Pattern, Batch>();
  const object = new THREE.Group();
  object.name = "house-models";
  for (const { owner, model, ground } of placed) {
    const { spec } = model;
    const at = modelPoint(spec, frame);
    const [e, n] = at(0, 0);
    const world = new THREE.Matrix4()
      .makeRotationY(Math.PI - (spec.front_bearing_deg * Math.PI) / 180)
      .setPosition(e, ground, -n);
    for (const m of [...model.meshes, ...apronMesh(spec)]) {
      const f = spec.finishes[m.finish]!;
      let b = batches.get(f.pattern);
      if (!b) {
        b = { pos: [], nor: [], col: [], uv: [], index: [], owners: [], parts: [] };
        batches.set(f.pattern, b);
      }
      const base = b.pos.length / 3;
      const color = new THREE.Color(f.color);
      const size = patternSize(f.pattern);
      const v = new THREE.Vector3();
      for (let i = 0; i < m.pos.length; i += 3) {
        v.fromArray(m.pos, i).applyMatrix4(world);
        b.pos.push(v.x, v.y, v.z);
        v.fromArray(m.nor, i).transformDirection(world);
        b.nor.push(v.x, v.y, v.z);
        b.col.push(color.r, color.g, color.b);
        b.uv.push(...layPattern(m.pos, m.nor, i, size));
      }
      const part = (estimated: boolean): PickedPart => ({
        id: m.finish,
        title: f.title,
        how: partSentence({ p: [estimated ? "estimated" : f.method, "medium", null, "own"] }),
        estimated,
      });
      const known = part(f.method === "estimated");
      const unseen = part(true);
      for (let t = 0; t < m.index.length; t += 3) {
        let z = 0;
        for (let k = 0; k < 3; k++) {
          const i = m.index[t + k]!;
          z += m.pos[i * 3 + 2]! / 3;
          b.index.push(base + i);
        }
        b.owners.push(owner);
        b.parts.push(spec.seen_from_z !== undefined && z < spec.seen_from_z ? unseen : known);
      }
    }
    for (const mark of spec.marks) {
      const [me, mn] = at(mark.at[0], mark.at[2]);
      const plate = markMesh(mark.text, mark.size_m);
      if (!plate) continue;
      plate.rotation.y = Math.PI - (spec.front_bearing_deg * Math.PI) / 180;
      plate.position.set(me, ground + mark.at[1], -mn);
      object.add(plate);
    }
  }
  const pickables: ModelPickable[] = [];
  for (const [pattern, b] of batches) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(b.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(b.nor, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(b.col, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(b.uv, 2));
    g.setIndex(b.index);
    const mesh = new THREE.Mesh(g, material(pattern));
    mesh.name = `house-models-${pattern}`;
    mesh.castShadow = mesh.receiveShadow = true;
    object.add(mesh);
    pickables.push({ mesh, owner: (i) => b.owners[i] ?? -1, part: (i) => b.parts[i] ?? null });
  }
  return { object, pickables };
}

/** Dark text on nothing, for a house number; null where there is no page to draw it on. */
function markMesh(text: string, size: number): THREE.Mesh | null {
  if (typeof document === "undefined") return null;
  const el = document.createElement("canvas");
  el.width = el.height = 128;
  const c = el.getContext("2d")!;
  c.font = "italic 600 92px Georgia, serif";
  c.fillStyle = "#15171a";
  c.textAlign = "center";
  c.fillText(text, 64, 96, 124);
  const map = new THREE.CanvasTexture(el);
  map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.MeshBasicMaterial({ map, transparent: true }),
  );
}
