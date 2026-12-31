// The ground mesh with real heights: square pieces from `selectLeaves`, fine near the walker and coarse away,
// joined into one mesh a material (two draw calls). See docs/ground.md.
import * as THREE from "three";
import type { Ground, Pt } from "./ground";
import { healSeams } from "./seams";
import {
  flatWithin,
  isFlat,
  LEAF_MIN_M,
  type Leaf,
  leafKey,
  type SideNodes,
  selectLeaves,
  sharedNodes,
} from "./terrain-lod";

/** One piece's vertices: ground (with texture coordinates when the ground is textured) and cut floors and walls. */
interface Piece {
  grass: number[];
  concrete: number[];
  /** The paving, by material group. */
  paving: Record<number, number[]>;
}

/** Pieces kept after they leave sight, so walking back needs no rebuild. */
const KEEP = 600;

export class Terrain {
  private readonly pieces = new Map<string, Piece>();
  private shown = new Set<string>();
  /** Every piece the walker's place wants, built or not. */
  private wanted = new Set<string>();
  /** Pieces wanted but not yet built: far from the walker, built in slices by `build`. */
  private waiting: { key: string; leaf: Leaf; extra: SideNodes }[] = [];
  private at: Pt | null = null;
  private readonly grassMesh: THREE.Mesh;
  private readonly concreteMesh: THREE.Mesh;
  /** One mesh per paving material, made when the first piece with it is drawn. */
  private readonly pavingMeshes = new Map<number, THREE.Mesh>();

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
    private readonly pavingMaterials: readonly THREE.Material[],
    private readonly uv: ((e: number, n: number) => [number, number]) | null,
    private readonly pickable: THREE.Mesh[],
  ) {
    // Coarse pieces cut the corner of a hill by a few centimetres: a road's strip a few centimetres above the land wins anyway.
    grass.polygonOffset = true;
    grass.polygonOffsetFactor = 1;
    grass.polygonOffsetUnits = 1;
    this.grassMesh = new THREE.Mesh(new THREE.BufferGeometry(), grass);
    this.concreteMesh = new THREE.Mesh(new THREE.BufferGeometry(), concrete);
    for (const m of [this.grassMesh, this.concreteMesh]) this.place(m);
  }

  private place(m: THREE.Mesh): void {
    m.receiveShadow = true;
    m.visible = false;
    // The whole town is one mesh, so its box is the town's: culling it by the walker's view would gain nothing.
    m.frustumCulled = false;
    this.scene.add(m);
  }

  /** Whether a mesh is one of the paving's. */
  isPaving(m: THREE.Object3D): boolean {
    return [...this.pavingMeshes.values()].includes(m as THREE.Mesh);
  }

  /** The pieces now drawn, joined into one mesh a material: the ground is a single draw call, not one per piece. */
  private join(keys: Iterable<string>): void {
    const joined: number[] = [];
    const concrete: number[] = [];
    const joinedPaving = new Map<number, number[]>();
    for (const k of keys) {
      const p = this.pieces.get(k)!;
      for (const v of p.grass) joined.push(v);
      for (const v of p.concrete) concrete.push(v);
      for (const [g, list] of Object.entries(p.paving)) {
        const into = joinedPaving.get(Number(g)) ?? [];
        for (const v of list) into.push(v);
        joinedPaving.set(Number(g), into);
      }
    }
    // Where a vertex of one piece lies on an edge of another (a road's opening cuts across pieces), both hold it.
    // Paving holds the vertices the grass beside it holds, and the grass those of the paving: no hairline between them.
    const witness: number[] = [];
    for (const list of joinedPaving.values()) for (const v of list) witness.push(v);
    const grass = healSeams(joined, witness);
    const uv: number[] = [];
    if (this.uv) for (let k = 0; k < grass.length; k += 3) uv.push(...this.uv(grass[k]!, -grass[k + 2]!));
    const geometry = (pos: number[], uvs: number[] | null) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      if (uvs?.length) g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
      g.computeVertexNormals();
      return g;
    };
    const set = (m: THREE.Mesh, pos: number[], uvs: number[] | null) => {
      m.geometry.dispose();
      m.geometry = geometry(pos, uvs);
      m.visible = pos.length > 0;
    };
    set(this.grassMesh, grass, this.uv ? uv : null);
    set(this.concreteMesh, concrete, null);
    // A paving holds the points of the grass and of every other paving beside it, not the grass's alone.
    const neighbours = joined.concat(witness);
    for (const [g, list] of joinedPaving) {
      let m = this.pavingMeshes.get(g);
      if (!m) {
        m = new THREE.Mesh(new THREE.BufferGeometry(), this.pavingMaterials[g] ?? this.concrete);
        this.pavingMeshes.set(g, m);
        this.place(m);
      }
      set(m, healSeams(list, neighbours), null);
    }
    // A material no piece in sight uses now draws nothing.
    for (const [g, m] of this.pavingMeshes)
      if (!joinedPaving.has(g)) {
        m.geometry.dispose();
        m.geometry = new THREE.BufferGeometry();
        m.visible = false;
      }
    this.pickable.length = 0;
    for (const m of [this.grassMesh, this.concreteMesh, ...this.pavingMeshes.values()])
      if (m.visible) this.pickable.push(m);
  }

  private makePiece(l: Leaf, extra: SideNodes): Piece {
    const m = this.ground.mesh(
      l.min,
      [l.min[0] + l.size, l.min[1] + l.size],
      l.size / l.cells,
      extra,
      l.simplify ?? 0,
    );
    return { grass: m.ground, concrete: [...m.floor, ...m.walls], paving: m.paving };
  }

  /** Pieces wanted that are not built yet. */
  pending(): number {
    return this.waiting.length;
  }

  /**
   * Builds the pieces nearest `focus` that are still waiting until `budgetMs` is spent (at least one). The ground is
   * joined again once, when the last is built; true then, when a frame must be drawn.
   */
  buildWaiting(budgetMs: number, focus: Pt): boolean {
    const from = performance.now();
    let ran = 0;
    while (this.waiting.length && (!ran || performance.now() - from < budgetMs)) {
      let best = 0;
      let bestD = Number.POSITIVE_INFINITY;
      this.waiting.forEach((w, i) => {
        const d = Math.hypot(
          w.leaf.min[0] + w.leaf.size / 2 - focus[0],
          w.leaf.min[1] + w.leaf.size / 2 - focus[1],
        );
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      const [w] = this.waiting.splice(best, 1);
      this.pieces.set(w!.key, this.makePiece(w!.leaf, w!.extra));
      ran++;
    }
    if (!ran || this.waiting.length) return false;
    this.shown = new Set(this.wanted);
    this.join(this.shown);
    return true;
  }

  /**
   * Chooses the pieces for a walker at `(e, n)`; true when the set drawn changed and a frame must be drawn. A piece
   * further than `nearM` from the walker is left to `buildWaiting` (none is, by default), so it is not a hole near him.
   */
  update(e: number, n: number, force = false, nearM = Number.POSITIVE_INFINITY): boolean {
    if (!force && this.at && Math.hypot(e - this.at[0], n - this.at[1]) < LEAF_MIN_M / 2) return false;
    this.at = [e, n];
    const leaves = selectLeaves(
      this.min,
      this.max,
      [e, n],
      (m, s, d) =>
        !this.ground.touches(m, [m[0] + s, m[1] + s]) &&
        isFlat((a, b) => this.ground.landHeight(a, b), m, s, flatWithin(d)),
      (m, s, tol) => this.ground.simplifiable(m, [m[0] + s, m[1] + s], tol),
    );
    const next = new Set<string>();
    this.waiting = [];
    // A piece beside a different neighbour holds other nodes on that side, so it is another mesh: the key says so.
    const shared = sharedNodes(leaves);
    for (const [i, l] of leaves.entries()) {
      const key = leafKey(l, shared[i]!);
      next.add(key);
      if (this.pieces.has(key)) continue;
      const far =
        Math.hypot(l.min[0] + l.size / 2 - e, l.min[1] + l.size / 2 - n) - l.size * Math.SQRT1_2 > nearM;
      if (far) this.waiting.push({ key, leaf: l, extra: shared[i]! });
      else this.pieces.set(key, this.makePiece(l, shared[i]!));
    }
    this.wanted = next;
    const drawn = new Set<string>();
    for (const k of next) if (this.pieces.has(k)) drawn.add(k);
    let same = drawn.size === this.shown.size;
    for (const k of drawn) if (!this.shown.has(k)) same = false;
    if (same) return false;
    // Ground already drawn stays until the far pieces are made: `buildWaiting` then swaps the whole set at once, so
    // no hole opens in the distance while he walks. Only the first picture is drawn with the far ground missing.
    if (this.waiting.length && this.shown.size) return false;
    this.shown = drawn;
    this.join(drawn);
    // Pieces long out of sight are let go, the oldest first.
    for (const k of this.pieces.keys()) {
      if (this.pieces.size <= KEEP) break;
      if (!next.has(k)) this.pieces.delete(k);
    }
    return true;
  }
}
