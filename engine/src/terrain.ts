// The ground mesh with real heights: square pieces from `selectLeaves`, fine near the walker and coarse away,
// joined into one mesh a material (two draw calls). See docs/ground.md.
import * as THREE from "three";
import { finishNow } from "../oc/slices.mjs";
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
  strays,
} from "./terrain-lod";

/** One piece's vertices: ground (with texture coordinates when the ground is textured) and cut floors and walls. */
interface Piece {
  /** The piece's square on the ground, which decides what touches it. */
  min: Pt;
  size: number;
  grass: number[];
  concrete: Drawable;
  /** The paving, by material group. */
  paving: Record<number, number[]>;
}

/** Triangle vertices and their flat normals, as the typed arrays a mesh takes. */
interface Drawable {
  pos: Float32Array;
  normals: Float32Array;
  /** Texture coordinates, on the ground's own pieces when it is textured. */
  uv: Float32Array | null;
}

/** A piece's vertices after healing, valid while the pieces touching it are the same ones. */
interface Healed {
  touching: string;
  grass: Drawable;
  paving: Map<number, Drawable>;
}

/** Flat normals a triangle, the same numbers `computeVertexNormals` gives on a mesh that shares no vertex. */
function flatNormals(pos: Float32Array): Float32Array {
  const out = new Float32Array(pos.length);
  for (let t = 0; t + 8 < pos.length; t += 9) {
    const cbx = pos[t + 6]! - pos[t + 3]!;
    const cby = pos[t + 7]! - pos[t + 4]!;
    const cbz = pos[t + 8]! - pos[t + 5]!;
    const abx = pos[t]! - pos[t + 3]!;
    const aby = pos[t + 1]! - pos[t + 4]!;
    const abz = pos[t + 2]! - pos[t + 5]!;
    const x = cby * abz - cbz * aby;
    const y = cbz * abx - cbx * abz;
    const z = cbx * aby - cby * abx;
    const len = Math.hypot(x, y, z) || 1;
    for (let v = 0; v < 9; v += 3) {
      out[t + v] = x / len;
      out[t + v + 1] = y / len;
      out[t + v + 2] = z / len;
    }
  }
  return out;
}

const drawable = (list: readonly number[], uv: Float32Array | null = null): Drawable => {
  const pos = Float32Array.from(list);
  return { pos, normals: flatNormals(pos), uv };
};

/** Slack when deciding that two squares touch, metres: more than the seam tolerance, far less than a piece. */
const TOUCH_M = 1e-3;

