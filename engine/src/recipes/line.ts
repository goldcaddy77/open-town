// The `line` recipe: paint. Each line feature is drawn as a thin flat strip on the road (lane lines, bike lane edges,
// bus lane lines), in a color and width the feature or the layer gives. The strip follows the ground, or the road's own
// surface (its crown and slope, see `Way.faceAt`), and lies 3 cm above it. Lines of one color in one chunk are one mesh,
// so one draw call; a straight line on flat ground is two triangles. Paint is not picked, not walked around, and
// not drawn from beyond the distance where it is thinner than half a pixel on a phone.
import { type ChunkFeature, PAINT_COLORS, type PaintColor, type RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { MIN_SEGMENT_M } from "../driveway";
import { Buckets } from "../spatial";
import type { Way } from "../way";
import { geometrySteps } from "./slices";
import { type Built, defineSteppedRecipe, linesOf, type RecipeContext, type RecipeStep } from "./types";

type P = readonly [number, number];

/** The color of each paint, as drawn. White is a worn off-white. */
export const PAINT_HEX: Readonly<Record<PaintColor, string>> = {
  white: "#e6e3da",
  yellow: "#dcb423",
  red: "#a8372c",
  green: "#3b7a4b",
};
/** A line's width when neither the feature nor the layer gives one, metres. */
export const PAINT_WIDTH_M = 0.1;
/** The widest paint a line takes, metres: a larger width in data is a mistake, not a lane. */
export const PAINT_MAX_WIDTH_M = 1;
/** Paint lies this far above the road or ground, metres: clear of the road's own strips (up to 2 cm), under 4 cm. */
export const PAINT_LIFT_M = 0.03;
/** The paint's height is followed to within this of the road, metres. */
export const PAINT_FIT_M = 0.006;
/** A piece of line is cut no shorter than this to follow a bend in the height, metres. */
const MIN_PIECE_M = 0.5;
/** A bend in a line widens its strip by at most this factor, so a sharp turn does not spike. */
const MAX_MITER = 3;
/** What a phone screen is, for how far a line is worth drawing: its height in pixels, and the view angle when the camera has none. */
const PHONE_PX = 800;
const DEFAULT_FOV_DEG = 60;

/** The paint named by a value, or an error that lists the paints there are. */
export function paintName(value: unknown, where: string): PaintColor {
  const name = typeof value === "string" ? value.trim().toLowerCase() : value;
  if ((PAINT_COLORS as readonly unknown[]).includes(name)) return name as PaintColor;
  throw new Error(
    `unknown paint color ${JSON.stringify(value)} (${where}); allowed: ${PAINT_COLORS.join(", ")}`,
  );
}

/**
 * The paint a feature takes: the attribute the layer names in `color_from` when the feature has a value there,
 * or null when the layer names none or the feature has no value there (the layer's own color then applies).
 */
export function featurePaint(f: ChunkFeature, spec: RenderSpec): PaintColor | null {
  if (typeof spec.color_from === "string") {
    const v = f.properties[spec.color_from];
    if (v !== undefined && v !== null && v !== "")
      return paintName(v, `${f.properties._id ?? "feature"}.${spec.color_from}`);
  }
  return null;
}

/** A line's width: the attribute the layer names in `width`, else the layer's `default_width_m`, else 0.10 m. */
export function paintWidth(f: ChunkFeature, spec: RenderSpec): number {
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
  const own = typeof spec.width === "string" ? f.properties[spec.width] : undefined;
  const w = ok(own) ? own : ok(spec.default_width_m) ? spec.default_width_m : PAINT_WIDTH_M;
  return Math.min(w, PAINT_MAX_WIDTH_M);
}

/**
 * The height of the road's top at a point, metres, for paint that lies on it: the highest strip there, a road over
 * another only where no other lies, else the ground. Only the ways near `points` are asked.
 */
export function roadHeight(ctx: RecipeContext, points: readonly P[]): (e: number, n: number) => number {
  // Index the roads near the paint once, so a point asks only the roads in its own cell.
  let index: Buckets<Way> | null = null;
  if (ctx.ways && points.length) {
    const lo: [number, number] = [Infinity, Infinity];
    const hi: [number, number] = [-Infinity, -Infinity];
    for (const p of points) {
      lo[0] = Math.min(lo[0], p[0]);
      lo[1] = Math.min(lo[1], p[1]);
      hi[0] = Math.max(hi[0], p[0]);
      hi[1] = Math.max(hi[1], p[1]);
    }
    index = new Buckets<Way>();
    for (const w of ctx.ways.values())
      if (!(hi[0] < w.lo[0] || lo[0] > w.hi[0] || hi[1] < w.lo[1] || lo[1] > w.hi[1]))
        index.add(w, w.lo, w.hi);
  }
  return (e, n) => {
    let over: number | null = null;
    let top: number | null = null;
    for (const w of index?.at(e, n) ?? []) {
      const h = w.faceAt(e, n);
      if (h === null) continue;
      if (w.straight) over = over === null ? h : Math.max(over, h);
      else top = top === null ? h : Math.max(top, h);
    }
    return top ?? over ?? ctx.groundHeight(e, n);
  };
}

/** Whether a layer's paint lies on the road: lines do unless the layer says `on_road: false`; shapes only when it says `on_road: true`. */
export const lieOnRoad = (spec: RenderSpec): boolean =>
  spec.on_road === true || (spec.recipe === "line" && spec.on_road !== false);

/**
 * Triangles [e, h, -n] of a flat strip `width` wide along a polyline, `height` high at each point of its edges.
 * Corners are mitered, so two segments share the edge points at their bend and leave no gap. A piece is cut in two
 * where the height under it bends by more than `PAINT_FIT_M`, so on flat ground a segment is two triangles.
 */
export function lineTriangles(
  line: readonly P[],
  width: number,
  height: (e: number, n: number) => number,
  lift = PAINT_LIFT_M,
): number[] {
  const pts: P[] = [];
  for (const p of line) {
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= MIN_SEGMENT_M) pts.push(p);
  }
  if (pts.length < 2) return [];
  const dirs = pts.slice(1).map((q, i) => {
    const [p0, d] = [pts[i]!, Math.hypot(q[0] - pts[i]![0], q[1] - pts[i]![1])];
    return [(q[0] - p0[0]) / d, (q[1] - p0[1]) / d] as P;
  });
  // The offset at each vertex: along the mean of its two left normals, long enough to keep the strip's width.
  const half = width / 2;
  const offs = pts.map((_, i): P => {
    const a = dirs[Math.max(0, i - 1)]!;
    const b = dirs[Math.min(dirs.length - 1, i)]!;
    const [nx, ny] = [-(a[1] + b[1]), a[0] + b[0]];
    const len = Math.hypot(nx, ny);
    if (len < 1e-9) return [-a[1] * half, a[0] * half];
    const [ux, uy] = [nx / len, ny / len];
    const scale = Math.min(MAX_MITER, 1 / Math.max(1e-6, ux * -a[1] + uy * a[0]));
    return [ux * half * scale, uy * half * scale];
  });
  const row = (c: P, o: P): [number, number, number, number, number, number] => {
    const [l, r] = [[c[0] + o[0], c[1] + o[1]] as P, [c[0] - o[0], c[1] - o[1]] as P];
    return [l[0], height(l[0], l[1]) + lift, -l[1], r[0], height(r[0], r[1]) + lift, -r[1]];
  };
  const at = (i: number, t: number): { c: P; o: P } => {
    const [p, q, op, oq] = [pts[i]!, pts[i + 1]!, offs[i]!, offs[i + 1]!];
    return {
      c: [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t],
      o: [op[0] + (oq[0] - op[0]) * t, op[1] + (oq[1] - op[1]) * t],
    };
  };
  const pos: number[] = [];
  const quad = (a: number[], b: number[]) => {
    // a, b: rows [lx, ly, lz, rx, ry, rz]; wound to face up.
    const [aL, aR, bL, bR] = [a.slice(0, 3), a.slice(3), b.slice(0, 3), b.slice(3)];
    pos.push(...aR, ...bR, ...bL, ...aR, ...bL, ...aL);
  };
  const centreH = (c: P) => height(c[0], c[1]);
  const emit = (i: number, t0: number, t1: number, r0: number[], r1: number[], depth: number) => {
    const [p0, p1] = [at(i, t0), at(i, t1)];
    const len = Math.hypot(p1.c[0] - p0.c[0], p1.c[1] - p0.c[1]);
    let bent = false;
    if (depth < 6 && len > MIN_PIECE_M) {
      const [h0, h1] = [centreH(p0.c), centreH(p1.c)];
      // Three inner checks on a short piece; one every 4 m or so on a long one, so a narrow crowned crossing is not stepped over.
      const steps = Math.max(4, Math.min(64, Math.ceil(len / 4)));
      for (let k = 1; k < steps; k++) {
        const u = k / steps;
        const m = at(i, t0 + (t1 - t0) * u);
        if (Math.abs(centreH(m.c) - (h0 + (h1 - h0) * u)) > PAINT_FIT_M) {
          bent = true;
          break;
        }
      }
    }
    if (!bent) return quad(r0, r1);
    const tm = (t0 + t1) / 2;
    const rm = (() => {
      const m = at(i, tm);
      return row(m.c, m.o);
    })();
    emit(i, t0, tm, r0, rm, depth + 1);
    emit(i, tm, t1, rm, r1, depth + 1);
  };
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a, b] = [at(i, 0), at(i, 1)];
    emit(i, 0, 1, row(a.c, a.o), row(b.c, b.o), 0);
  }
  return pos;
}

