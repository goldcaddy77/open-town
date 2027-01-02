// The `tree` recipe: each tree is drawn in summer leaf from its habit (a shape from a closed set)
// at its own height, crown spread and trunk size, at one of three levels by distance from the camera:
// near (a branching skeleton and alpha-tested sprays of leaves, grown by Open Cambridge's tree code), and middle
// and far (a picture of that same tree, baked by its script, on one card). Everything is instanced, so draw calls
// follow the number of crown forms in use, never the number of trees. Trees are moved between levels only when the
// camera has moved or turned (leaves go to the trees in view first), with a wider drop distance than
// pick-up distance so none flicker at an edge.
import type { ChunkFeature, RenderSpec, TreeHabit } from "@opentown/contracts";
import * as THREE from "three";
import { drawAsCrownViews } from "../render/crown-views";
import { crownRaycast, turnOfSeed } from "../render/far-trees";
import { addShaderPatch, withSeqFilter } from "../render/shared";
import {
  CROWN_FORMS,
  type CrownForm,
  crownSheet,
  crownTint,
  farTreeGeometry,
  formIndex,
  formOf,
  nearTint,
  SHEET_UNIT_PER_RADIUS,
} from "./crown-sheet";
import { INSTANCE_SLICE, inSlices } from "./slices";
import { habitFor, treeInputs, treeSize } from "./tree-habits";
import { boleGeometry, leafMask, nearModelOfForm } from "./tree-near";
import {
  type Built,
  defineSteppedRecipe,
  type Obstacle,
  pointOf,
  type RecipeContext,
  type RecipeStep,
} from "./types";

/** Trees within this far of the camera are drawn near. */
export const NEAR_M = 35;
/** A near tree goes back to the middle level only past this, so it does not flicker at the edge. */
export const NEAR_DROP_M = 45;
/** The middle level runs to here, and a middle tree holds until `MID_DROP_M`. */
export const MID_M = 120;
export const MID_DROP_M = 130;
export const NEAR_MAX = 12;
export const NEAR_MAX_LOW_POWER = 6;
/** At most this many middle trees, the nearest, so a dense wood stays inside the triangle budget. */
export const MID_MAX = 160;
/** Far trees are drawn at any distance, at least out to 400 m. */
export const FAR_MIN_M = 400;
/** Half the width of the view, in degrees: trees within this of straight ahead rank first for leaves. */
export const VIEW_HALF_DEG = 40;
/** A tree already near stays "in view" this much further round, so a small turn changes nothing. */
export const VIEW_MARGIN_DEG = 15;
/** The camera turning this much (degrees) sorts the levels again, at most every `TURN_EVERY_MS`. */
export const TURN_DEG = 5;
export const TURN_EVERY_MS = 250;
/** How far the camera moves before trees are sorted into levels again. */
export const MOVE_M = 5;

/** Every street's tree levels that have sorted trees, so the background can count the near trees the streets already draw. */
const sorted = new Set<WeakRef<TreeLevels>>();

/** How many trees the streets in the scene draw near now: the background's near trees share the cap with them. */
export function nearTreesDrawn(): number {
  let n = 0;
  for (const ref of sorted) {
    const layer = ref.deref();
    if (!layer) {
      sorted.delete(ref);
      continue;
    }
    // A street that has left the scene draws nothing.
    let root: THREE.Object3D = layer;
    while (root.parent) root = root.parent;
    if ((root as THREE.Scene).isScene) n += layer.nearCount();
  }
  return n;
}

/** 0 near, 1 middle, 2 far. */
export type Tier = 0 | 1 | 2;

/**
 * The level of every tree from its distance (metres) to the camera, and optionally its angle from the view. `prev` is the last result, which
 * gives the wider drop distances; with none, the pick-up distances apply.
 */
