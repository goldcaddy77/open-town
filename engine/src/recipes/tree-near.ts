// The near level of a tree: a branching skeleton and the leaf sprays on it, grown by Open Cambridge's tree code
// (`viewer/tree-growth.mjs`, MIT; see NOTICE.md) and painted with its leaf sheet. One model for each of the six
// crown forms, grown at the size `viewer/bake-crowns.mjs` grows the crown pictures at, so the tree just past the
// near ones is a picture of this very tree. Models are in crown space: one unit across and one up, standing on
// y = 0, so an instance scaled by (spread, crown height, spread) has the tree's own size.
import type { TreeHabit } from "@opentown/contracts";
import * as THREE from "three";
import { cells, groupCells, leafHang, sheetUV, stemHeight } from "../../../viewer/leaf-shapes.mjs";
import { coreFaces, coreSpots, crownCore, inCore } from "../../../viewer/tree-core.mjs";
import { growTree, habits, leafLayers, random } from "../../../viewer/tree-growth.mjs";
import {
  BAKE_REACH,
  BAKE_SIZE,
  CROWN_FORMS,
  type CrownForm,
  crownSeed,
  formOf,
  LEAF_NAME,
  leafKindOf,
  leafSheetTexture,
} from "./crown-sheet";

/** Models of a form: one, since the crown pictures are of that one tree. */
export const NEAR_VARIANTS = 1;
/** Triangles of one near tree, trunk, branches and leaves together. */
export const NEAR_TRIANGLES = 3900;
/** Triangles the wood may take, thickest limbs first. */
const WOOD_TRIANGLES = 1000;
const BOLE_SIDES = 8;
const BOLE_RINGS = 3;
const TAU = Math.PI * 2;

/** Where the bole ends, as a share of the crown height above the crown base: a leader's bole runs up past the lowest foliage. */
export function boleShare(habit: TreeHabit): number {
  return formOf(habit) === "Conifer" ? 0.14 : 0.1;
}

/** The trunk up to the first fork: radius 1 at the base to 0.55 at the top, height 1. Scaled per tree. */
export function boleGeometry(): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(0.55, 1, 1, BOLE_SIDES, BOLE_RINGS, true).translate(0, 0.5, 0);
}

export interface NearModel {
  branches: THREE.BufferGeometry;
  leaves: THREE.BufferGeometry;
  /** The dark body inside the crown, as a shape that only casts a shadow: 80 triangles. */
  veil: THREE.BufferGeometry;
  /** The trunk's radius where the bole ends, per unit of crown spread. */
  trunkRadius: number;
}

interface Grown {
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  z: ArrayLike<number>;
  r: ArrayLike<number>;
  parent: ArrayLike<number>;
  heir: ArrayLike<number>;
  tips: number[];
  shoots: number[];
}
interface Size {
  height: number;
  base: number;
  spread: number[];
  dbh: number;
  profile: null;
  rough: number;
}

/** The tree the crown picture of a form is of: the bake's own size and seed. */
export function bakeTree(form: CrownForm): { g: Grown; size: Size; seed: number } {
  const seed = crownSeed(CROWN_FORMS.indexOf(form));
  const value = random(seed);
  const size: Size = {
    height: BAKE_SIZE.height,
    base: BAKE_SIZE.base,
    spread: Array.from({ length: 8 }, () => BAKE_SIZE.spreadLow + BAKE_SIZE.spreadRange * value()),
    dbh: BAKE_SIZE.dbh,
    profile: null,
    rough: seed,
  };
  return { g: growTree(size, form, seed) as unknown as Grown, size, seed };
}

const cube = (s: Size) => Math.cbrt((s.height - s.base) * Math.max(...s.spread) ** 2);
const sprayWidth = (s: Size) => Math.min((cube(s) / 23) * 3.6, 2.9 + (cube(s) / 23) * 0.45);

class Soup {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  geometry(leaf: boolean): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    if (leaf) {
      g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
      g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    }
    return g;
  }
}

