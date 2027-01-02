// Front doors, their steps and the walks to the sidewalk, drawn from a building's `door.positions`,
// `door.style` and `front_walk.paths` values. Whether those are estimates or measured makes no
// difference here: the recipe draws whatever the fields hold. Everything is in metres, y up,
// z south, like the ribbon recipe. All the buildings of a layer batch into two meshes (the flat
// walks, and the doors with their steps), each triangle answering to the feature that owns it.
import type { ChunkFeature, Projector } from "@opentown/contracts";
import * as THREE from "three";
import { describesEntry, isDescribed } from "../house/described";
import { withSeqFilter } from "../render/shared";
import { geometrySteps, TRIANGLE_SLICE } from "./slices";
import type { RecipeStep } from "./types";

const RAD = Math.PI / 180;
const TREAD_M = 0.28;
const WALK_Y = 0.04;
/** Longest stretch of a walk drawn flat, metres. */
const WALK_STEP_M = 2.5;

interface DoorValue {
  position: [number, number];
  bearing_deg: number;
  steps?: number;
  rise_m?: number;
}
interface WalkValue {
  path: [number, number][];
  width_m?: number;
  color?: string;
}
interface StyleValue {
  color?: string;
  width_m?: number;
  height_m?: number;
}

type Pt = [number, number];
type V3 = [number, number, number];

const isPoint = (p: unknown): p is Pt =>
  Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
const colour = (c: unknown, fallback: string) =>
  new THREE.Color(typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c : fallback);

/** Triangles with a colour each vertex and an owner each triangle. */
class Batch {
  pos: number[] = [];
  col: number[] = [];
  owners: number[] = [];
  /** A quad whose front faces the way `out` points, whatever order its corners come in. */
  quad(a: V3, b: V3, c: V3, d: V3, out: V3, color: THREE.Color, owner: number) {
    const ab: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ac: V3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: V3 = [
      ab[1] * ac[2] - ab[2] * ac[1],
      ab[2] * ac[0] - ab[0] * ac[2],
      ab[0] * ac[1] - ab[1] * ac[0],
    ];
    const flip = n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0;
    const tris = flip ? [a, c, b, a, d, c] : [a, b, c, a, c, d];
    for (const v of tris) {
      this.pos.push(v[0], v[1], v[2]);
      this.col.push(color.r, color.g, color.b);
    }
    this.owners.push(owner, owner);
  }
  /** A box standing on the ground at (e, n), `d` deep along the facing `b` and `w` wide across it. */
  box(
    e: number,
    n: number,
    y0: number,
    y1: number,
    w: number,
    d: number,
    b: number,
    color: THREE.Color,
    owner: number,
  ) {
    const f: Pt = [Math.sin(b), Math.cos(b)];
    const s: Pt = [Math.cos(b), -Math.sin(b)];
    const at = (sw: number, fd: number, y: number): V3 => [
      e + s[0] * sw * (w / 2) + f[0] * fd * (d / 2),
      y,
      -(n + s[1] * sw * (w / 2) + f[1] * fd * (d / 2)),
    ];
    type Corner = [number, number, number];
    const face = (a: Corner, bb: Corner, c: Corner, dd: Corner, out: V3) =>
      this.quad(at(...a), at(...bb), at(...c), at(...dd), out, color, owner);
    const ws: V3 = [s[0], 0, -s[1]];
    const wf: V3 = [f[0], 0, -f[1]];
    face([-1, -1, y1], [1, -1, y1], [1, 1, y1], [-1, 1, y1], [0, 1, 0]);
    face([-1, 1, y0], [1, 1, y0], [1, 1, y1], [-1, 1, y1], wf);
    face([-1, -1, y0], [1, -1, y0], [1, -1, y1], [-1, -1, y1], [-wf[0], 0, -wf[2]]);
    face([1, -1, y0], [1, 1, y0], [1, 1, y1], [1, -1, y1], ws);
    face([-1, -1, y0], [-1, 1, y0], [-1, 1, y1], [-1, -1, y1], [-ws[0], 0, -ws[2]]);
  }
  *mesh(
    material: THREE.Material,
    shadow: boolean,
  ): Generator<RecipeStep, { mesh: THREE.Mesh; owners: number[] } | null> {
    if (!this.pos.length) return null;
    const g = yield* geometrySteps(
      { position: { values: this.pos, size: 3 }, color: { values: this.col, size: 3 } },
      this.pos.length / 9,
    );
    const mesh = new THREE.Mesh(g, material);
    mesh.receiveShadow = true;
    mesh.castShadow = shadow;
    return { mesh, owners: this.owners };
  }
}

