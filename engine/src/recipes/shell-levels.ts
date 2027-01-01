// The walls of a layer's shells beyond 150 m. A cell whose tile meshes hold walls cut at each shaded band has a second mesh
// of the same walls, one face each; `ShellLevels` draws that one instead once the whole 50 m cell is at the farthest
// level, and the first again as the eye comes back. A cell the eye can be within 60 m of never changes. Like `HouseLevels`
// it is a `THREE.LOD`, so the renderer updates it, and it uses the same `levelAt` rule, but on the cell's nearest edge:
// a cell is flat only when every house in it is at the farthest level, so a house in the far side of a cell whose
// edge is under 150 m still has its shell in the near form.
import * as THREE from "three";
import { CELL_M, levelAt } from "../scene/detail";
import type { Level } from "../scene/geometry";
import { MOVE_M } from "./house-levels";

interface Pair {
  /** The cell's square, metres east and south. */
  x0: number;
  z0: number;
  near: THREE.Mesh;
  far: THREE.Mesh;
  /** The level last chosen, null before the first choice (no hysteresis). */
  current: Level | null;
}

export class ShellLevels extends THREE.LOD {
  private pairs: Pair[] = [];
  private last: THREE.Vector3 | null = null;

  constructor() {
    super();
    this.name = "shell-levels";
  }

  /** Draws `far` instead of `near` while the whole of `cell` ("east,south" in 50 m squares) is at the farthest level. */
  pair(cell: string, near: THREE.Mesh, far: THREE.Mesh) {
    const [cx, cz] = cell.split(",").map(Number) as [number, number];
    this.pairs.push({ x0: cx * CELL_M, z0: cz * CELL_M, near, far, current: null });
  }

  /** Which of each pair is drawn, in the order they were paired: true for the far mesh. */
  drawnFar(): boolean[] {
    return this.pairs.map((p) => p.current === 2);
  }

  /** Chooses near or far for every pair for an eye at (x, z) in this object's own frame; null puts all near. */
  partition(eye: [number, number] | null) {
    for (const p of this.pairs) {
      // The nearest point of the cell's square to the eye: every house of the cell is at least this far.
      const d = eye
        ? Math.hypot(
            Math.max(p.x0 - eye[0], 0, eye[0] - (p.x0 + CELL_M)),
            Math.max(p.z0 - eye[1], 0, eye[1] - (p.z0 + CELL_M)),
          )
        : 0;
      const far = levelAt(d, p.current) === 2;
      p.current = eye ? (far ? 2 : 1) : null;
      p.near.visible = !far;
      p.far.visible = far;
    }
  }

  /** Forgets where the eye was, so the next update chooses afresh. */
  reset() {
    this.last = null;
    this.partition(null);
  }

  override update(camera: THREE.Camera) {
    const at = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    this.worldToLocal(at);
    if (this.last && this.last.distanceTo(at) < MOVE_M) return;
    this.last = at;
    this.partition([at.x, at.z]);
  }
}
