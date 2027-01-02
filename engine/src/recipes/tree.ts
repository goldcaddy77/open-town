// The `tree` recipe: each tree is drawn in summer leaf from its habit (a shape from a closed set)
// at its own height, crown spread and trunk size, at one of three levels by distance from the camera:
// near (a forking trunk and alpha-tested leaf cards, from a few seeded models), and middle and far (two crossed
// pictures of a leafy crown from the crown sheet, 4 triangles, read at the viewing angle nearest the camera's; a
// bare tree, with `tree.in_leaf: false`, is a trunk alone). Everything is instanced, so draw calls follow the
// number of habits in use, never the number of trees. Trees are moved between levels only when the
// camera has moved or turned (leaves go to the trees in view first), with a wider drop distance than
// pick-up distance so none flicker at an edge.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import { TREE_HABITS, type TreeHabit } from "@opentown/contracts";
import * as THREE from "three";
import { withCrownLight, withSeqFilter } from "../render/shared";
import {
  angleRow,
  anglesFor,
  bakeCrownSheet,
  CROWN_KINDS,
  type CrownKind,
  crownCards,
  crownKindOf,
  crownTexture,
} from "./crown-sheet";
import { INSTANCE_SLICE, inSlices } from "./slices";
import {
  habitFor,
  midTrunkGeometry,
  POINTED,
  treeColor,
  treeInputs,
  treeSize,
  trunkGeometry,
} from "./tree-habits";
import { boleGeometry, boleShare, leafMask, NEAR_VARIANTS, nearModel, SKELETON_TRUNK } from "./tree-near";
import { type Built, defineSteppedRecipe, pointOf, type RecipeContext, type RecipeStep } from "./types";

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

/**
 * The shadow-only crown: a six-sided double cone, 12 triangles, one unit up like every crown and one
 * across at its widest corner (six sides, so 0.87 across the other way). `widest` is the height of the
 * widest ring: a pointed habit is widest at its base, any other near the middle. It stays this coarse so
 * the extra shadow triangles are a small share of the near skeleton's.
 */