export function chooseTiers(
  dist: ArrayLike<number>,
  prev: Uint8Array | null,
  lowPower = false,
  off: ArrayLike<number> | null = null,
  viewHalf = VIEW_HALF_DEG,
): Uint8Array {
  const n = dist.length;
  const out = new Uint8Array(n).fill(2);
  const cap = lowPower ? NEAR_MAX_LOW_POWER : NEAR_MAX;
  // `off` is each tree's angle (degrees) from straight ahead. Trees in view rank before the rest, and a
  // tree already near is in view out to a margin further round, so a small turn changes nothing.
  const seen = (i: number) => !off || off[i]! <= viewHalf + (prev?.[i] === 0 ? VIEW_MARGIN_DEG : 0);
  const rank = (i: number) => dist[i]! - (prev?.[i] === 0 ? 5 : 0) + (seen(i) ? 0 : 1e4);
  const near: number[] = [];
  for (let i = 0; i < n; i++) if (dist[i]! <= (prev?.[i] === 0 ? NEAR_DROP_M : NEAR_M)) near.push(i);
  near.sort((a, b) => rank(a) - rank(b));
  near.slice(0, cap).forEach((i) => {
    out[i] = 0;
  });
  const mid: number[] = [];
  for (let i = 0; i < n; i++) {
    if (out[i] === 0) continue;
    if (dist[i]! < (prev && prev[i]! <= 1 ? MID_DROP_M : MID_M)) mid.push(i);
  }
  mid.sort((a, b) => dist[a]! - dist[b]!);
  mid.slice(0, MID_MAX).forEach((i) => {
    out[i] = 1;
  });
  return out;
}

const BARK = "#5b4636";

/** The three materials of a near tree: bole, branches and leaf cards. */
export function nearMaterials(lowPower: boolean): {
  trunk: THREE.Material;
  branches: THREE.Material;
  leaves: THREE.Material;
} {
  const bark = (side?: THREE.Side) =>
    withSeqFilter(new THREE.MeshLambertMaterial({ color: BARK, ...(side === undefined ? {} : { side }) }));
  const leaves = withSeqFilter(
    new THREE.MeshLambertMaterial({
      color: "#ffffff",
      map: leafMask(lowPower),
      vertexColors: true,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
    }),
  );
  // A leaf card is lit by its crown normal from either face (see `crownLitNormal`): the back face does not flip it
  // to face downward, which would leave half the cards dark beside the crown picture.
  addShaderPatch(leaves, "leaf-card-normal", (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <normal_fragment_begin>",
      THREE.ShaderChunk.normal_fragment_begin.replace("normal *= faceDirection;", ""),
    );
  });
  return { trunk: bark(), branches: bark(THREE.DoubleSide), leaves };
}

type NearSize = { height: number; spread: number; crownBase: number; trunkRadius: number };
const UP = new THREE.Vector3(0, 1, 0);

/**
 * The bole ends where the near skeleton forks (or starts, for a leader), and ends within about 10% of the skeleton
 * trunk's width, so the trunk forks without a stub or a ledge. `at` is where the trunk meets the land.
 */
export function boleMatrix(form: CrownForm, size: NearSize, at: THREE.Vector3): THREE.Matrix4 {
  const top = nearModelOfForm(form).trunkRadius * size.spread;
  const r = Math.min(top / 0.55 / 0.9, Math.max(top / 0.55 / 1.1, size.trunkRadius));
  const share = form === "Conifer" ? 0.14 : 0.1;
  const crownH = size.height - size.crownBase;
  return new THREE.Matrix4().compose(
    at,
    new THREE.Quaternion(),
    new THREE.Vector3(r, Math.max(0.3, size.crownBase + crownH * share), r),
  );
}

/** The matrix of a near tree's branches and leaves, turned by the tree's seed. */
export function crownMatrix(size: NearSize, at: THREE.Vector3, seed: number): THREE.Matrix4 {
  const base = at.clone();
  base.y += size.crownBase;
  return new THREE.Matrix4().compose(
    base,
    new THREE.Quaternion().setFromAxisAngle(UP, turnOfSeed(seed)),
    new THREE.Vector3(size.spread, size.height - size.crownBase, size.spread),
  );
}

type Put = {
  owner: number;
  at: [number, number];
  size: ReturnType<typeof treeSize>["size"];
  habit: TreeHabit;
  seed: number;
  /** The leaf tint of the tree, as the crown pictures are tinted (a deep green for a conifer). */
  tint: THREE.Color;
  /** In leaf: a crown that casts a shadow. Only a claim of `tree.in_leaf: false` makes a tree bare. */
  leafy: boolean;
};

