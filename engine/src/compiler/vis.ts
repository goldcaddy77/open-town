// What a walker can see. Each triangle is drawn into a small depth buffer from standing spots round the
// house (eye height, looking at it from several distances and sides); a triangle that wins no pixel from any
// spot is hidden. Only front faces count, as in the renderer, so a wall facing into a neighbouring block, or a
// roof edge buried inside it, drops out. It needs no knowledge of the plan, only the triangles.
import { type Mesh, triangles } from "./mesh";

const SIZE = 192;
const EYE = 1.6;
const RADII = [1.5, 3.5, 7, 13, 24, 45];
const AROUND = 16;
const RAISED = [7, 24];
const RAISE_M = 6;
/** Yaw offsets, in radians, so a spot also looks a little to each side of the house centre. */
const TURNS = [0, -0.6, 0.6];
const FOV = (100 * Math.PI) / 180;
const NEAR_PLANE = 0.05;
const SMALL_M2 = 0.1;

function worldArea(m: Mesh, t: number): number {
  const o = t * 9;
  const p = m.pos;
  const ux = p[o + 3]! - p[o]!;
  const uy = p[o + 4]! - p[o + 1]!;
  const uz = p[o + 5]! - p[o + 2]!;
  const vx = p[o + 6]! - p[o]!;
  const vy = p[o + 7]! - p[o + 1]!;
  const vz = p[o + 8]! - p[o + 2]!;
  return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
}

type P = [number, number, number];

/** Clip a camera-space polygon to z <= -NEAR_PLANE (the camera looks down -z). */
function clipNear(poly: P[]): P[] {
  const out: P[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const ain = a[2] <= -NEAR_PLANE;
    const bin = b[2] <= -NEAR_PLANE;
    if (ain) out.push(a);
    if (ain !== bin) {
      const t = (-NEAR_PLANE - a[2]) / (b[2] - a[2]);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, -NEAR_PLANE]);
    }
  }
  return out;
}

/** The spots to look from: a fixed set of rings, so the answer is the same every time. */
function spots(m: Mesh): { eye: P; target: P; yaw: number }[] {
  const n = triangles(m);
  const lo: P = [Infinity, Infinity, Infinity];
  const hi: P = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n * 9; i += 3)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k]!, m.pos[i + k]!);
      hi[k] = Math.max(hi[k]!, m.pos[i + k]!);
    }
  const cx = (lo[0] + hi[0]) / 2;
  const cz = (lo[2] + hi[2]) / 2;
  // Circumscribed radius, so every ring stays outside the mesh's horizontal bounding box.
  const half = Math.hypot(hi[0] - lo[0], hi[2] - lo[2]) / 2;
  const out: { eye: P; target: P; yaw: number }[] = [];
  // Standing spots, then a few raised ones (a walker on a rise, a window above) so flat roofs and other
  // up-facing tops above eye height are seen from above and are not taken for hidden.
  const rings: [number, number, number][] = [
    ...RADII.map((r): [number, number, number] => [r, EYE, AROUND]),
    ...RAISED.map((r): [number, number, number] => [r, hi[1] + RAISE_M, AROUND / 2]),
  ];
  for (const [r, height, around] of rings)
    for (let i = 0; i < around; i++) {
      const a = (2 * Math.PI * i) / around;
      const eye: P = [cx + Math.sin(a) * (half + r), height, cz + Math.cos(a) * (half + r)];
      for (const turn of TURNS) {
        const yaw = Math.atan2(cx - eye[0], cz - eye[2]) + turn;
        out.push({ eye, target: [cx, (lo[1] + hi[1]) / 2, cz], yaw });
      }
    }
  return out;
}