/** How far from the camera paint of this width is still worth drawing, metres: past it a pixel on a phone is wider than twice the paint. */
export function paintCullM(widthM: number, fovDeg = DEFAULT_FOV_DEG): number {
  const pixelRad = (2 * Math.tan((fovDeg * Math.PI) / 360)) / PHONE_PX;
  return widthM / (0.5 * pixelRad);
}

/** One chunk-sized cell of one paint as a mesh, hidden by Three on every render once the camera is past its reach. */
export class PaintSet extends THREE.LOD {
  constructor(
    readonly mesh: THREE.Mesh,
    readonly widthM: number,
  ) {
    super();
    this.add(mesh);
  }
  override update(camera: THREE.Camera) {
    const fov = (camera as THREE.PerspectiveCamera).fov || DEFAULT_FOV_DEG;
    const at = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    const box = this.mesh.geometry.boundingBox;
    if (box) this.mesh.visible = box.distanceToPoint(at) <= paintCullM(this.widthM, fov);
  }
}

const materials = new Map<PaintColor, THREE.Material>();
/** One shared material per paint. Paint is pulled toward the camera in depth, so it does not shimmer against the road at a distance. */
export function paintMaterial(name: PaintColor): THREE.Material {
  let m = materials.get(name);
  if (!m) {
    m = new THREE.MeshLambertMaterial({
      color: PAINT_HEX[name],
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    m.userData.shared = true;
    materials.set(name, m);
  }
  return m;
}

export const line = defineSteppedRecipe({
  name: "line",
  *steps(
    features: ChunkFeature[],
    spec: RenderSpec,
    ctx: RecipeContext,
  ): Generator<number | RecipeStep, Built> {
    const lines = features.map((f) => linesOf(f, ctx.frame));
    const height = lieOnRoad(spec) ? roadHeight(ctx, lines.flat(2)) : ctx.groundHeight;
    const layerPaint = spec.color === undefined ? "white" : paintName(spec.color, "layer color");
    // One mesh per paint per chunk-sized cell, so a cell far from the camera hides on its own.
    const cell = Number(ctx.settings["publish.chunk_size_m"] ?? 200) || 200;
    const cells = new Map<string, { paint: PaintColor; pos: number[]; widthM: number }>();
    for (const [i, f] of features.entries()) {
      const paint = featurePaint(f, spec) ?? layerPaint;
      const width = paintWidth(f, spec);
      for (const l of lines[i]!) {
        const tri = lineTriangles(l, width, height);
        if (!tri.length) continue;
        const key = `${paint}@${Math.floor(l[0]![0] / cell)}:${Math.floor(l[0]![1] / cell)}`;
        const into = cells.get(key) ?? { paint, pos: [], widthM: 0 };
        // A loop, not `push(...tri)`: a spread of a long list overflows the call stack.
        for (const v of tri) into.pos.push(v);
        into.widthM = Math.max(into.widthM, width);
        cells.set(key, into);
      }
      yield 1;
    }
    const group = new THREE.Group();
    group.name = "line";
    for (const { paint, pos, widthM } of cells.values()) {
      const g = yield* geometrySteps({ position: { values: pos, size: 3 } }, pos.length / 9, "box");
      const mesh = new THREE.Mesh(g, paintMaterial(paint));
      mesh.receiveShadow = true;
      group.add(new PaintSet(mesh, widthM));
    }
    // Not a tap target and nothing to walk around: no pickables, solids or walkways.
    return { object: group, pickables: [], features };
  },
});
