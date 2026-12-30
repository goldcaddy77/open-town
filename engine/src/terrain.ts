// The ground mesh with real heights: square pieces from `selectLeaves`, fine near the walker and coarse away,
// each its own mesh so the camera's frustum leaves out the ones behind. See docs/ground.md.
import * as THREE from "three";
import type { Ground, Pt } from "./ground";
import {
  isFlat,
  LEAF_MIN_M,
  type Leaf,
  leafKey,
  type SideNodes,
  selectLeaves,
  sharedNodes,
} from "./terrain-lod";

interface Piece {
  meshes: THREE.Mesh[];
}

/** Pieces kept after they leave sight, so walking back needs no rebuild. */
const KEEP = 600;

export class Terrain {
  private readonly pieces = new Map<string, Piece>();
  private shown = new Set<string>();
  private at: Pt | null = null;

  /**
   * `pickable` is kept equal to the meshes now drawn. `grass` and `concrete` are the materials of the ground
   * and of cut floors and walls; `uv` is set on the ground's own pieces.
   */
  constructor(
    private readonly scene: THREE.Scene,
    private readonly ground: Ground,
    private readonly min: Pt,
    private readonly max: Pt,
    private readonly grass: THREE.Material,
    private readonly concrete: THREE.Material,
    private readonly uv: ((e: number, n: number) => [number, number]) | null,
    private readonly pickable: THREE.Mesh[],
  ) {
    // Coarse pieces cut the corner of a hill by a few centimetres: paving a centimetre above the true ground wins anyway.
    grass.polygonOffset = true;
    grass.polygonOffsetFactor = 1;
    grass.polygonOffsetUnits = 1;
  }

  private mesh(pos: number[], material: THREE.Material, textured: boolean): THREE.Mesh | null {
    if (!pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    if (textured && this.uv) {
      const uv: number[] = [];
      for (let k = 0; k < pos.length; k += 3) uv.push(...this.uv(pos[k]!, -pos[k + 2]!));
      g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    }
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, material);
    m.receiveShadow = true;
    return m;
  }

  private build(l: Leaf, extra: SideNodes): Piece {
    const m = this.ground.mesh(l.min, [l.min[0] + l.size, l.min[1] + l.size], l.size / l.cells, extra);
    const meshes = [
      this.mesh(m.ground, this.grass, true),
      this.mesh(m.floor, this.concrete, false),
      this.mesh(m.walls, this.concrete, false),
    ].filter((x): x is THREE.Mesh => x !== null);
    return { meshes };
  }

  /** Chooses the pieces for a walker at `(e, n)`; true when the set changed and a frame must be drawn. */
  update(e: number, n: number, force = false): boolean {
    if (!force && this.at && Math.hypot(e - this.at[0], n - this.at[1]) < LEAF_MIN_M / 2) return false;
    this.at = [e, n];
    const cuts = this.ground.cuts.map((c) => ({
      lo: [Math.min(...c.polygon.map((p) => p[0])), Math.min(...c.polygon.map((p) => p[1]))] as Pt,
      hi: [Math.max(...c.polygon.map((p) => p[0])), Math.max(...c.polygon.map((p) => p[1]))] as Pt,
    }));
    const cut = (m: Pt, s: number) =>
      cuts.some((c) => !(m[0] + s < c.lo[0] || m[0] > c.hi[0] || m[1] + s < c.lo[1] || m[1] > c.hi[1]));
    const leaves = selectLeaves(
      this.min,
      this.max,
      [e, n],
      (m, s) => !cut(m, s) && isFlat((a, b) => this.ground.baseHeight(a, b), m, s),
    );
    const next = new Set<string>();
    // A piece beside a different neighbour holds other nodes on that side, so it is another mesh: the key says so.
    const shared = sharedNodes(leaves);
    for (const [i, l] of leaves.entries()) {
      const key = leafKey(l, shared[i]!);
      next.add(key);
      if (!this.pieces.has(key)) {
        const p = this.build(l, shared[i]!);
        for (const m of p.meshes) this.scene.add(m);
        this.pieces.set(key, p);
      }
    }
    let same = next.size === this.shown.size;
    for (const k of next) if (!this.shown.has(k)) same = false;
    if (same) return false;
    for (const [k, p] of this.pieces) for (const m of p.meshes) m.visible = next.has(k);
    this.shown = next;
    this.pickable.length = 0;
    for (const k of next) this.pickable.push(...this.pieces.get(k)!.meshes);
    // Pieces long out of sight are let go, the oldest first.
    for (const k of this.pieces.keys()) {
      if (this.pieces.size <= KEEP) break;
      if (next.has(k)) continue;
      for (const m of this.pieces.get(k)!.meshes) {
        m.geometry.dispose();
        this.scene.remove(m);
      }
      this.pieces.delete(k);
    }
    return true;
  }
}