/** A three-sided tube through points with a radius each, in crown space. */
function tube(s: Soup, run: { p: THREE.Vector3; r: number }[]): void {
  const ring = (k: number, d: THREE.Vector3): THREE.Vector3 => {
    const ref = Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const p1 = new THREE.Vector3().crossVectors(d, ref).normalize();
    const p2 = new THREE.Vector3().crossVectors(d, p1);
    return p1.multiplyScalar(Math.cos((k * TAU) / 3)).addScaledVector(p2, Math.sin((k * TAU) / 3));
  };
  for (let i = 1; i < run.length; i++) {
    const a = run[i - 1]!;
    const b = run[i]!;
    const d = b.p.clone().sub(a.p);
    if (d.lengthSq() < 1e-12) continue;
    d.normalize();
    for (let k = 0; k < 3; k++) {
      const n0 = ring(k, d);
      const n1 = ring(k + 1, d);
      const a0 = a.p.clone().addScaledVector(n0, a.r);
      const a1 = a.p.clone().addScaledVector(n1, a.r);
      const b0 = b.p.clone().addScaledVector(n0, b.r);
      const b1 = b.p.clone().addScaledVector(n1, b.r);
      for (const [v, n] of [
        [a0, n0],
        [a1, n1],
        [b0, n0],
        [a1, n1],
        [b1, n1],
        [b0, n0],
      ] as const) {
        s.pos.push(v.x, v.y, v.z);
        s.nor.push(n.x, n.y, n.z);
      }
    }
  }
}

/** Every run of wood, thickest first: a leader, or a limb with the point on its parent it leaves from. */
function runs(
  g: Grown,
  cutY: number,
  toCrown: (i: number) => THREE.Vector3,
  radiusOf: (i: number) => number,
) {
  const out: { lead: number; pts: { p: THREE.Vector3; r: number }[] }[] = [];
  for (let i = 0; i < g.x.length; i++) {
    const p = g.parent[i]!;
    if (p >= 0 && g.heir[p] === i) continue;
    const chain: number[] = [];
    for (let k = i; k >= 0; k = g.heir[k]!) chain.push(k);
    const trunk = p < 0;
    if (trunk && chain.length < 2) continue;
    const from = trunk ? [] : [p];
    let pts = [...from, ...chain].map((k) => ({ p: toCrown(k), r: radiusOf(k) }));
    if (trunk) {
      // The bole is a mesh of its own up to the fork: the skeleton's trunk starts there.
      const keep = chain.filter((k) => g.y[k]! >= cutY);
      const below = chain.filter((k) => g.y[k]! < cutY).at(-1);
      pts = keep.map((k) => ({ p: toCrown(k), r: radiusOf(k) }));
      if (below !== undefined && keep.length) {
        const a = below;
        const b = keep[0]!;
        const t = (cutY - g.y[a]!) / (g.y[b]! - g.y[a]!);
        const q = toCrown(a).lerp(toCrown(b), t);
        pts.unshift({ p: q, r: radiusOf(a) + (radiusOf(b) - radiusOf(a)) * t });
      }
    }
    // A limb that starts far below the crown base hangs under the tree: leave it out.
    if (!trunk && pts[0]!.p.y < -0.12) continue;
    if (pts.length > 1) out.push({ lead: radiusOf(i), pts });
  }
  return out.sort((a, b) => b.lead - a.lead);
}

/**
 * The normal a leaf is lit by, whichever way its card faces: the crown picture's own (`applyCrownViews` lights a far
 * crown with `.74` up and `.25` toward the walker), which from outside the crown is `.25` outward. So a tree lit just
 * inside the near level and just past it is lit the same. `x` and `z` are the leaf's place across the crown.
 */
export function crownLitNormal(x: number, z: number): [number, number, number] {
  const m = Math.hypot(x, z);
  const k = m > 0 ? Math.min(1, m / 0.25) / m : 0;
  const nx = 0.25 * x * k;
  const nz = 0.25 * z * k;
  const len = Math.hypot(nx, 0.74, nz);
  return [nx / len, 0.74 / len, nz / len];
}