/** One flag a triangle: true when some standing spot sees it. */
export function seen(m: Mesh): Uint8Array {
  const n = triangles(m);
  const flags = new Uint8Array(n);
  const depth = new Float64Array(SIZE * SIZE);
  const ids = new Int32Array(SIZE * SIZE);
  // Triangles too small to cover a pixel centre: kept when the nearest pixel shows nothing nearer.
  const tiny: { t: number; pix: number; z: number }[] = [];
  const smallTri = new Uint8Array(n);
  for (let t = 0; t < n; t++) smallTri[t] = worldArea(m, t) < SMALL_M2 ? 1 : 0;
  const f = 1 / Math.tan(FOV / 2);
  for (const { eye, target, yaw } of spots(m)) {
    depth.fill(Infinity);
    ids.fill(-1);
    // Look along (sin yaw, pitch, cos yaw) towards the middle of the house.
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const dist = Math.hypot(target[0] - eye[0], target[2] - eye[2]) || 1;
    const pitch = Math.atan2(target[1] - eye[1], dist);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    // Camera axes: forward, right, up.
    const fwd: P = [fx * cp, sp, fz * cp];
    const right: P = [-fz, 0, fx];
    const up: P = [-fx * sp, cp, -fz * sp];
    const cam = (x: number, y: number, z: number): P => {
      const dx = x - eye[0];
      const dy = y - eye[1];
      const dz = z - eye[2];
      return [
        dx * right[0] + dy * right[1] + dz * right[2],
        dx * up[0] + dy * up[1] + dz * up[2],
        -(dx * fwd[0] + dy * fwd[1] + dz * fwd[2]),
      ];
    };
    for (let t = 0; t < n; t++) {
      const o = t * 9;
      const poly = clipNear([
        cam(m.pos[o]!, m.pos[o + 1]!, m.pos[o + 2]!),
        cam(m.pos[o + 3]!, m.pos[o + 4]!, m.pos[o + 5]!),
        cam(m.pos[o + 6]!, m.pos[o + 7]!, m.pos[o + 8]!),
      ]);
      if (poly.length < 3) continue;
      const s = poly.map(
        (p): P => [((p[0] * f) / -p[2] + 1) * 0.5 * SIZE, (1 - (p[1] * f) / -p[2]) * 0.5 * SIZE, -p[2]],
      );
      // Only a small part (a mullion, a handle, a baluster) is worth keeping on a guess; a big triangle
      // that hits no pixel centre is an edge-on sliver.
      const small = smallTri[t] === 1;
      for (let k = 1; k + 1 < s.length; k++)
        raster(s[0]!, s[k]!, s[k + 1]!, t, depth, ids, small ? tiny : null);
    }
    for (let i = 0; i < ids.length; i++) if (ids[i]! >= 0) flags[ids[i]!] = 1;
    for (const q of tiny) if (depth[q.pix]! - q.z > 0.005) flags[q.t] = 1;
    tiny.length = 0;
  }
  return flags;
}

/** Draw one screen triangle (x, y in pixels, z the camera distance), front faces only: counter-clockwise on screen. */
function raster(
  a: P,
  b: P,
  c: P,
  id: number,
  depth: Float64Array,
  ids: Int32Array,
  tiny: { t: number; pix: number; z: number }[] | null,
): void {
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  // Screen y points down, so a front face (counter-clockwise from the front) has a negative area here.
  if (area >= 0) return;
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
  const x1 = Math.min(SIZE - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
  const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
  const y1 = Math.min(SIZE - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
  const inv = 1 / area;
  let hit = false;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) * inv;
      const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) * inv;
      const w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      // Depth is linear in 1/z on screen.
      const z = 1 / (w0 / a[2] + w1 / b[2] + w2 / c[2]);
      const i = y * SIZE + x;
      hit = true;
      if (z < depth[i]!) {
        depth[i] = z;
        ids[i] = id;
      }
    }
  if (!hit && tiny) {
    const cx = Math.floor((a[0] + b[0] + c[0]) / 3);
    const cy = Math.floor((a[1] + b[1] + c[1]) / 3);
    if (cx >= 0 && cy >= 0 && cx < SIZE && cy < SIZE)
      tiny.push({ t: id, pix: cy * SIZE + cx, z: Math.min(a[2], b[2], c[2]) });
  }
}

/** The mesh with every triangle no standing spot sees taken out. Order and parts are kept. */
export function cullHidden(m: Mesh): Mesh {
  const flags = seen(m);
  const keep: number[] = [];
  for (let t = 0; t < flags.length; t++) if (flags[t]) keep.push(t);
  return take(m, keep);
}

/** The triangles `keep` lists, in that order. */
export function take(m: Mesh, keep: number[]): Mesh {
  const pos = new Float32Array(keep.length * 9);
  const shade = new Uint8Array(keep.length * 3);
  const finish = new Uint8Array(keep.length);
  const part = new Uint16Array(keep.length);
  keep.forEach((t, i) => {
    pos.set(m.pos.subarray(t * 9, t * 9 + 9), i * 9);
    shade.set(m.shade.subarray(t * 3, t * 3 + 3), i * 3);
    finish[i] = m.finish[t]!;
    part[i] = m.part[t]!;
  });
  return { pos, shade, finish, part, parts: m.parts };
}
