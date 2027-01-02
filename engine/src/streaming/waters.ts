// The bodies of water a streamed town draws. A lake lies in several squares and each square's street builds the same
// outline, but the page draws a body once, by its id: the first square that holds it makes its mesh, each further square
// holds it too, and the last to let go takes it away. The mesh stands in one group of its own that is always in the
// scene, never in a square's group: the tile library takes a hidden or out-of-view tile out of the scene, and a lake
// must not go with the one square that happened to build it. `sync` shows it while any holder's square is shown.
import * as THREE from "three";
import type { RecipeContext } from "../recipes/types";
import { buildWater } from "../recipes/water";

interface Body {
  mesh: THREE.Mesh;
  animate: (seconds: number, camera: THREE.Camera) => boolean;
  settle: (camera: THREE.Camera) => Promise<void>;
  heightAt: (e: number, n: number) => number | null;
  holders: Set<WaterHolder>;
}

/** One square's hold on the bodies it draws. */
export class WaterHolder {
  private held = new Set<string>();
  constructor(
    private bodies: Map<string, Body>,
    private root: THREE.Object3D,
    /** The square's group: the body is placed where this group is, and drawn while it is shown. */
    readonly anchor: THREE.Object3D,
  ) {}

  /** Whether a body is drawn already, by any square. */
  has(id: string): boolean {
    return this.bodies.has(id);
  }

  /** Holds the body `id`, making its mesh from `pos` (triangles, [e, h, -n] a vertex) when no square has yet; returns its mesh. */
  use(
    id: string,
    pos: readonly number[],
    ctx: RecipeContext,
    /** The body's outlines in local metres, for the shore mask their water reflects. */
    outlines: Parameters<typeof buildWater>[3] = [],
  ): THREE.Mesh {
    let body = this.bodies.get(id);
    if (!body) {
      const made = buildWater(pos, ctx, undefined, outlines);
      body = {
        mesh: made.mesh,
        animate: made.animate,
        settle: made.settle,
        heightAt: made.heightAt,
        holders: new Set(),
      };
      this.bodies.set(id, body);
      // Hidden until `sync` has seen a holder's square shown and placed it.
      made.mesh.visible = false;
      made.mesh.matrixAutoUpdate = false;
      this.root.add(made.mesh);
    }
    body.holders.add(this);
    this.held.add(id);
    return body.mesh;
  }

  /** Lets go of every body held: one no other square holds is taken away and freed. Safe to call twice. */
  release(): void {
    for (const id of this.held) {
      const body = this.bodies.get(id);
      if (!body) continue;
      body.holders.delete(this);
      if (body.holders.size) continue;
      body.mesh.removeFromParent();
      body.mesh.geometry.dispose();
      const material = body.mesh.material as THREE.Material;
      // Their material is one shared by every water: only a body's own placeholder is freed.
      if (!material.userData.shared) material.dispose();
      this.bodies.delete(id);
    }
    this.held.clear();
  }
}

/** The bodies of water the page draws now, each once. */
export class WaterBodies {
  private bodies = new Map<string, Body>();

  /** The group every body stands in: it belongs in the scene for as long as the page draws streets. */
  readonly root = new THREE.Group();

  /** A square's hold; its group is what says where the square is and whether it is shown. */
  holder(anchor: THREE.Object3D): WaterHolder {
    return new WaterHolder(this.bodies, this.root, anchor);
  }

  /**
   * Shows each body while at least one square that holds it is shown (`isShown` says so of a square's group), placed
   * where that square's group is. Returns true when a body appeared, went or moved.
   */
  sync(isShown: (anchor: THREE.Object3D) => boolean): boolean {
    let changed = false;
    for (const b of this.bodies.values()) {
      let from: THREE.Object3D | undefined;
      for (const h of b.holders)
        if (isShown(h.anchor)) {
          from = h.anchor;
          break;
        }
      if (!from) {
        if (b.mesh.visible) changed = true;
        b.mesh.visible = false;
        continue;
      }
      if (!b.mesh.visible || !b.mesh.matrixWorld.equals(from.matrixWorld)) changed = true;
      b.mesh.visible = true;
      b.mesh.matrix.copy(from.matrixWorld);
      b.mesh.matrixWorld.copy(from.matrixWorld);
      b.mesh.matrixWorldNeedsUpdate = true;
    }
    return changed;
  }

  /** How many bodies are drawn now. */
  get count(): number {
    return this.bodies.size;
  }

  /** The water's height at a point, metres, or null where none is drawn. */
  heightAt(e: number, n: number): number | null {
    for (const b of this.bodies.values()) {
      const h = b.heightAt(e, n);
      if (h != null) return h;
    }
    return null;
  }

  /** A proof render runs no frame loop: each body in view takes their material, clock at 0, before a picture is drawn. */
  async settle(camera: THREE.Camera, isShown: (anchor: THREE.Object3D) => boolean): Promise<void> {
    this.sync(isShown);
    await Promise.all([...this.bodies.values()].map((b) => b.settle(camera)));
  }

  /** Moves every body in view with the clock; true when one changed. */
  animate(seconds: number, camera: THREE.Camera): boolean {
    let changed = false;
    for (const b of this.bodies.values()) if (b.animate(seconds, camera)) changed = true;
    return changed;
  }
}