/** Left and right edges of a strip along a path, joined at the corners so bends leave no gap. */
function edges(path: Pt[], half: number): { l: Pt; r: Pt }[] {
  const normals: Pt[] = [];
  for (let i = 0; i + 1 < path.length; i++) {
    const dx = path[i + 1]![0] - path[i]![0];
    const dy = path[i + 1]![1] - path[i]![1];
    const len = Math.hypot(dx, dy);
    normals.push(len < 0.01 ? [0, 0] : [-dy / len, dx / len]);
  }
  return path.map((p, i) => {
    const a = normals[i - 1];
    const b = normals[i];
    const ns = [a, b].filter((q): q is Pt => !!q && (q[0] !== 0 || q[1] !== 0));
    if (!ns.length) return { l: p, r: p };
    const sum: Pt = [ns.reduce((t, q) => t + q[0], 0), ns.reduce((t, q) => t + q[1], 0)];
    const len = Math.hypot(sum[0], sum[1]) || 1;
    const m: Pt = [sum[0] / len, sum[1] / len];
    // The miter's length, held in check on sharp turns.
    const k = half / Math.max(0.5, m[0] * ns[0]![0] + m[1] * ns[0]![1]);
    return { l: [p[0] + m[0] * k, p[1] + m[1] * k], r: [p[0] - m[0] * k, p[1] - m[1] * k] };
  });
}

/**
 * Meshes for the doors, steps and walks of a layer's buildings, with the owner (feature index) each
 * triangle answers to. `lowPower` drops the steps' shadows.
 */
export function entranceMeshes(
  features: { f: ChunkFeature; owner: number }[],
  frame: Projector,
  lowPower: boolean,
  groundHeight: (e: number, n: number) => number = () => 0,
  /** The floor height of a feature's building, where its doors and steps are set; the ground at each door with none. */
  floorOf: (owner: number) => number | undefined = () => undefined,
): { mesh: THREE.Mesh; owners: number[] }[] {
  for (const it = entranceMeshSteps(features, frame, lowPower, groundHeight, floorOf); ; ) {
    const r = it.next();
    if (r.done) return r.value;
  }
}

/**
 * `entranceMeshes` as a generator: it yields the triangles it has made after about `TRIANGLE_SLICE` of them (and after
 * each mesh it makes), so the page may take a turn between; run to its end it gives what `entranceMeshes` gives.
 */
