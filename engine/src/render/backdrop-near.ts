// The background trees within reach of the walker are grown near trees (branches and leaf sprays), as the area's own
// are, inside the same cap: the street's near trees count first, the background takes what is left. Every other
// background tree stays the picture card `far-trees.ts` makes. The card of a tree drawn near is folded to nothing.
import * as THREE from "three";
import { CROWN_FORMS, type CrownForm, nearTint } from "../recipes/crown-sheet";
import {
  boleMatrix,
  crownMatrix,
  NEAR_DROP_M,
  NEAR_M,
  NEAR_MAX,
  NEAR_MAX_LOW_POWER,
  nearMaterials,
  nearTreesDrawn,
} from "../recipes/tree";
import { boleGeometry, nearModelOfForm } from "../recipes/tree-near";
import type { FarTree } from "./far-trees";

/** A background tree and the card that draws it far off. */
export interface BackdropTree {
  tree: FarTree;
  card: THREE.InstancedMesh;
  /** The card's instance. */
  n: number;
}

/** The camera moving this far (metres) sorts the near trees again. */
const RESORT_M = 2;
const FOLDED = new THREE.Matrix4().makeScale(0, 0, 0);

export class BackdropNearTrees extends THREE.Group {
  private readonly cap: number;
  private readonly bole: THREE.InstancedMesh;
  private readonly branches = new Map<CrownForm, THREE.InstancedMesh>();
  private readonly leaves = new Map<CrownForm, THREE.InstancedMesh>();
  private chosen = new Set<number>();
  private readonly cardMatrix: THREE.Matrix4[] = [];
  private readonly cards: Set<THREE.InstancedMesh>;
  private last: THREE.Vector3 | null = null;
  private lastTaken = -1;
  constructor(
    private readonly list: readonly BackdropTree[],
    lowPower = false,
  ) {
    super();
    this.name = "backdrop-near-trees";
    this.cap = lowPower ? NEAR_MAX_LOW_POWER : NEAR_MAX;
    const { trunk, branches, leaves } = nearMaterials(lowPower);
    const make = (geometry: THREE.BufferGeometry, material: THREE.Material, colors: boolean) => {
      const mesh = new THREE.InstancedMesh(geometry, material, this.cap);
      if (colors) mesh.setColorAt(0, new THREE.Color());
      mesh.count = 0;
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.raycast = () => {};
      this.add(mesh);
      return mesh;
    };
    this.bole = make(boleGeometry(), trunk, false);
    for (const form of CROWN_FORMS) {
      if (!list.some((b) => CROWN_FORMS[b.tree.form] === form)) continue;
      const model = nearModelOfForm(form);
      this.branches.set(form, make(model.branches, branches, false));
      this.leaves.set(form, make(model.leaves, leaves, true));
    }
    list.forEach((b, i) => {
      const m = new THREE.Matrix4();
      b.card.getMatrixAt(b.n, m);
      this.cardMatrix[i] = m;
    });
    this.cards = new Set(list.map((b) => b.card));
    this.matrixAutoUpdate = false;
    this.raycast = () => {};
  }
  /** How many background trees are drawn near now. */
  get nearCount(): number {
    return this.chosen.size;
  }
  /** The near trees for a camera at `at`: the nearest within reach, as many as the cap leaves after the streets'. */
  refresh(at: THREE.Vector3): boolean {
    const taken = nearTreesDrawn();
    if (this.last && this.last.distanceTo(at) < RESORT_M && taken === this.lastTaken) return false;
    this.last = at.clone();
    this.lastTaken = taken;
    const room = Math.max(0, this.cap - taken);
    const near: { i: number; d: number }[] = [];
    this.list.forEach((b, i) => {
      const d = Math.hypot(b.tree.at[0] - at.x, b.tree.at[2] - at.z);
      // A tree already near holds out to the wider distance, so none flickers at the edge.
      if (d <= (this.chosen.has(i) ? NEAR_DROP_M : NEAR_M)) near.push({ i, d });
    });
    near.sort((a, b) => a.d - b.d);
    const next = new Set(near.slice(0, room).map((x) => x.i));
    const same = next.size === this.chosen.size && [...next].every((i) => this.chosen.has(i));
    if (same) return false;
    for (const i of this.chosen)
      if (!next.has(i)) this.list[i]!.card.setMatrixAt(this.list[i]!.n, this.cardMatrix[i]!);
    this.chosen = next;
    this.place();
    return true;
  }
  private place(): void {
    let bole = 0;
    const counts = new Map<CrownForm, { branches: number; leaves: number }>();
    const at = new THREE.Vector3();
    for (const i of this.chosen) {
      const { tree, card, n } = this.list[i]!;
      const form = CROWN_FORMS[tree.form]!;
      at.set(tree.at[0], tree.at[1], tree.at[2]);
      const size = {
        height: tree.heightM,
        spread: tree.spreadM,
        crownBase: tree.crownBaseM,
        // A background tree records no trunk size: a hundredth of its height across, as the street's default is.
        trunkRadius: Math.max(0.03, tree.heightM * 0.0125),
      };
      this.bole.setMatrixAt(bole++, boleMatrix(form, size, at));
      const crown = crownMatrix(size, at, tree.seed);
      const c = counts.get(form) ?? { branches: 0, leaves: 0 };
      this.branches.get(form)!.setMatrixAt(c.branches++, crown);
      if (tree.leafy) {
        const leaves = this.leaves.get(form)!;
        leaves.setMatrixAt(c.leaves, crown);
        leaves.setColorAt(c.leaves++, nearTint(tree.seed, form === "Conifer"));
      }
      counts.set(form, c);
      card.setMatrixAt(n, FOLDED);
    }
    for (const card of this.cards) card.instanceMatrix.needsUpdate = true;
    const finish = (mesh: THREE.InstancedMesh, count: number) => {
      mesh.count = count;
      mesh.visible = count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.boundingSphere = null;
    };
    finish(this.bole, bole);
    for (const [form, mesh] of this.branches) finish(mesh, counts.get(form)?.branches ?? 0);
    for (const [form, mesh] of this.leaves) finish(mesh, counts.get(form)?.leaves ?? 0);
  }
}