function shadowCrown(widest: number): THREE.BufferGeometry {
  const sides = 6;
  const pos: number[] = [0, 0, 0, 0, 1, 0];
  for (let k = 0; k < sides; k++) {
    const a = (k / sides) * Math.PI * 2;
    pos.push(Math.cos(a) * 0.5, widest, Math.sin(a) * 0.5);
  }
  const idx: number[] = [];
  for (let k = 0; k < sides; k++) {
    const a = 2 + k;
    const b = 2 + ((k + 1) % sides);
    idx.push(0, a, b, 1, b, a);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

type Put = {
  owner: number;
  at: [number, number];
  size: ReturnType<typeof treeSize>["size"];
  habit: TreeHabit;
  seed: number;
  variant: number;
  color: THREE.Color;
  /** In leaf: a crown that casts a shadow. Only a claim of `tree.in_leaf: false` makes a tree bare. */
  leafy: boolean;
  /** Which crown picture of the sheet the tree is drawn as past the near trees. */
  kind: CrownKind;
};

type Level = {
  mesh: THREE.InstancedMesh;
  members: number[];
  matrices: THREE.Matrix4[];
  tiers: Tier[];
  /** The viewing-angle row of the crown sheet this level draws; null for a level that reads no row. */
  row: number | null;
  colors: THREE.Color[] | null;
  chosen: number[];
  owner: (n: number) => number;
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
  /** The crown-sheet row of every tree for the camera now. */
  private rows: Uint8Array | null = null;
  private lastHeading: [number, number] | null = null;
  private lastAt = -Infinity;
  constructor(
    private spots: [number, number][],
    private lowPower = false,
    /** Height of the middle of each tree's crown, metres: the viewing angle to it picks the crown picture's row. */
    private crownMid: ArrayLike<number> | null = null,
  ) {
    super();
  }
  addMesh(
    mesh: THREE.InstancedMesh,
    members: number[],
    matrices: THREE.Matrix4[],
    tier: Tier | Tier[],
    ownerOf: (tree: number) => number,
    colors: THREE.Color[] | null = null,
    row: number | null = null,
  ): Level {
    const level: Level = {
      mesh,
      members,
      matrices,
      tiers: Array.isArray(tier) ? tier : [tier],
      row,
      colors,
      chosen: [],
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
    this.rows = null;
    this.lastHeading = null;
    this.lastAt = -Infinity;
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
    // The crown picture's viewing angle: from the camera up (or level) to the middle of each crown.
    const rows = new Uint8Array(this.spots.length);
    if (cam && this.crownMid)
      this.spots.forEach(([x, z], i) => {
        const d = Math.hypot(x - cam.x, z - cam.z);
        const deg = (Math.atan2(cam.y - this.crownMid![i]!, Math.max(d, 1e-6)) * 180) / Math.PI;
        rows[i] = angleRow(deg, this.lowPower);
      });
    this.rows = rows;
    for (const l of this.levelList) {
      l.chosen = l.members.filter(
        (i) => l.tiers.includes(tiers[i] as Tier) && (l.row === null || rows[i] === l.row),
      );
      l.chosen.forEach((i, n) => {
        l.mesh.setMatrixAt(n, l.matrices[i] as THREE.Matrix4);
        if (l.colors) l.mesh.setColorAt(n, l.colors[i] as THREE.Color);
      });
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
    const tiers = this.tiers;
    const rows = new Uint8Array(this.spots.length);
    this.rows = rows;
    for (const l of this.levelList) {
      l.chosen = l.members.filter(
        (i) => l.tiers.includes(tiers[i] as Tier) && (l.row === null || rows[i] === l.row),
      );
      yield* inSlices("layer instances", l.chosen, batch, (i, n) => {
        l.mesh.setMatrixAt(n, l.matrices[i] as THREE.Matrix4);
        if (l.colors) l.mesh.setColorAt(n, l.colors[i] as THREE.Color);
      });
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
    const rowsBefore = this.rows;
    const persp = camera as THREE.PerspectiveCamera;
    const viewHalf = persp.isPerspectiveCamera
      ? (Math.atan(persp.aspect * Math.tan((persp.fov * Math.PI) / 360)) * 180) / Math.PI
      : VIEW_HALF_DEG;
    this.partition(at, heading, viewHalf);
    const after = this.tiers as Uint8Array | null;
    const rowsAfter = this.rows as Uint8Array | null;
    const changed =
      !before ||
      !after ||
      before.length !== after.length ||
      before.some((t, i) => t !== after[i]) ||
      !rowsBefore ||
      !rowsAfter ||
      rowsBefore.some((r, i) => r !== rowsAfter[i]);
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
        variant: seed % NEAR_VARIANTS,
        color: treeColor(seed, habit === "conifer"),
        leafy: f.properties["tree.in_leaf"] !== false,
        kind: crownKindOf(habit),
      });
      yield 1;
    }

    const q = new THREE.Quaternion();
    const spin = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const bark = (side?: THREE.Side) =>
      withSeqFilter(new THREE.MeshLambertMaterial({ color: BARK, ...(side === undefined ? {} : { side }) }));
    // The leaf colour of each tree comes from instance colours; the sheet's gain brings its mean shade to the near leaves', so a far
    // tree's mean colour is the same as a near one's.
    const sheet = bakeCrownSheet(ctx.lowPower);
    const pictureMat = withCrownLight(
      withSeqFilter(
        new THREE.MeshLambertMaterial({
          color: new THREE.Color(sheet.gain, sheet.gain, sheet.gain),
          map: crownTexture(ctx.lowPower),
          alphaTest: 0.5,
          side: THREE.DoubleSide,
        }),
      ),
    );
    const cardMat = withSeqFilter(
      new THREE.MeshLambertMaterial({
        color: "#ffffff",
        map: leafMask(),
        alphaTest: 0.5,
        side: THREE.DoubleSide,
      }),
    );

    // Each tree's matrices are worked out once, in the layer's own frame.
    const base = (p: Put) => new THREE.Vector3(p.at[0], ctx.groundHeight(p.at[0], p.at[1]), -p.at[1]);
    const crownH = (p: Put) => p.size.height - p.size.crownBase;
    const trunkTop = (p: Put, share: number) =>
      Math.min(p.size.height, Math.max(0.5, p.size.crownBase + crownH(p) * share));
    /** One matrix for each tree, made a slice of trees at a time: the page may take a turn between slices. */
    function* matricesOf(make: (p: Put) => THREE.Matrix4): Generator<RecipeStep, THREE.Matrix4[]> {
      const out: THREE.Matrix4[] = new Array(all.length);
      yield* inSlices("layer instances", all, INSTANCE_SLICE, (p, i) => {
        out[i] = make(p);
      });
      return out;
    }
    const trunkOf = (share: number) => (p: Put) =>
      new THREE.Matrix4().compose(
        base(p),
        q,
        new THREE.Vector3(p.size.trunkRadius, trunkTop(p, share), p.size.trunkRadius),
      );
    const trunkM = yield* matricesOf(trunkOf(0.4));
    // The bole ends where the near skeleton forks (or starts, for a leader), and ends within about 10% of the
    // skeleton trunk's width, so the trunk forks without a stub or a ledge.
    const boleM = yield* matricesOf((p) => {
      const top = SKELETON_TRUNK * p.size.spread;
      const r = Math.min(top / 0.55 / 0.9, Math.max(top / 0.55 / 1.1, p.size.trunkRadius));
      return new THREE.Matrix4().compose(
        base(p),
        q,
        new THREE.Vector3(r, Math.max(0.3, p.size.crownBase + crownH(p) * boleShare(p.habit)), r),
      );
    });
    const crownAt = (p: Put, rot: THREE.Quaternion) => {
      const at = base(p);
      at.y += p.size.crownBase;
      return new THREE.Matrix4().compose(at, rot, new THREE.Vector3(p.size.spread, crownH(p), p.size.spread));
    };
    const crownM = yield* matricesOf((p) => crownAt(p, q));
    // The whole tree, ground to top, for its picture (which draws its own trunk).
    const wholeM = yield* matricesOf((p) =>
      new THREE.Matrix4().compose(base(p), q, new THREE.Vector3(p.size.spread, p.size.height, p.size.spread)),
    );
    const nearM = yield* matricesOf((p) => crownAt(p, spin.setFromAxisAngle(up, (p.seed % 6283) / 1000)));
    const colors = all.map((p) => p.color);

    const layer = new TreeLevels(
      all.map((p) => [p.at[0], -p.at[1]] as [number, number]),
      ctx.lowPower,
      all.map((p) => ctx.groundHeight(p.at[0], p.at[1]) + p.size.crownBase + crownH(p) / 2),
    );
    layer.name = "tree";
    const pickables: Built["pickables"] = [];
    function* add(
      geometry: THREE.BufferGeometry,
      material: THREE.Material,
      members: number[],
      matrices: THREE.Matrix4[],
      tier: Tier | Tier[],
      shadow: boolean,
      tinted = false,
      row: number | null = null,
    ): Generator<RecipeStep, void> {
      if (!members.length) return;
      const mesh = new THREE.InstancedMesh(geometry, material, members.length);
      // Only the near trunk, branches and the shadow crown cast shadows: the leaf cards would double the triangles.
      mesh.castShadow = shadow && !ctx.lowPower;
      // Allocate the colour buffer now, so the shader variant with instance colours is compiled up front.
      if (tinted) mesh.setColorAt(0, colors[members[0]!] as THREE.Color);
      const level = layer.addMesh(
        mesh,
        members,
        matrices,
        tier,
        (i) => all[i]!.owner,
        tinted ? colors : null,
        row,
      );
      pickables.push({ mesh, owner: level.owner });
      // The instanced mesh is allocated in one go: its size is the step's.
      yield { name: "layer merge", units: members.length };
    }

    const every = all.map((_, i) => i);
    const trunk = bark();
    const branchMat = bark(THREE.DoubleSide);
    yield* add(boleGeometry(), trunk, every, boleM, 0, true);
    // Past the near trees a leafy tree is its crown picture (trunk drawn in it); only a bare tree needs a trunk.
    const bare = every.filter((i) => !all[i]!.leafy);
    yield* add(midTrunkGeometry(), trunk, bare, trunkM, 1, false);
    yield* add(trunkGeometry(true), trunk, bare, trunkM, 2, false);
    const leafyAll = every.filter((i) => all[i]!.leafy);
    for (const kind of CROWN_KINDS) {
      const ofKind = leafyAll.filter((i) => all[i]!.kind === kind);
      for (let row = 0; row < anglesFor(ctx.lowPower).length; row++)
        yield* add(crownCards(kind, row, ctx.lowPower), pictureMat, ofKind, wholeM, [1, 2], false, true, row);
    }
    for (const habit of TREE_HABITS) {
      const ofHabit = every.filter((i) => all[i]!.habit === habit);
      if (!ofHabit.length) continue;
      for (let v = 0; v < NEAR_VARIANTS; v++) {
        const members = ofHabit.filter((i) => all[i]!.variant === v);
        if (!members.length) continue;
        const model = nearModel(habit, v);
        yield* add(model.branches, branchMat, members, nearM, 0, true);
        // A tree not in leaf draws no leaf cards, so what it shows matches the shadow it casts.
        yield* add(
          model.leaves,
          cardMat,
          members.filter((i) => all[i]!.leafy),
          nearM,
          0,
          false,
          true,
        );
      }
    }
    // A tree in leaf casts the shadow of a simple crown beside its branches; the leaf cards cast none. The
    // crown writes neither colour nor depth, so it only darkens the ground. Not pickable, and not built in
    // low power, where nothing casts.
    if (!ctx.lowPower) {
      const veil = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
      function* shadowMesh(widest: number, members: number[]): Generator<RecipeStep, void> {
        if (!members.length) return;
        const mesh = new THREE.InstancedMesh(shadowCrown(widest), veil, members.length);
        mesh.castShadow = true;
        // Invisible, so a ray passes through it.
        mesh.raycast = () => {};
        layer.addMesh(mesh, members, crownM, 0, (i) => all[i]!.owner);
        yield { name: "layer merge", units: members.length };
      }
      const leafy = every.filter((i) => all[i]!.leafy);
      yield* shadowMesh(
        0.55,
        leafy.filter((i) => !POINTED.has(all[i]!.habit)),
      );
      yield* shadowMesh(
        0.05,
        leafy.filter((i) => POINTED.has(all[i]!.habit)),
      );
    }
    yield* layer.partitionSteps(INSTANCE_SLICE);
    return { object: layer, pickables, features };
  },
});
