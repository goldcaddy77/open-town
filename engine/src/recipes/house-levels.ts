// The parts of every described house of a layer, drawn at the detail level its distance from the camera gives
// (see `levelAt`): one merged mesh per level, tile pattern and 50 m cell, each drawing only the houses now at that level, so draw calls
// follow the levels, patterns and cells, never the number of houses. A cell has its own bounds and is frustum culled, so a shadow
// camera skips the cells outside its box. Like `TreeLevels` it is a `THREE.LOD`, so the
// renderer updates it, and picking follows what is drawn.
import * as THREE from "three";
import type { PickedPart } from "../feature";
import type { HouseBuilt } from "../house/build";
import type { TilePattern } from "../materials";
import { compactNormals, indexArray, unitBytes } from "../render/compact";
import { windowLitAtNight } from "../render/window-glass";
import { cellKey, levelAt } from "../scene/detail";
import type { Level } from "../scene/level";
import { patternOf, surfaceTileSize, surfaceUVs, wallPattern } from "../surface";

/** The tile of a part: a wall part takes its material's tile, any other the tile of its kind. */
const partPattern = (part: { kind: string; material?: unknown }): TilePattern =>
  part.kind === "wall" ? wallPattern(part.material) : patternOf(part.kind);

/** How far the camera moves before houses are sorted into levels again, metres. */
export const MOVE_M = 2;

export interface LevelledHouse {
  owner: number;
  /** The house's own key: it picks which of its windows are lit at night (`windowLitAtNight`). */
  key?: string;
  /** Height of the house's floor above the town's origin height, metres. */
  lift?: number;
  /** The house built at each level, 0 to 2. */
  built: [HouseBuilt, HouseBuilt, HouseBuilt];
  parts: [PickedPart[], PickedPart[], PickedPart[]];
  /** Wall and roof triangles of the house's shell, drawn at levels 0 and 1 from the merged building meshes. */
  shellTriangles?: number;
  /** The same at level 2, where a wall is one flat face (`ShellLevels`); the near count where it is not given. */
  farShellTriangles?: number;
}

