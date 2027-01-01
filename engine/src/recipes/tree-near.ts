// The near level of a tree: a few seeded models per habit, each a forking branch skeleton plus alpha-tested
// leaf cards, made once on load and instanced. Models are in crown space: one unit across and one up,
// standing on y = 0, so an instance scaled by (spread, crown height, spread) has the tree's own size.
import { TREE_HABITS, type TreeHabit } from "@opentown/contracts";
import * as THREE from "three";
import { radiusAt, rng } from "./tree-habits";

/** Seeded models per habit; a tree takes one by its id. */
export const NEAR_VARIANTS = 2;
/** Triangles of one near tree, trunk, branches and leaves together. */
export const NEAR_TRIANGLES = 3900;
const BOLE_SIDES = 8;
const BOLE_RINGS = 3;
/** Typical crown height over crown spread per habit: cards are squashed by it in y so the instance scale leaves them square. */
const ASPECT: Partial<Record<TreeHabit, number>> = { conifer: 2.3, columnar: 3.4, pyramidal: 1.7, oval: 1.3 };

const EXCURRENT: ReadonlySet<TreeHabit> = new Set(["conifer", "columnar", "pyramidal"]);
const CARD: Record<TreeHabit, number> = {
  round: 0.1,
  oval: 0.1,
  vase: 0.1,
  columnar: 0.08,
  pyramidal: 0.09,
  weeping: 0.09,
  spreading: 0.11,
  conifer: 0.085,
  multi_stem: 0.1,
  ornamental: 0.1,
};

/** Where the bole ends, as a share of the crown height above the crown base: the skeleton's fork (a leader's bole runs up past the lowest foliage). */
export function boleShare(habit: TreeHabit): number {
  return EXCURRENT.has(habit) ? 0.14 : habit === "multi_stem" ? 0.05 : 0.1;
}
/** The skeleton trunk's radius per metre of crown spread, so the bole can end at the same width. */
export const SKELETON_TRUNK = 0.011;

/** The trunk up to the first fork: radius 1 at the base to 0.55 at the top, height 1. Scaled per tree. */
export function boleGeometry(): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(0.55, 1, 1, BOLE_SIDES, BOLE_RINGS, true).translate(0, 0.5, 0);
}

class Soup {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  /** A three-sided tapered tube from a to b. */
  tube(a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number) {
    const d = b.clone().sub(a).normalize();
    const ref = Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const p1 = new THREE.Vector3().crossVectors(d, ref).normalize();
    const p2 = new THREE.Vector3().crossVectors(d, p1);
    const ring = (k: number) =>
      p1
        .clone()
        .multiplyScalar(Math.cos(k * ((2 * Math.PI) / 3)))
        .addScaledVector(p2, Math.sin(k * ((2 * Math.PI) / 3)));
    for (let k = 0; k < 3; k++) {
      const n0 = ring(k);
      const n1 = ring(k + 1);
      const a0 = a.clone().addScaledVector(n0, r0);
      const a1 = a.clone().addScaledVector(n1, r0);
      const b0 = b.clone().addScaledVector(n0, r1);
      const b1 = b.clone().addScaledVector(n1, r1);
      for (const [v, n] of [
        [a0, n0],
        [a1, n1],
        [b0, n0],
        [a1, n1],
        [b1, n1],
        [b0, n0],
      ] as const) {
        this.pos.push(v.x, v.y, v.z);
        this.nor.push(n.x, n.y, n.z);
      }
    }
  }
  geometry(withUv = false): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    if (withUv) g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    return g;
  }
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** The forking skeleton: a leader with whorls for conifer-like habits, a short trunk with limbs for the rest. */
function skeleton(habit: TreeHabit, rand: () => number): Soup {
  const s = new Soup();
  if (EXCURRENT.has(habit)) {
    const droop = habit === "conifer" ? 0.07 : 0.03;
    const top = 0.88;
    // The leader starts a little inside the bole's top and is as wide, so no step shows below the foliage.
    const from = boleShare(habit) - 0.02;
    const at = (i: number) => from + ((top - from) * i) / 3;
    for (let i = 0; i < 3; i++)
      s.tube(
        V(0, at(i), 0),
        V(0, at(i + 1), 0),
        SKELETON_TRUNK * 1.2 * (1 - i * 0.15),
        SKELETON_TRUNK * 1.2 * (1 - (i + 1) * 0.15),
      );
    const whorls = 9;
    for (let w = 0; w < whorls; w++) {
      const y = 0.14 + (w / whorls) * 0.7;
      const turn = rand() * Math.PI;
      for (let k = 0; k < 4; k++) {
        const a = turn + (k / 4) * Math.PI * 2 + rand() * 0.4;
        const r = radiusAt(habit, y) * 0.6;
        const tipY = Math.max(0.1, y - droop);
        const mid = V(Math.cos(a) * r * 0.5, y + 0.01, Math.sin(a) * r * 0.5);
        s.tube(V(0, y, 0), mid, 0.007, 0.005);
        s.tube(mid, V(Math.cos(a) * r, tipY, Math.sin(a) * r), 0.005, 0.0025);
      }
    }
    return s;
  }
  const stems = habit === "multi_stem" ? 5 : 4;
  // The bole already runs up to the fork, centred, so the skeleton starts there.
  const fork = V(0, boleShare(habit), 0);
  for (let k = 0; k < stems; k++) {
    const a = (k / stems) * Math.PI * 2 + rand() * 0.6;
    const tipY = 0.6 + rand() * 0.3;
    const rt = radiusAt(habit, tipY) * (habit === "vase" ? 0.8 : 0.6);
    const tip = V(Math.cos(a) * rt, tipY, Math.sin(a) * rt);
    const mid = fork
      .clone()
      .lerp(tip, 0.5)
      .add(V((rand() - 0.5) * 0.05, 0.03, (rand() - 0.5) * 0.05));
    s.tube(fork, mid, SKELETON_TRUNK * 0.9, 0.007);
    s.tube(mid, tip, 0.007, 0.0035);
    for (let t = 0; t < 4; t++) {
      const from = mid.clone().lerp(tip, 0.2 + rand() * 0.7);
      const a2 = a + (rand() - 0.5) * 1.6;
      const y2 = Math.min(0.88, from.y + rand() * 0.12);
      const r2 = radiusAt(habit, y2) * (0.5 + rand() * 0.2);
      s.tube(from, V(Math.cos(a2) * r2, y2, Math.sin(a2) * r2), 0.004, 0.002);
    }
  }
  return s;
}