const corners: readonly [number, number][] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

const made = new Map<CrownForm, NearModel>();
/** The near model of a form, built once. */
export function nearModelOfForm(form: CrownForm): NearModel {
  const hit = made.get(form);
  if (hit) return hit;
  const { g, size, seed } = bakeTree(form);
  const crown = size.height - size.base;
  const across = 2 * BAKE_REACH;
  const kind = leafKindOf(form);
  const needles = habits[form].needles as boolean;
  const toCrown = (i: number) =>
    new THREE.Vector3(g.x[i]! / across, (g.y[i]! - size.base) / crown, g.z[i]! / across);
  const radiusOf = (i: number) => Math.max(g.r[i]!, 0.02) / across;
  const share = form === "Conifer" ? 0.14 : 0.1;
  const cutY = size.base + crown * share;

  // Wood: the thickest runs first, until the triangles are spent.
  const wood = new Soup();
  let spent = 0;
  for (const run of runs(g, cutY, toCrown, radiusOf)) {
    const cost = (run.pts.length - 1) * 6;
    if (spent + cost > WOOD_TRIANGLES) continue;
    tube(wood, run.pts);
    spent += cost;
  }
  let trunkAt = 0;
  for (let k = 0; k >= 0 && g.y[k]! < cutY; k = g.heir[k]!) trunkAt = g.heir[k]! >= 0 ? g.heir[k]! : k;
  const trunkRadius = radiusOf(trunkAt);

  // Sprays: one at each twig end and each shoot, as Open Cambridge lays them out.
  const rand = random(seed + 77);
  const dense = leafLayers(habits[form]) / 3.7;
  const wide = sprayWidth(size);
  const step = cube(size) / 23;
  const more = Math.min(5.5, 1.25 * dense ** 1.3 * ((step * 3.6) / wide) ** 1.9);
  type Spray = { at: number[]; way: number[]; held: number };
  const list: Spray[] = [];
  const spray = (i: number, portion: number, tip: boolean) => {
    const p = g.parent[i]!;
    const way = [g.x[i]! - g.x[p]!, g.y[i]! - g.y[p]!, g.z[i]! - g.z[p]!];
    const l = Math.hypot(way[0]!, way[1]!, way[2]!) || 1;
    for (let n = more * portion, k = 0; n > 0; n--, k++) {
      if (n < 1 && rand() >= n) break;
      const first = tip && !k;
      const turn = first ? (rand() - 0.5) * 0.5 : ((k + i) % 2 ? 1 : -1) * (0.5 + 0.8 * rand());
      const back = first ? 0 : rand();
      const c = Math.cos(turn);
      const s = Math.sin(turn);
      const x = way[0]! / l;
      const z = way[2]! / l;
      list.push({
        at: [g.x[i]! - way[0]! * back, g.y[i]! - way[1]! * back, g.z[i]! - way[2]! * back],
        way: [x * c - z * s, way[1]! / l + (rand() - 0.5) * 0.3, x * s + z * c],
        held: first ? 0.3 : 0.1,
      });
    }
  };
  for (const i of g.tips) spray(i, 0.85, true);
  for (const i of g.shoots) spray(i, 0.8, false);

  // A body inside the crown stops daylight showing through it; sprays buried in it are left out.
  const points = list.map((s) => s.at);
  const fitted = crownCore(points, 0.74 * Math.min(1, 0.55 + (0.45 * leafLayers(habits[form])) / 3.7));
  const body = !needles && fitted.deep > Math.max(6, 2.2 * wide);
  const shown = body ? list.filter((s) => !inCore(fitted, s.at)) : list;

  const leaves = new Soup();
  const toUnit = (x: number, y: number, z: number): [number, number, number] => [
    x / across,
    (y - size.base) / crown,
    z / across,
  ];
  if (body) {
    const cell = (groupCells(kind) as number[])[seed & 1]!;
    const start = leaves.pos.length / 3;
    fitted.corners.forEach(([x, y, z]: number[], i: number) => {
      const spot = coreSpots[i] as number;
      const [ux, uy, uz] = toUnit(x!, y!, z!);
      leaves.pos.push(ux, uy, uz);
      leaves.nor.push(...crownLitNormal(ux, uz));
      leaves.uv.push(...(sheetUV(cell, spot & 1 ? 0.7 : 0.3, spot & 2 ? 0.7 : 0.3) as [number, number]));
      const l = 0.46 + (0.3 * (y! - size.base)) / crown;
      leaves.col.push(l, l, l * 0.9);
    });
    const order: number[] = [];
    for (const f of coreFaces as number[][]) order.push(start + f[0]!, start + f[1]!, start + f[2]!);
    // Indexed faces become a triangle soup, like everything else in the model.
    const flat = new Soup();
    for (const ix of order) {
      flat.pos.push(leaves.pos[ix * 3]!, leaves.pos[ix * 3 + 1]!, leaves.pos[ix * 3 + 2]!);
      flat.nor.push(leaves.nor[ix * 3]!, leaves.nor[ix * 3 + 1]!, leaves.nor[ix * 3 + 2]!);
      flat.uv.push(leaves.uv[ix * 2]!, leaves.uv[ix * 2 + 1]!);
      flat.col.push(leaves.col[ix * 3]!, leaves.col[ix * 3 + 1]!, leaves.col[ix * 3 + 2]!);
    }
    leaves.pos = flat.pos;
    leaves.nor = flat.nor;
    leaves.uv = flat.uv;
    leaves.col = flat.col;
  }
  const bodyTriangles = leaves.pos.length / 9;
  const budget = Math.floor((NEAR_TRIANGLES - BOLE_SIDES * BOLE_RINGS * 2 - spent - bodyTriangles) / 2);
  const count = Math.min(budget, shown.length);
  const hang = leafHang(LEAF_NAME[form], needles) as number;
  const cellList = (
    kind === "needles" ? [7] : ((cells as Record<string, number[]>)[kind] as number[])
  ) as number[];
  const climb = 0.75 - 0.6 * hang;
  for (let n = 0; n < count; n++) {
    const s = shown[Math.floor((n * shown.length) / count)]!;
    const r = random(seed * 31 + 7919 * (n + 1));
    const w = wide * (0.85 + 0.35 * r());
    const h = w * (0.88 + 0.24 * r());
    let dx = s.way[0]!;
    let dz = s.way[2]!;
    let flat = Math.hypot(dx, dz);
    if (flat < 0.15) {
      const a = r() * TAU;
      dx = Math.cos(a);
      dz = Math.sin(a);
      flat = 1;
    }
    dx /= flat;
    dz /= flat;
    const slope = Math.max(-1, Math.min(climb, s.way[1]! / Math.max(0.3, flat)) - 0.55 * hang);
    const m = Math.hypot(1, slope);
    // Axes along the twig (a), up the card (b) and out of it (nn).
    const ax = dx / m;
    const ay = slope / m;
    const az = dz / m;
    const ux = -dx * ay;
    const uy = 1 / m;
    const uz = -dz * ay;
    const lean = (r() < 0.5 ? -1 : 1) * (needles ? 1.1 + r() * 0.35 : 0.25 + (1.05 - 0.35 * hang) * r());
    const c = Math.cos(lean);
    const sn = Math.sin(lean);
    const bx = ux * c - dz * sn;
    const by = uy * c;
    const bz = uz * c + dx * sn;
    const ny = -uy * sn;
    const cell = cellList[Math.floor(r() * cellList.length)]!;
    const sink = w * (0.06 + 0.2 * hang);
    const bulge = w * 0.13 * (r() < 0.5 ? -1 : 1);
    const middle =
      s.at[1]! + ay * w * (0.5 - s.held) + by * h * (0.5 - stemHeight) + ny * bulge - sink * 0.25;
    const shade = 1.3 * (0.82 + 0.34 * r()) * (0.9 + (0.32 * (middle - size.base)) / Math.max(1, crown));
    const place = corners.map(([u, v]) => {
      const along = w * (u - s.held);
      const over = h * (v - stemHeight);
      return [
        s.at[0]! + ax * along + bx * over,
        Math.max(0.2, s.at[1]! + ay * along + by * over - sink * u * u),
        s.at[2]! + az * along + bz * over,
        v,
      ] as const;
    });
    for (const k of [0, 1, 2, 0, 2, 3]) {
      const [x, y, z, v] = place[k]!;
      const [px, py, pz] = toUnit(x, y, z);
      leaves.pos.push(px, py, pz);
      leaves.nor.push(...crownLitNormal(px, pz));
      leaves.uv.push(...(sheetUV(cell, corners[k]![0], corners[k]![1]) as [number, number]));
      const l = shade * (0.68 + v * 0.54);
      leaves.col.push(l, l, l);
    }
  }

  // The shadow body: a core fitted out to the crown's edge, whether or not a core is drawn (a conifer's is not).
  const veil = new Soup();
  const shadowCore = crownCore(points, 1);
  for (const f of coreFaces as number[][])
    for (const k of f) {
      const [x, y, z] = shadowCore.corners[k] as number[];
      veil.pos.push(...toUnit(x!, y!, z!));
    }
  const veilGeometry = veil.geometry(false);
  veilGeometry.deleteAttribute("normal");

  const model: NearModel = {
    branches: wood.geometry(false),
    leaves: leaves.geometry(true),
    veil: veilGeometry,
    trunkRadius,
  };
  // Every street draws the same few shapes, so none frees them when it leaves.
  model.branches.userData.shared = true;
  model.leaves.userData.shared = true;
  model.veil.userData.shared = true;
  made.set(form, model);
  return model;
}