type Level = {
  mesh: THREE.InstancedMesh;
  members: number[];
  matrices: THREE.Matrix4[];
  tier: Tier;
  colors: THREE.Color[] | null;
  chosen: number[];
  owner: (n: number) => number;
  /** Sets what else an instance carries (its place in the picture sheet, say) once it is put at slot `n`. */
  place: ((n: number, tree: number) => void) | null;
  /** Marks those extra values as changed. */
  placed: (() => void) | null;
};

/**
 * One layer-wide set of instanced meshes for the three levels. Each tree is placed in one level by its
 * own distance to the camera and whether it is in view, re-sorted when the camera has moved a little
 * or turned.
 */
export class TreeLevels extends THREE.LOD {
  private levelList: Level[] = [];
  private last: THREE.Vector3 | null = null;
  private tiers: Uint8Array | null = null;
  private lastHeading: [number, number] | null = null;
  private lastAt = -Infinity;
  constructor(
    private spots: [number, number][],
    private lowPower = false,
  ) {
    super();
  }
  addMesh(
    mesh: THREE.InstancedMesh,
    members: number[],
    matrices: THREE.Matrix4[],
    tier: Tier,
    ownerOf: (tree: number) => number,
    colors: THREE.Color[] | null = null,
    extra: { place: (n: number, tree: number) => void; placed: () => void } | null = null,
  ): Level {
    const level: Level = {
      mesh,
      members,
      matrices,
      tier,
      colors,
      chosen: [],
      place: extra?.place ?? null,
      placed: extra?.placed ?? null,
      owner: (n) => (level.chosen[n] === undefined ? -1 : ownerOf(level.chosen[n]!)),
    };
    this.levelList.push(level);
    this.add(mesh);
    return level;
  }
  /** Forgets the last sort, so the next refresh sorts afresh with no hysteresis. */
  reset() {
    this.last = null;
    this.tiers = null;
    this.lastHeading = null;
    this.lastAt = -Infinity;
  }
  private selfRef: WeakRef<TreeLevels> | null = null;
  /** How many trees are near now. */
  nearCount(): number {
    return this.tiers ? this.tiers.reduce((n, t) => n + (t === 0 ? 1 : 0), 0) : 0;
  }
  /** The level of every tree now. */
  tierOf(i: number): Tier {
    return (this.tiers?.[i] ?? 2) as Tier;
  }
  /** Sorts every tree into a level for a camera at `cam` (null puts them all far). */
  partition(cam: THREE.Vector3 | null, heading: [number, number] | null = null, viewHalf = VIEW_HALF_DEG) {
    const len = heading ? Math.hypot(heading[0], heading[1]) : 0;
    const off =
      cam && heading && len > 1e-6
        ? this.spots.map(([x, z]) => {
            const d = Math.hypot(x - cam.x, z - cam.z);
            if (d < 1e-6) return 0;
            const c = ((x - cam.x) * heading[0] + (z - cam.z) * heading[1]) / (d * len);
            return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
          })
        : null;
    this.tiers = cam
      ? chooseTiers(
          this.spots.map(([x, z]) => Math.hypot(x - cam.x, z - cam.z)),
          this.tiers,
          this.lowPower,
          off,
          viewHalf,
        )
      : new Uint8Array(this.spots.length).fill(2);
    const tiers = this.tiers;
    if (!this.selfRef) sorted.add((this.selfRef = new WeakRef(this)));
    for (const l of this.levelList) {
      l.chosen = l.members.filter((i) => tiers[i] === l.tier);
      l.chosen.forEach((i, n) => {
        l.mesh.setMatrixAt(n, l.matrices[i] as THREE.Matrix4);
        if (l.colors) l.mesh.setColorAt(n, l.colors[i] as THREE.Color);
        l.place?.(n, i);
      });
      l.placed?.();
      l.mesh.count = l.chosen.length;
      l.mesh.visible = l.chosen.length > 0;
      l.mesh.instanceMatrix.needsUpdate = true;
      if (l.mesh.instanceColor) l.mesh.instanceColor.needsUpdate = true;
      l.mesh.boundingSphere = null;
    }
  }
  /**
   * `partition(null)` (every tree far) in slices: it yields the instances placed after each `batch` of them, so a
   * layer of many trees gives the page turns while its levels are filled. The levels are the same as `partition` makes.
   */
  *partitionSteps(batch: number): Generator<RecipeStep, void> {
    this.tiers = new Uint8Array(this.spots.length).fill(2);
    for (const l of this.levelList) {
      l.chosen = l.members.filter((i) => this.tiers![i] === l.tier);
      yield* inSlices("layer instances", l.chosen, batch, (i, n) => {
        l.mesh.setMatrixAt(n, l.matrices[i] as THREE.Matrix4);
        if (l.colors) l.mesh.setColorAt(n, l.colors[i] as THREE.Color);
        l.place?.(n, i);
      });
      l.placed?.();
      l.mesh.count = l.chosen.length;
      l.mesh.visible = l.chosen.length > 0;
      l.mesh.instanceMatrix.needsUpdate = true;
      if (l.mesh.instanceColor) l.mesh.instanceColor.needsUpdate = true;
      l.mesh.boundingSphere = null;
    }
  }
  /** Bumped whenever a re-sort changes which tree is in which level. */
  version = 0;
  /**
   * Sorts the levels again if the camera has moved, or has turned and the last sort is old enough. A turn
   * held back by the pause stays owed, so calling this on every frame completes it once the pause ends.
   * True when any tree changed level.
   */
  refresh(camera: THREE.Camera): boolean {
    camera.updateMatrixWorld();
    const at = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    const dir = camera.getWorldDirection(new THREE.Vector3());
    const heading: [number, number] = [dir.x, dir.z];
    const moved = !this.last || this.last.distanceTo(at) >= MOVE_M;
    let turned = false;
    if (!moved && this.lastHeading) {
      const a = Math.hypot(...heading) * Math.hypot(...this.lastHeading);
      if (a > 1e-6) {
        const c = (heading[0] * this.lastHeading[0] + heading[1] * this.lastHeading[1]) / a;
        turned = (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI >= TURN_DEG;
      } else {
        // Looking straight up or down has no heading; the first real heading after it counts as a turn.
        turned = Math.hypot(...heading) > 1e-6;
      }
    }
    if (!moved && !turned) return false;
    const now = this.now();
    if (!moved && now - this.lastAt < TURN_EVERY_MS) return false;
    this.last = at;
    this.lastHeading = heading;
    this.lastAt = now;
    const before = this.tiers;
    const persp = camera as THREE.PerspectiveCamera;
    const viewHalf = persp.isPerspectiveCamera
      ? (Math.atan(persp.aspect * Math.tan((persp.fov * Math.PI) / 360)) * 180) / Math.PI
      : VIEW_HALF_DEG;
    this.partition(at, heading, viewHalf);
    const after = this.tiers as Uint8Array | null;
    const changed =
      !before || !after || before.length !== after.length || before.some((t, i) => t !== after[i]);
    if (changed) this.version++;
    return changed;
  }
  override update(camera: THREE.Camera) {
    this.refresh(camera);
  }
  /** The clock, in milliseconds; a test replaces it. */
  now = () => performance.now();
}

export const tree = defineSteppedRecipe({
  name: "tree",
  *steps(
    features: ChunkFeature[],
    spec: RenderSpec,
    ctx: RecipeContext,
  ): Generator<number | RecipeStep, Built> {
    const table = (ctx.settings["tree.habit_table"] as Record<string, unknown> | undefined) ?? {};
    const fallback = ctx.settings["tree.default_habit"] ?? "round";
    const defaultHeight = Number(spec.default_height_m ?? 8);
    const all: Put[] = [];
    for (const [i, f] of features.entries()) {
      const at = pointOf(f, ctx.frame);
      if (!at || f.properties["tree.standing"] === false) continue;
      const habit = habitFor(f.properties["tree.habit"], f.properties["tree.species"], table, fallback);
      const { size } = treeSize(habit, treeInputs(f, spec), defaultHeight);
      const seed = ctx.hash(String(f.properties._id ?? i));
      all.push({
        owner: i,
        at,
        size,
        habit,
        seed,
        tint: crownTint(seed, formOf(habit) === "Conifer"),
        leafy: f.properties["tree.in_leaf"] !== false,
      });
      yield 1;
    }

    const q = new THREE.Quaternion();
    const { trunk, branches: branchMat, leaves: cardMat } = nearMaterials(ctx.lowPower);

    // Each tree's matrices are worked out once, in the layer's own frame.
    const base = (p: Put) => new THREE.Vector3(p.at[0], ctx.groundHeight(p.at[0], p.at[1]), -p.at[1]);
    const crownH = (p: Put) => p.size.height - p.size.crownBase;
    /** One matrix for each tree, made a slice of trees at a time: the page may take a turn between slices. */
    function* matricesOf(make: (p: Put) => THREE.Matrix4): Generator<RecipeStep, THREE.Matrix4[]> {
      const out: THREE.Matrix4[] = new Array(all.length);
      yield* inSlices("layer instances", all, INSTANCE_SLICE, (p, i) => {
        out[i] = make(p);
      });
      return out;
    }
    const boleM = yield* matricesOf((p) => boleMatrix(formOf(p.habit), p.size, base(p)));
    const nearM = yield* matricesOf((p) => crownMatrix(p.size, base(p), p.seed));
    // The picture of the tree stands at the middle of its crown, turned as the near tree is, so both are seen from
    // the same side; the sheet's one unit is a little over the crown's radius (see `SHEET_UNIT_PER_RADIUS`).
    const farM = yield* matricesOf((p) => {
      const at = base(p);
      const tall = crownH(p) / 2;
      at.y += p.size.crownBase + tall;
      const wide = (p.size.spread / 2) * SHEET_UNIT_PER_RADIUS;
      return new THREE.Matrix4().compose(
        at,
        new THREE.Quaternion().setFromAxisAngle(UP, turnOfSeed(p.seed)),
        new THREE.Vector3(wide, tall, wide),
      );
    });
    const nearColors = all.map((p) => nearTint(p.seed, formOf(p.habit) === "Conifer"));
    const farColors = all.map((p) => p.tint);

    const layer = new TreeLevels(
      all.map((p) => [p.at[0], -p.at[1]] as [number, number]),
      ctx.lowPower,
    );
    layer.name = "tree";
    const pickables: Built["pickables"] = [];
    function* add(
      geometry: THREE.BufferGeometry,
      material: THREE.Material,
      members: number[],
      matrices: THREE.Matrix4[],
      tier: Tier,
      shadow: boolean,
      colors: THREE.Color[] | null = null,
      extra: Parameters<TreeLevels["addMesh"]>[6] = null,
    ): Generator<RecipeStep, void> {
      if (!members.length) return;
      const mesh = new THREE.InstancedMesh(geometry, material, members.length);
      // Only the near trunk, branches and the shadow crown cast shadows: the leaf cards would double the triangles.
      mesh.castShadow = shadow && !ctx.lowPower;
      // Allocate the colour buffer now, so the shader variant with instance colours is compiled up front.
      if (colors) mesh.setColorAt(0, colors[members[0]!] as THREE.Color);
      const level = layer.addMesh(mesh, members, matrices, tier, (i) => all[i]!.owner, colors, extra);
      pickables.push({ mesh, owner: level.owner });
      // The instanced mesh is allocated in one go: its size is the step's.
      yield { name: "layer merge", units: members.length };
    }

    const every = all.map((_, i) => i);
    yield* add(boleGeometry(), trunk, every, boleM, 0, true);
    for (const form of CROWN_FORMS) {
      const ofForm = every.filter((i) => formOf(all[i]!.habit) === form);
      if (!ofForm.length) continue;
      const model = nearModelOfForm(form);
      yield* add(model.branches, branchMat, ofForm, nearM, 0, true);
      // A tree not in leaf draws no leaf cards, so what it shows matches the shadow it casts.
      yield* add(
        model.leaves,
        cardMat,
        ofForm.filter((i) => all[i]!.leafy),
        nearM,
        0,
        false,
        nearColors,
      );
    }
    // Past the near trees each tree is one picture of the same tree, on one card and a trunk strip: 4 triangles.
    const sheet = crownSheet();
    const far = farTreeGeometry();
    const leafMaterial = withSeqFilter(far.leaf);
    drawAsCrownViews(leafMaterial as THREE.MeshLambertMaterial, sheet);
    // A bare tree keeps only its trunk strip, the first two triangles.
    const bareGeometry = far.crown.clone();
    bareGeometry.setIndex(
      (far.crown.index!.array as ArrayLike<number>).length
        ? Array.from(far.crown.index!.array).slice(0, 6)
        : [],
    );
    const rootOf = (i: number) => {
      const p = all[i]!;
      return -(p.size.crownBase + crownH(p) / 2) / (crownH(p) / 2);
    };
    function* farLevel(tier: Tier, leafy: boolean): Generator<RecipeStep, void> {
      const members = every.filter((i) => all[i]!.leafy === leafy);
      if (!members.length) return;
      const geometry = (leafy ? far.crown : bareGeometry).clone();
      const root = new THREE.InstancedBufferAttribute(new Float32Array(members.length), 1);
      const kind = new THREE.InstancedBufferAttribute(new Float32Array(members.length), 1);
      geometry.setAttribute("crownRoot", root);
      geometry.setAttribute("crownType", kind);
      let card: THREE.InstancedMesh | null = null;
      yield* add(geometry, leafMaterial, members, farM, tier, false, farColors, {
        place: (n, i) => {
          root.setX(n, rootOf(i));
          kind.setX(n, formIndex(all[i]!.habit));
        },
        placed: () => {
          root.needsUpdate = true;
          kind.needsUpdate = true;
          if (card) card.boundingBox = null;
        },
      });
      card = pickables.at(-1)!.mesh as THREE.InstancedMesh;
      // The shader turns the card to the walker, so a tap is tested against the crown, not the card's own plane.
      card.raycast = crownRaycast;
      // The shader lays the card out, so its true reach is worked out here: from the ground point of each
      // trunk to the top of its card, across the card's own width.
      const at = new THREE.Vector3();
      const scale = new THREE.Vector3();
      const m = new THREE.Matrix4();
      const whole = card;
      whole.computeBoundingBox = () => {
        const box = (whole.boundingBox ??= new THREE.Box3()).makeEmpty();
        for (let n = 0; n < whole.count; n++) {
          whole.getMatrixAt(n, m);
          m.decompose(at, q, scale);
          const reach = 1.29 * scale.x;
          box.expandByPoint(new THREE.Vector3(at.x - reach, at.y + root.getX(n) * scale.y, at.z - reach));
          box.expandByPoint(new THREE.Vector3(at.x + reach, at.y + 1.29 * scale.y, at.z + reach));
        }
      };
      whole.computeBoundingSphere = () => {
        whole.computeBoundingBox();
        whole.boundingSphere ??= new THREE.Sphere();
        whole.boundingBox!.getBoundingSphere(whole.boundingSphere);
      };
    }
    for (const tier of [1, 2] as const) for (const leafy of [true, false]) yield* farLevel(tier, leafy);
    // A tree in leaf casts the shadow of a body inside its crown beside its branches; the leaf cards cast none. The
    // body writes neither colour nor depth, so it only darkens the ground. Not pickable, and not built in
    // low power, where nothing casts.
    if (!ctx.lowPower) {
      const veil = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
      for (const form of CROWN_FORMS) {
        const members = every.filter((i) => all[i]!.leafy && formOf(all[i]!.habit) === form);
        if (!members.length) continue;
        const mesh = new THREE.InstancedMesh(nearModelOfForm(form).veil, veil, members.length);
        mesh.castShadow = true;
        // Invisible, so a ray passes through it.
        mesh.raycast = () => {};
        layer.addMesh(mesh, members, nearM, 0, (i) => all[i]!.owner);
        yield { name: "layer merge", units: members.length };
      }
    }
    yield* layer.partitionSteps(INSTANCE_SLICE);
    // A flyer keeps out of each crown: its footprint as an eight-sided outline, up to the tree's top.
    const obstacles: Obstacle[] = all.map((p) => {
      const [e, n] = p.at;
      const r = Math.max(0.3, p.size.spread / 2);
      const ring = Array.from({ length: 9 }, (_, k) => {
        const a = ((k % 8) * Math.PI) / 4;
        return [e + r * Math.cos(a), n + r * Math.sin(a)] as [number, number];
      });
      return {
        id: features[p.owner]?.properties._id ?? "",
        kind: "tree",
        ring,
        top: ctx.groundHeight(e, n) + p.size.height,
      };
    });
    return { object: layer, pickables, features, obstacles };
  },
});