/** Leaf cards scattered through the habit's outline, their faces turned mostly outward. */
function leafCards(habit: TreeHabit, rand: () => number, count: number): Soup {
  const s = new Soup();
  const size = CARD[habit];
  const centre = V(0, 0.5, 0);
  // Leaves start above the fork so the branching shows beneath the crown.
  // A weeping skirt reaches nearly to the crown base; the others start just above the fork.
  const low = EXCURRENT.has(habit) ? 0.03 : habit === "weeping" ? 0.04 : boleShare(habit) + 0.04;
  const u = new THREE.Vector3();
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    let y = low + rand() * (0.92 - low);
    let r = radiusAt(habit, y);
    for (let tries = 0; r < 0.04 && tries < 8; tries++) {
      y = low + rand() * (0.92 - low);
      r = radiusAt(habit, y);
    }
    const a = rand() * Math.PI * 2;
    const rad = r * (0.45 + 0.45 * rand());
    const p = V(Math.cos(a) * rad, y, Math.sin(a) * rad);
    const out = p
      .clone()
      .sub(centre)
      .multiply(V(1, 0.5, 1))
      .normalize();
    const n0 = out
      .clone()
      .add(V(rand() - 0.5, rand() - 0.5, rand() - 0.5).multiplyScalar(1.1))
      .normalize();
    u.crossVectors(n0, V(0, 1, 0));
    if (u.lengthSq() < 1e-4) u.set(1, 0, 0);
    u.normalize();
    v.crossVectors(n0, u);
    const t = rand() * Math.PI * 2;
    const c = Math.cos(t);
    const sn = Math.sin(t);
    const uu = u
      .clone()
      .multiplyScalar(c)
      .addScaledVector(v, sn)
      .multiplyScalar(size / 2);
    const vv = v
      .clone()
      .multiplyScalar(c)
      .addScaledVector(u, -sn)
      .multiplyScalar(size / 2);
    const squash = 1 / (ASPECT[habit] ?? 1);
    const corner = (su: number, sv: number) => {
      const d = uu.clone().multiplyScalar(su).addScaledVector(vv, sv);
      d.y *= squash;
      return p.clone().add(d);
    };
    const nrm = out.clone().multiplyScalar(0.7).addScaledVector(n0, 0.3).normalize();
    const cs: [THREE.Vector3, number, number][] = [
      [corner(-1, -1), 0, 0],
      [corner(1, -1), 1, 0],
      [corner(1, 1), 1, 1],
      [corner(-1, 1), 0, 1],
    ];
    for (const k of [0, 1, 2, 0, 2, 3]) {
      const [q, tu, tv] = cs[k]!;
      s.pos.push(q.x, q.y, q.z);
      s.nor.push(nrm.x, nrm.y, nrm.z);
      s.uv.push(tu, tv);
    }
  }
  return s;
}

export interface NearModel {
  branches: THREE.BufferGeometry;
  leaves: THREE.BufferGeometry;
}

const made = new Map<string, NearModel>();

/** The seeded near model of a habit and variant, built once. */
export function nearModel(habit: TreeHabit, variant: number): NearModel {
  const key = `${habit}:${variant}`;
  const hit = made.get(key);
  if (hit) return hit;
  const rand = rng(TREE_HABITS.indexOf(habit) * 131 + variant * 17 + 3);
  const bones = skeleton(habit, rand);
  const boleTris = BOLE_SIDES * BOLE_RINGS * 2;
  const cards = Math.floor((NEAR_TRIANGLES - boleTris - bones.pos.length / 9) / 2);
  const model = { branches: bones.geometry(), leaves: leafCards(habit, rand, cards).geometry(true) };
  // Every street draws the same two shapes, so none frees them when it leaves.
  model.branches.userData.shared = true;
  model.leaves.userData.shared = true;
  made.set(key, model);
  return model;
}

/** Triangles of one near tree: bole, branches and leaf cards. */
export function nearTriangles(habit: TreeHabit, variant: number): number {
  const m = nearModel(habit, variant);
  return (
    BOLE_SIDES * BOLE_RINGS * 2 +
    (m.branches.getAttribute("position").count + m.leaves.getAttribute("position").count) / 3
  );
}

let leafTexture: THREE.DataTexture | null = null;

/** A small cluster of leaves as an alpha mask, made in code so nothing is downloaded. */
export function leafMask(): THREE.DataTexture {
  if (leafTexture) return leafTexture;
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
      let inside = false;
      for (const l of leaflets) {
        const dx = px - l.cx;
        const dy = py - l.cy;
        const along = dx * Math.sin(l.a) + dy * Math.cos(l.a);
        const across = dx * Math.cos(l.a) - dy * Math.sin(l.a);
        if ((along / 0.2) ** 2 + (across / 0.075) ** 2 <= 1) inside = true;
      }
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
  leafTexture = t;
  return t;
}