interface Slice {
  level: Level;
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
    /**
     * One material, or the material of each pattern: a part takes the tile of its kind. `glass` says the near meshes of
     * the pattern hold panes of glass: they carry the `aPaneRel` and `aPaneSize` attributes (see `render/window-glass`),
     * as halves of a float, a few bytes a vertex. Rooms show within 45 m, so only level 0 has them.
     */
    material: THREE.Material | ((pattern: TilePattern, glass: boolean) => THREE.Material),
    lowPower: boolean,
  ) {
    super();
    this.name = "house-parts";
    this.current = houses.map(() => null);
    this.centres = houses.map((h) => centreOf(h.built[0]));
    // One mesh per level, pattern and cell drawn: the count follows those, never the number of houses.
    const patterns = new Set<TilePattern>();
    for (const h of houses)
      for (const b of h.built) for (const d of b.drawn) patterns.add(partPattern(d.part));
    // The patterns with a pane of glass in them: only their level 0 meshes carry the pane attributes.
    const glassy = new Set<TilePattern>();
    for (const h of houses)
      for (const b of h.built)
        b.mesh.panes.forEach((pane, t) => {
          const tag = b.mesh.tags[t] ?? -1;
          const part = tag >= 0 ? b.drawn[tag]?.part : undefined;
          if (pane) glassy.add(part ? partPattern(part) : patternOf(""));
        });
    if (!patterns.size) patterns.add(patternOf(""));
    const cells = new Map<string, number[]>();
    this.centres.forEach((c, i) => {
      const key = cellKey(c[0], c[1]);
      const list = cells.get(key);
      if (list) list.push(i);
      else cells.set(key, [i]);
    });
    // A level, pattern and cell with no triangle has no mesh: level 2 draws no parts, and a cell holds few patterns.
    for (const level of [0, 1, 2] as const)
      for (const pattern of patterns)
        for (const [cell, members] of cells) {
          const made = this.slice(
            level,
            pattern,
            cell,
            new Set(members),
            level === 0 && glassy.has(pattern),
            (glass) => (typeof material === "function" ? material(pattern, glass) : material),
            lowPower,
          );
          if (made) this.slices.push(made);
        }
  }

  private slice(
    level: Level,
    pattern: TilePattern,
    cell: string,
    members: Set<number>,
    glass: boolean,
    material: (glass: boolean) => THREE.Material,
    lowPower: boolean,
  ): Slice | null {
    const pos: number[] = [];
    const col: number[] = [];
    // Per vertex, only where the pattern has glass up close: the pane's middle as an offset from the vertex, and its size; zeros where there is none.
    const paneRel: number[] = [];
    const paneSize: number[] = [];
    const paneNight: number[] = [];
    const owners: number[] = [];
    const parts: (PickedPart | null)[] = [];
    const start: number[] = [];
    const end: number[] = [];
    this.houses.forEach((h, i) => {
      const m = h.built[level].mesh;
      const drawn = h.built[level].drawn;
      start.push(owners.length);
      const lift = h.lift ?? 0;
      for (let t = 0; t < (members.has(i) ? m.size : 0); t++) {
        const tag = m.tags[t] ?? -1;
        const part = tag >= 0 ? drawn[tag]?.part : undefined;
        if ((part ? partPattern(part) : patternOf("")) !== pattern) continue;
        parts.push(tag >= 0 ? (h.parts[level][tag] ?? null) : null);
        for (let k = t * 9; k < t * 9 + 9; k++) {
          pos.push(k % 3 === 1 ? m.pos[k]! + lift : m.pos[k]!);
          col.push(m.col[k]!);
        }
        if (glass) {
          const pane = m.panes[t] ?? null;
          for (let v = 0; v < 3; v++) {
            const k = (t * 3 + v) * 3;
            if (pane) {
              paneRel.push(pane.mid[0] - m.pos[k]!, pane.mid[1] - m.pos[k + 1]!, pane.mid[2] - m.pos[k + 2]!);
              paneSize.push(pane.halfW, pane.halfH, pane.seed, pane.sill);
              paneNight.push(windowLitAtNight(h.key ?? "", pane.seed) ? 1 : 0);
            } else {
              paneRel.push(0, 0, 0);
              paneSize.push(0, 0, 0, 0);
              paneNight.push(0);
            }
          }
        }
        owners.push(h.owner);
      }
      end.push(owners.length);
    });
    if (!owners.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    // Within 60 m (level 0) the colours and normals stay whole floats; from 60 m out they are bytes, a step under 0.4%.
    g.setAttribute("color", level === 0 ? new THREE.Float32BufferAttribute(col, 3) : unitBytes(col, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(surfaceUVs(pos, ...surfaceTileSize(pattern)), 2));
    if (glass) {
      g.setAttribute("aPaneRel", new THREE.Float16BufferAttribute(paneRel, 3));
      g.setAttribute("aPaneSize", new THREE.Float16BufferAttribute(paneSize, 4));
      g.setAttribute("aPaneNight", new THREE.Float16BufferAttribute(paneNight, 1));
    }
    g.computeVertexNormals();
    if (level > 0) compactNormals(g);
    const index = new THREE.BufferAttribute(indexArray(owners.length * 3, owners.length * 3), 1);
    index.setUsage(THREE.DynamicDrawUsage);
    g.setIndex(index);
    g.setDrawRange(0, 0);
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, material(glass));
    mesh.name = `house-parts-L${level}-${pattern}-${cell}`;
    mesh.castShadow = !lowPower;
    mesh.receiveShadow = true;
    // Culled on the cell's bounds, by the picture and by every shadow camera: a cell outside a shadow box is not drawn into its map.
    mesh.frustumCulled = true;
    mesh.visible = false;
    this.add(mesh);
    return { level, start, end, mesh, drawnTri: [], owners, parts, index };
  }

  /** The meshes to pick on, and which house and part a face of each belongs to. */
  pickables() {
    return this.slices.map((s) => ({
      mesh: s.mesh,
      owner: (face: number) => (s.drawnTri[face] === undefined ? -1 : (s.owners[s.drawnTri[face]!] ?? -1)),
      part: (face: number) => (s.drawnTri[face] === undefined ? null : (s.parts[s.drawnTri[face]!] ?? null)),
    }));
  }

  /** The most triangles any one house has at each level, 0 to 2: its parts plus its shell. */
  worstHome(): [number, number, number] {
    const worst: [number, number, number] = [0, 0, 0];
    for (const h of this.houses)
      for (const l of [0, 1, 2] as const)
        worst[l] = Math.max(
          worst[l],
          h.built[l].mesh.size +
            (l === 2 ? (h.farShellTriangles ?? h.shellTriangles ?? 0) : (h.shellTriangles ?? 0)),
        );
    return worst;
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
    this.slices.forEach((s) => {
      s.drawnTri = [];
      for (const i of chosen[s.level]!) for (let t = s.start[i]!; t < s.end[i]!; t++) s.drawnTri.push(t);
      const index = s.index.array as Uint16Array | Uint32Array;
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

  /** Forgets where the eye was and each house's level, so the next update sorts afresh with no hysteresis. */
  reset() {
    this.last = null;
    this.current = this.houses.map(() => null);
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
