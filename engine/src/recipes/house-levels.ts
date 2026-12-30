// The parts of every described house of a layer, drawn at the detail level its distance from the camera gives
// (see `levelAt`): one merged mesh per level, each drawing only the houses now at that level, so draw calls
// follow the number of levels, never the number of houses. Like `TreeLevels` it is a `THREE.LOD`, so the
// renderer updates it, and picking follows what is drawn.
import * as THREE from "three";
import type { PickedPart } from "../feature";
import type { HouseBuilt } from "../house/build";
import { levelAt } from "../scene/detail";
import type { Level } from "../scene/level";
import { surfaceTileSize, surfaceUVs } from "../surface";

/** How far the camera moves before houses are sorted into levels again, metres. */
export const MOVE_M = 2;

export interface LevelledHouse {
  owner: number;
  /** Height of the house's floor above the town's origin height, metres. */
  lift?: number;
  /** The house built at each level, 0 to 2. */
  built: [HouseBuilt, HouseBuilt, HouseBuilt];
  parts: [PickedPart[], PickedPart[], PickedPart[]];
}

interface Slice {
  /** The first triangle of each house in this level's arrays, and one past the last. */
  start: number[];
  end: number[];
  mesh: THREE.Mesh;
  /** Per drawn triangle: its place in the arrays. */
  drawnTri: number[];
  owners: number[];
  parts: (PickedPart | null)[];
  /** One index buffer for the slice's life: the drawn triangles fill its front, the draw range says how many. */
  index: THREE.BufferAttribute;
}

export class HouseLevels extends THREE.LOD {
  private slices: Slice[] = [];
  private current: (Level | null)[];
  private centres: [number, number][];
  private last: THREE.Vector3 | null = null;

  constructor(
    private houses: LevelledHouse[],
    material: THREE.Material,
    lowPower: boolean,
  ) {
    super();
    this.name = "house-parts";
    this.current = houses.map(() => null);
    this.centres = houses.map((h) => centreOf(h.built[0]));
    for (const level of [0, 1, 2] as const) this.slices.push(this.slice(level, material, lowPower));
  }

  private slice(level: Level, material: THREE.Material, lowPower: boolean): Slice {
    const pos: number[] = [];
    const col: number[] = [];
    const owners: number[] = [];
    const parts: (PickedPart | null)[] = [];
    const start: number[] = [];
    const end: number[] = [];
    for (const h of this.houses) {
      const m = h.built[level].mesh;
      start.push(owners.length);
      for (const t of m.tags) parts.push(t >= 0 ? (h.parts[level][t] ?? null) : null);
      const lift = h.lift ?? 0;
      for (let k = 0; k < m.pos.length; k++) pos.push(k % 3 === 1 ? m.pos[k]! + lift : m.pos[k]!);
      for (const x of m.col) col.push(x);
      for (let t = 0; t < m.size; t++) owners.push(h.owner);
      end.push(owners.length);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(surfaceUVs(pos, ...surfaceTileSize()), 2));
    g.computeVertexNormals();
    const index = new THREE.BufferAttribute(new Uint32Array(owners.length * 3), 1);
    index.setUsage(THREE.DynamicDrawUsage);
    g.setIndex(index);
    g.setDrawRange(0, 0);
    const mesh = new THREE.Mesh(g, material);
    mesh.name = `house-parts-L${level}`;
    mesh.castShadow = !lowPower;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.add(mesh);
    return { start, end, mesh, drawnTri: [], owners, parts, index };
  }

  /** The meshes to pick on, and which house and part a face of each belongs to. */
  pickables() {
    return this.slices.map((s) => ({
      mesh: s.mesh,
      owner: (face: number) => (s.drawnTri[face] === undefined ? -1 : (s.owners[s.drawnTri[face]!] ?? -1)),
      part: (face: number) => (s.drawnTri[face] === undefined ? null : (s.parts[s.drawnTri[face]!] ?? null)),
    }));
  }

  /** The level each house is drawn at now, in input order. */
  drawnLevels(): (Level | null)[] {
    return [...this.current];
  }

  /** Sorts every house into its level for an eye at (x, z) in this object's own frame; null puts all at 0. */
  partition(eye: [number, number] | null) {
    const chosen: number[][] = [[], [], []];
    let changed = false;
    this.houses.forEach((_, i) => {
      const c = this.centres[i]!;
      const d = eye ? Math.hypot(c[0] - eye[0], c[1] - eye[1]) : 0;
      const before = this.current[i];
      const level = levelAt(d, before!);
      if (level !== before) changed = true;
      this.current[i] = level;
      chosen[level]!.push(i);
    });
    // Nothing moved between levels: the index buffers stay as they are.
    if (!changed) return;
    this.slices.forEach((s, level) => {
      s.drawnTri = [];
      for (const i of chosen[level]!) for (let t = s.start[i]!; t < s.end[i]!; t++) s.drawnTri.push(t);
      const index = s.index.array as Uint32Array;
      s.drawnTri.forEach((t, n) => {
        index[n * 3] = t * 3;
        index[n * 3 + 1] = t * 3 + 1;
        index[n * 3 + 2] = t * 3 + 2;
      });
      s.index.needsUpdate = true;
      s.mesh.geometry.setDrawRange(0, s.drawnTri.length * 3);
      s.mesh.visible = s.drawnTri.length > 0;
    });
  }

  override update(camera: THREE.Camera) {
    const at = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    this.worldToLocal(at);
    if (this.last && this.last.distanceTo(at) < MOVE_M) return;
    this.last = at;
    this.partition([at.x, at.z]);
  }
}

/** Where a house stands in its frame: the middle of its triangles, east and south. */
function centreOf(b: HouseBuilt): [number, number] {
  const p = b.mesh.pos;
  if (!p.length) return [0, 0];
  let x = 0;
  let z = 0;
  for (let i = 0; i < p.length; i += 3) {
    x += p[i]!;
    z += p[i + 2]!;
  }
  const n = p.length / 3;
  return [x / n, z / n];
}