/** A slice of joining stops after the piece that takes it past this many triangles copied. */
const JOIN_SLICE_TRIANGLES = 4000;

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
  /** Healed vertices a piece, kept between steps: a step heals only the pieces that are new or beside a new one. */
  private healed = new Map<string, Healed>();
  /** Work counted: the triangles made, given to `healSeams` and copied into the joined ground since the last reset. */
  readonly work = { madeTriangles: 0, healedTriangles: 0, joinedTriangles: 0 };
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
    // Every triangle faces up: a back face on a steep bank is never drawn, so it cannot show through a grazing crest
    // that the slope term pushes back in depth.
    grass.side = THREE.FrontSide;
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

  /** Forgets every piece made, so the next `update` makes them again: the ground gained paving after they were made. */
  reset(): void {
    this.pieces.clear();
    this.shown = new Set();
    this.at = null;
    // Healed geometry, waiting pieces and the wanted set all came from the pieces just dropped.
    this.healed.clear();
    this.waiting = [];
    this.wanted = new Set();
  }

  /** Whether a mesh is one of the paving's. */
  isPaving(m: THREE.Object3D): boolean {
    return [...this.pavingMeshes.values()].includes(m as THREE.Mesh);
  }

  /**
   * The keys of the drawn pieces whose squares touch each piece's (itself included): a sweep along east over the squares
   * sorted by their west edge, so the cost follows the number of pieces, not the area they cover.
   */
  private touching(keys: readonly string[]): Map<string, string[]> {
    const items = keys
      .map((key) => ({ key, p: this.pieces.get(key)! }))
      .sort((a, b) => a.p.min[0] - b.p.min[0]);
    const near = new Map<string, string[]>(keys.map((k) => [k, []]));
    for (let i = 0; i < items.length; i++) {
      const { key, p } = items[i]!;
      for (let j = i; j < items.length; j++) {
        const { key: other, p: q } = items[j]!;
        if (q.min[0] > p.min[0] + p.size + TOUCH_M) break;
        if (
          p.min[0] <= q.min[0] + q.size + TOUCH_M &&
          q.min[1] <= p.min[1] + p.size + TOUCH_M &&
          p.min[1] <= q.min[1] + q.size + TOUCH_M
        ) {
          near.get(key)!.push(other);
          if (j !== i) near.get(other)!.push(key);
        }
      }
    }
    for (const list of near.values()) list.sort();
    return near;
  }

  /**
   * The healed vertices of a piece: the same as healing the whole joined ground, because a vertex lies on an edge of
   * the piece only when it belongs to a piece whose square touches this one's.
   */
  private heal(key: string, touching: readonly string[]): Healed {
    const signature = touching.join("|");
    const kept = this.healed.get(key);
    if (kept && kept.touching === signature) return kept;
    const piece = this.pieces.get(key)!;
    const others = touching.map((k) => this.pieces.get(k)!);
    const witness: number[] = [];
    for (const o of others) for (const list of Object.values(o.paving)) for (const v of list) witness.push(v);
    const grassBeside: number[] = [];
    for (const o of others) if (o !== piece) for (const v of o.grass) grassBeside.push(v);
    const count = (list: readonly number[]) => {
      this.work.healedTriangles += list.length / 9;
      return list;
    };
    const paving = new Map<number, Drawable>();
    // A paving holds the points of the grass and of every other paving beside it, not the grass's alone.
    const lists = Object.entries(piece.paving);
    if (lists.length) {
      const neighbours = piece.grass.concat(grassBeside, witness);
      for (const [g, list] of lists)
        paving.set(Number(g), drawable(healSeams(count(list) as number[], neighbours)));
    }
    // Paving holds the vertices the grass beside it holds, and the grass those of the paving: no hairline between them.
    const grass = healSeams(count(piece.grass) as number[], grassBeside.concat(witness));
    let uv: Float32Array | null = null;
    if (this.uv) {
      uv = new Float32Array((grass.length / 3) * 2);
      for (let k = 0; k < grass.length; k += 3) {
        const [u, v] = this.uv(grass[k]!, -grass[k + 2]!);
        uv[(k / 3) * 2] = u;
        uv[(k / 3) * 2 + 1] = v;
      }
    }
    const result = { touching: signature, grass: drawable(grass, uv), paving };
    this.healed.set(key, result);
    return result;
  }

  /**
   * The pieces now drawn, joined into one mesh a material: the ground is a single draw call, not one per piece. A
   * generator: it stops after each piece healed and after every `JOIN_SLICE_TRIANGLES` triangles copied, and the drawn ground is swapped in one go at the
   * end, so a run that is stopped halfway leaves what is drawn as it was (and the pieces healed so far kept).
   */
  private *join(keys: Iterable<string>): Generator<void, void> {
    const list = [...keys];
    const near = this.touching(list);
    yield;
    const healed: Healed[] = [];
    for (const k of list) {
      const was = this.work.healedTriangles;
      healed.push(this.heal(k, near.get(k)!));
      // A piece healed before and still valid cost nothing: no stop for it.
      if (this.work.healedTriangles !== was) yield;
    }
    // One typed array a mesh, of the size it will have, filled a piece at a time.
    const sizes = { grass: 0, concrete: 0, paving: new Map<number, number>() };
    list.forEach((k, i) => {
      sizes.grass += healed[i]!.grass.pos.length;
      sizes.concrete += this.pieces.get(k)!.concrete.pos.length;
      for (const [g, d] of healed[i]!.paving) sizes.paving.set(g, (sizes.paving.get(g) ?? 0) + d.pos.length);
    });
    const joined = (len: number, uv: boolean): Drawable => ({
      pos: new Float32Array(len),
      normals: new Float32Array(len),
      uv: uv ? new Float32Array((len / 3) * 2) : null,
    });
    const grass = joined(sizes.grass, !!this.uv);
    const concrete = joined(sizes.concrete, false);
    const joinedPaving = new Map([...sizes.paving].map(([g, len]) => [g, joined(len, false)] as const));
    const at = { grass: 0, concrete: 0, paving: new Map<number, number>() };
    const copy = (into: Drawable, from: Drawable, offset: number) => {
      into.pos.set(from.pos, offset);
      into.normals.set(from.normals, offset);
      if (into.uv && from.uv) into.uv.set(from.uv, (offset / 3) * 2);
      this.work.joinedTriangles += from.pos.length / 9;
    };
    let sliceFrom = this.work.joinedTriangles;
    for (const [i, k] of list.entries()) {
      const h = healed[i]!;
      copy(grass, h.grass, at.grass);
      at.grass += h.grass.pos.length;
      const c = this.pieces.get(k)!.concrete;
      copy(concrete, c, at.concrete);
      at.concrete += c.pos.length;
      for (const [g, d] of h.paving) {
        const o = at.paving.get(g) ?? 0;
        copy(joinedPaving.get(g)!, d, o);
        at.paving.set(g, o + d.pos.length);
      }
      // Copying is quick: stop once a slice has copied this many triangles, not after every piece.
      if (this.work.joinedTriangles - sliceFrom >= JOIN_SLICE_TRIANGLES) {
        sliceFrom = this.work.joinedTriangles;
        yield;
      }
    }
    // Swapped in one go: nothing above touched what is drawn.
    const set = (m: THREE.Mesh, d: Drawable) => {
      m.geometry.dispose();
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(d.pos, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(d.normals, 3));
      if (d.uv?.length) g.setAttribute("uv", new THREE.BufferAttribute(d.uv, 2));
      m.geometry = g;
      m.visible = d.pos.length > 0;
    };
    set(this.grassMesh, grass);
    set(this.concreteMesh, concrete);
    for (const [g, d] of joinedPaving) {
      let m = this.pavingMeshes.get(g);
      if (!m) {
        // A paving material draws its upper side only, also one added after construction (as the grass, so no
        // underside shows through a crest); the concrete fallback is left as it is.
        const paving = this.pavingMaterials[g];
        if (paving) paving.side = THREE.FrontSide;
        m = new THREE.Mesh(new THREE.BufferGeometry(), paving ?? this.concrete);
        this.pavingMeshes.set(g, m);
        this.place(m);
      }
      set(m, d);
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
    const kept = new Set(list);
    for (const k of this.healed.keys()) if (!kept.has(k)) this.healed.delete(k);
  }

  private makePiece(l: Leaf, extra: SideNodes): Piece {
    const m = this.ground.mesh(
      l.min,
      [l.min[0] + l.size, l.min[1] + l.size],
      l.size / l.cells,
      extra,
      l.simplify ?? 0,
    );
    const concrete = drawable([...m.floor, ...m.walls]);
    this.work.madeTriangles +=
      (m.ground.length + concrete.pos.length + Object.values(m.paving).reduce((n, v) => n + v.length, 0)) / 9;
    return { min: l.min, size: l.size, grass: m.ground, concrete, paving: m.paving };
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
    finishNow(this.join(this.shown));
    return true;
  }

  /**
   * The steps that choose the pieces for a walker at `(e, n)`, or null when he has not moved far enough to need any
   * (unless `force`). It stops after each piece made or healed and every `JOIN_SLICE_TRIANGLES` triangles copied; its result is true when the set drawn changed
   * and a frame must be drawn. A piece further than `nearM` from the walker is left to `buildWaiting` (none is, by
   * default), so it is not a hole near him. A run stopped for a newer one leaves the drawn ground as it was and keeps
   * the pieces made and healed so far.
   */
  steps(
    e: number,
    n: number,
    force = false,
    nearM = Number.POSITIVE_INFINITY,
  ): Generator<void, boolean> | null {
    if (!force && this.at && Math.hypot(e - this.at[0], n - this.at[1]) < LEAF_MIN_M / 2) return null;
    this.at = [e, n];
    return this.choose(e, n, nearM);
  }

  /** `steps` run to the end at once: for the proof render, a forced change and the first picture. */
  update(e: number, n: number, force = false, nearM = Number.POSITIVE_INFINITY): boolean {
    const s = this.steps(e, n, force, nearM);
    return s ? finishNow(s) : false;
  }

  private *choose(e: number, n: number, nearM: number): Generator<void, boolean> {
    const leaves = selectLeaves(
      this.min,
      this.max,
      [e, n],
      (m, s, d) =>
        !this.ground.touches(m, [m[0] + s, m[1] + s]) &&
        isFlat((a, b) => this.ground.landHeight(a, b), m, s, flatWithin(d)),
      (m, s, tol) => this.ground.simplifiable(m, [m[0] + s, m[1] + s], tol),
      (m, s) => this.ground.touches(m, [m[0] + s, m[1] + s]),
      (m, s, cells) => strays((a, b) => this.ground.landHeight(a, b), m, s, cells),
    );
    yield;
    const next = new Set<string>();
    const waiting: Terrain["waiting"] = [];
    // A piece beside a different neighbour holds other nodes on that side, so it is another mesh: the key says so.
    const shared = sharedNodes(leaves);
    for (const [i, l] of leaves.entries()) {
      const key = leafKey(l, shared[i]!);
      next.add(key);
      if (this.pieces.has(key)) continue;
      const far =
        Math.hypot(l.min[0] + l.size / 2 - e, l.min[1] + l.size / 2 - n) - l.size * Math.SQRT1_2 > nearM;
      if (far) waiting.push({ key, leaf: l, extra: shared[i]! });
      else {
        this.pieces.set(key, this.makePiece(l, shared[i]!));
        yield;
      }
    }
    const drawn = new Set<string>();
    for (const k of next) if (this.pieces.has(k)) drawn.add(k);
    let same = drawn.size === this.shown.size;
    for (const k of drawn) if (!this.shown.has(k)) same = false;
    // Ground already drawn stays until the far pieces are made: `buildWaiting` then swaps the whole set at once, so
    // no hole opens in the distance while he walks. Only the first picture is drawn with the far ground missing.
    if (same || (waiting.length && this.shown.size)) {
      this.waiting = waiting;
      this.wanted = next;
      return false;
    }
    yield* this.join(drawn);
    // What is waited for changes with what is drawn, so a run stopped inside `join` leaves both as they were.
    this.waiting = waiting;
    this.wanted = next;
    this.shown = drawn;
    // Pieces long out of sight are let go, the oldest first.
    for (const k of this.pieces.keys()) {
      if (this.pieces.size <= KEEP) break;
      if (!next.has(k)) this.pieces.delete(k);
    }
    return true;
  }
}
