// The `water` look of the `surface` recipe: a level pond or lake with small ripples, the sky and a simple shore
// reflected, calmer when the sun is low. It is one mesh with one material, so a pond is one draw call, and the
// reflection is worked out in the shader from the sky colours: the town is never drawn a second time.
// The ripples are a normal only; the surface stays level at its shore height, so the shore skirt and the edge hold.
// Ported in idea from Open Cambridge (MIT, credited in NOTICE.md); no code, place or picture is carried over.
import * as THREE from "three";
import { RIPPLE_HEIGHT_M, RIPPLES, unitOf, waterMaterial } from "../render/water-material";
import type { Built, RecipeContext } from "./types";

export { RIPPLE_HEIGHT_M };

/** The value of `render.look` that names this look. */
export const WATER_LOOK_NAME = "water";

/** How much of the ripples is left when the sun is on the horizon or below. */
export const EVENING_CALM = 0.3;

/** How lively the water is for a sun this high: 1 from 40 degrees up, `EVENING_CALM` at the horizon. */
export function windFor(elevationDeg: number): number {
  const t = Math.min(1, Math.max(0, elevationDeg / 40));
  return EVENING_CALM + (1 - EVENING_CALM) * t;
}

/** The ripple height at a scene point (x east, z south), seconds into the clock, in the given wind, metres. */
export function rippleHeight(x: number, z: number, seconds: number, wind = 1): number {
  let h = 0;
  for (const r of RIPPLES) {
    const [ux, uz] = unitOf(r);
    const k = (2 * Math.PI) / r.wavelengthM;
    h += r.share * Math.sin(k * (ux * x + uz * z) - k * r.speedMps * seconds);
  }
  return h * RIPPLE_HEIGHT_M * wind;
}

type Rgb = readonly [number, number, number];
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** The sky, the shore and the depth the water shows for a sun this high: linear colours. */
export function skyLook(elevationDeg: number, dark = false) {
  if (dark)
    return {
      zenith: [0.01, 0.02, 0.05] as Rgb,
      horizon: [0.03, 0.05, 0.1] as Rgb,
      shore: [0.01, 0.015, 0.02] as Rgb,
      deep: [0.005, 0.01, 0.02] as Rgb,
    };
  const day = Math.min(1, Math.max(0, elevationDeg / 40));
  return {
    zenith: mix([0.05, 0.1, 0.3], [0.1, 0.3, 0.7], day),
    horizon: mix([0.7, 0.35, 0.2], [0.55, 0.7, 0.85], day),
    shore: mix([0.03, 0.04, 0.03], [0.1, 0.2, 0.08], day),
    deep: mix([0.01, 0.03, 0.05], [0.02, 0.1, 0.15], day),
  };
}

type P = readonly [number, number];
const inTriangle = (p: P, a: P, b: P, c: P) => {
  const s = (u: P, v: P, w: P) => (u[0] - w[0]) * (v[1] - w[1]) - (v[0] - w[0]) * (u[1] - w[1]);
  const [d1, d2, d3] = [s(p, a, b), s(p, b, c), s(p, c, a)];
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};

/**
 * The water's mesh from a `surface` layer's triangle list ([e, h, -n] per vertex, top faces and skirt), with its
 * clock and its height at a point. With no `ctx.daylight` the sun is a fixed afternoon one.
 */
export function buildWater(
  pos: readonly number[],
  ctx: RecipeContext,
  /** The pond's geometry when the caller has made it already (positions, normals and bounding sphere), in steps. */
  made?: THREE.BufferGeometry,
): {
  mesh: THREE.Mesh;
  animate: NonNullable<Built["animate"]>;
  heightAt: NonNullable<Built["waterHeightAt"]>;
} {
  const g =
    made ??
    (() => {
      const own = new THREE.BufferGeometry();
      own.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      own.computeVertexNormals();
      own.computeBoundingSphere();
      return own;
    })();
  const elevation = ctx.daylight?.elevationDeg ?? 35;
  const look = skyLook(elevation, ctx.dark);
  const wind = windFor(elevation);
  const sun: Rgb = ctx.dark ? [0, -1, 0] : (ctx.daylight?.sunDir ?? [0, 0.6, 0.8]);
  const c = (v: Rgb) => new THREE.Vector3(v[0], v[1], v[2]);
  const uniforms = {
    uTime: { value: 0 },
    uWind: { value: wind },
    uHeightM: { value: RIPPLE_HEIGHT_M },
    uSunDir: { value: new THREE.Vector3(...sun) },
    uZenith: { value: c(look.zenith) },
    uHorizon: { value: c(look.horizon) },
    uShore: { value: c(look.shore) },
    uDeep: { value: c(look.deep) },
  };
  const material = waterMaterial(uniforms, ctx.lowPower);
  const mesh = new THREE.Mesh(g, material);
  mesh.name = "water";

  // The top faces, for the height at a point: each pond is level, but a layer's ponds each stand at their own height.
  const tops: { a: P; b: P; c: P; level: number }[] = [];
  const nor = g.getAttribute("normal").array;
  for (let k = 0; k + 8 < pos.length; k += 9) {
    if ((nor[k + 1] ?? 0) <= 0.5) continue;
    tops.push({
      level: pos[k + 1]!,
      a: [pos[k]!, -pos[k + 2]!],
      b: [pos[k + 3]!, -pos[k + 5]!],
      c: [pos[k + 6]!, -pos[k + 8]!],
    });
  }
  let seconds = 0;
  const frustum = new THREE.Frustum();
  const view = new THREE.Matrix4();
  return {
    mesh,
    animate(t, camera) {
      view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(view);
      if (!g.boundingSphere || !frustum.intersectsSphere(g.boundingSphere)) return false;
      seconds = t;
      uniforms.uTime.value = t;
      return true;
    },
    heightAt(e, n) {
      for (const t of tops)
        if (inTriangle([e, n], t.a, t.b, t.c)) return t.level + rippleHeight(e, -n, seconds, wind);
      return null;
    },
  };
}