/** The seeded near model of a habit and variant, built once (the model of the habit's form). */
export function nearModel(habit: TreeHabit, _variant = 0): NearModel {
  return nearModelOfForm(formOf(habit));
}

/** The trunk's radius at the fork, per metre of crown spread. */
export function skeletonTrunk(habit: TreeHabit): number {
  return nearModel(habit).trunkRadius;
}

/** Triangles of one near tree: bole, branches and leaf cards. */
export function nearTriangles(habit: TreeHabit, variant = 0): number {
  const m = nearModel(habit, variant);
  return (
    BOLE_SIDES * BOLE_RINGS * 2 +
    (m.branches.getAttribute("position").count + m.leaves.getAttribute("position").count) / 3
  );
}

let fallback: THREE.DataTexture | null = null;
let painted: THREE.Texture | null | undefined;

/** A small cluster of leaves as an alpha mask, made in code: what a page with no canvas (a test) draws with. */
function leafMaskFallback(): THREE.DataTexture {
  if (fallback) return fallback;
  const n = 32;
  const data = new Uint8Array(n * n * 4);
  const leaflets = [0, 1, 2, 3, 4].map((k) => {
    const a = -1.2 + k * 0.6;
    return { cx: 0.5 + Math.sin(a) * 0.17, cy: 0.5 + Math.cos(a) * 0.17 - 0.02, a };
  });
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const px = (x + 0.5) / n;
      const py = (y + 0.5) / n;
      const inside = leaflets.some((l) => {
        const dx = px - l.cx;
        const dy = py - l.cy;
        const along = dx * Math.sin(l.a) + dy * Math.cos(l.a);
        const across = dx * Math.cos(l.a) - dy * Math.sin(l.a);
        return (along / 0.2) ** 2 + (across / 0.075) ** 2 <= 1;
      });
      const i = (y * n + x) * 4;
      const shade = 215 + ((x * 7 + y * 13) % 40);
      data[i] = data[i + 1] = data[i + 2] = shade;
      data[i + 3] = inside ? 255 : 0;
    }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  fallback = t;
  return t;
}

/** The leaf picture of every near tree: Open Cambridge's painted sheet, a quarter as wide on a phone. */
export function leafMask(lowPower = false): THREE.Texture {
  if (painted === undefined) painted = leafSheetTexture(lowPower);
  return painted ?? leafMaskFallback();
}