export function* entranceMeshSteps(
  features: { f: ChunkFeature; owner: number }[],
  frame: Projector,
  lowPower: boolean,
  groundHeight: (e: number, n: number) => number = () => 0,
  floorOf: (owner: number) => number | undefined = () => undefined,
): Generator<RecipeStep, { mesh: THREE.Mesh; owners: number[] }[]> {
  const local = (g: Pt): Pt => {
    const l = frame.toLocal(g[0], g[1], 0);
    return [l[0]!, l[1]!];
  };
  const walks = new Batch();
  const solids = new Batch();
  let told = 0;
  const made = () => walks.owners.length + solids.owners.length;
  for (const { f, owner } of features) {
    const pending = made() - told;
    if (pending >= TRIANGLE_SLICE) {
      told += pending;
      yield { name: "layer triangles", units: pending };
    }
    const p = f.properties;
    const doors = Array.isArray(p["door.positions"]) ? (p["door.positions"] as DoorValue[]) : [];
    const paths = Array.isArray(p["front_walk.paths"]) ? (p["front_walk.paths"] as WalkValue[]) : [];
    const style = (p["door.style"] ?? {}) as StyleValue;
    let stepColor = colour(undefined, "#c9c9c4");
    for (const w of paths) {
      if (!w || !Array.isArray(w.path)) continue;
      const color = colour(w.color, "#c9c9c4");
      stepColor = color;
      const half = (Number.isFinite(w.width_m) ? w.width_m! : 1) / 2;
      const pts = w.path.filter(isPoint).map(local);
      const e = edges(pts, half);
      for (let i = 0; i + 1 < pts.length; i++) {
        if (Math.hypot(pts[i + 1]![0] - pts[i]![0], pts[i + 1]![1] - pts[i]![1]) < 0.01) continue;
        const v = (q: Pt): V3 => [q[0], groundHeight(q[0], q[1]) + WALK_Y, -q[1]];
        // The paving follows the ground in steps of a few metres, like a road.
        const len = Math.hypot(pts[i + 1]![0] - pts[i]![0], pts[i + 1]![1] - pts[i]![1]);
        const parts = Math.max(1, Math.ceil(len / WALK_STEP_M));
        const lerp = (a: Pt, b: Pt, t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        for (let k = 0; k < parts; k++) {
          const [t0, t1] = [k / parts, (k + 1) / parts];
          walks.quad(
            v(lerp(e[i]!.l, e[i + 1]!.l, t0)),
            v(lerp(e[i]!.l, e[i + 1]!.l, t1)),
            v(lerp(e[i]!.r, e[i + 1]!.r, t1)),
            v(lerp(e[i]!.r, e[i + 1]!.r, t0)),
            [0, 1, 0],
            color,
            owner,
          );
        }
      }
    }
    // A described house draws its own doors; the walk and steps below still start at its door positions.
    const described = isDescribed(p);
    const ownSteps = described && describesEntry(p.house);
    const doorColor = colour(style.color, "#7a5a3c");
    const width = style.width_m ?? 1;
    const height = style.height_m ?? 2.1;
    for (const d of doors) {
      if (!d || !isPoint(d.position) || !Number.isFinite(d.bearing_deg)) continue;
      const [e, n] = local(d.position);
      const b = d.bearing_deg * RAD;
      const steps = Math.max(0, Math.floor(d.steps ?? 0));
      const rise = d.rise_m ?? 0;
      const out = (m: number): Pt => [e + Math.sin(b) * m, n + Math.cos(b) * m];
      const door = out(0.04);
      // The door and its steps stand on the ground at the door: the stair reaches down to the ground at each tread.
      const g = floorOf(owner) ?? groundHeight(e, n);
      if (!described)
        solids.box(door[0], door[1], g + rise, g + rise + height, width, 0.08, b, doorColor, owner);
      // Each step is its own slice of the stair, so no two share a face. A house that describes its own
      // steps, porch or deck draws them itself, so the guessed ones are not drawn over them.
      if (ownSteps) continue;
      for (let j = 1; j <= steps; j++) {
        const top = g + (rise * (steps - j + 1)) / steps;
        const c = out(TREAD_M * (j - 0.5));
        // The tread is wide: it stands on the lowest ground under any of its four corners.
        const hw = (width + 0.6) / 2;
        const hd = TREAD_M / 2;
        let gc = Infinity;
        for (const sa of [-1, 1])
          for (const sb of [-1, 1]) {
            const along = sa * hd;
            const across = sb * hw;
            gc = Math.min(
              gc,
              groundHeight(
                c[0] + Math.sin(b) * along + Math.cos(b) * across,
                c[1] + Math.cos(b) * along - Math.sin(b) * across,
              ),
            );
          }
        // Where the ground is already as high as the tread, there is no step to draw.
        if (gc >= top) continue;
        solids.box(c[0], c[1], gc, top, width + 0.6, TREAD_M, b, stepColor, owner);
      }
    }
  }
  if (made() > told) yield { name: "layer triangles", units: made() - told };
  const out: { mesh: THREE.Mesh; owners: number[] }[] = [];
  const flat = yield* walks.mesh(
    withSeqFilter(
      new THREE.MeshLambertMaterial({
        vertexColors: true,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    ),
    false,
  );
  if (flat) out.push(flat);
  const stood = yield* solids.mesh(
    withSeqFilter(new THREE.MeshLambertMaterial({ vertexColors: true })),
    !lowPower,
  );
  if (stood) out.push(stood);
  return out;
}
