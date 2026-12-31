// Puts the procedural tiles of `materials.ts` on a house mesh. The parts carry only vertex colours, so each
// triangle gets texture coordinates in world metres (a wall runs along its own length and up, a flat face
// along east and north), and the tile repeats every `width_m` by `height_m`. The tile is a neutral grain that
// multiplies the vertex colour, so one material serves every finish.
import * as THREE from "three";
import { finish, type TilePattern, vertexShade } from "./materials";

/** The pattern a house part's surface takes by the kind of part: its real course size, not one grain for all. */
export function patternOf(kind: string): TilePattern {
  switch (kind) {
    case "roof":
      return "asphalt_shingle";
    case "chimney":
      return "brick";
    case "shutters":
      return "louver";
    // Glass, doors and painted trim are smooth: no wall grain on them.
    case "window":
    case "door":
    case "garage_door":
    case "trim":
    case "light":
    case "number_plate":
    case "solar":
    case "fixture":
    case "vent":
      return "plain";
    default:
      return "stucco";
  }
}

/** The tile a wall takes by what it is made of; a material it does not know gets clapboard. */
export function wallPattern(material: unknown): TilePattern {
  const m = typeof material === "string" ? material.toLowerCase().replace(/[\s-]+/g, "_") : "";
  if (m.includes("shingle") || m.includes("asbestos")) return "shingle";
  if (m.includes("brick")) return "brick";
  if (m.includes("stucco")) return "stucco";
  return "clapboard";
}

/**
 * Texture coordinates for a non-indexed triangle list (x, y up, z), one (u, v) per vertex, in tile repeats.
 * `tileW` and `tileH` are the real size of the tile in metres.
 */
export function surfaceUVs(pos: ArrayLike<number>, tileW: number, tileH: number): Float32Array {
  const uv = new Float32Array((pos.length / 3) * 2);
  for (let t = 0; t + 8 < pos.length; t += 9) {
    const ax = pos[t + 3]! - pos[t]!;
    const ay = pos[t + 4]! - pos[t + 1]!;
    const az = pos[t + 5]! - pos[t + 2]!;
    const bx = pos[t + 6]! - pos[t]!;
    const by = pos[t + 7]! - pos[t + 1]!;
    const bz = pos[t + 8]! - pos[t + 2]!;
    const sx = ay * bz - az * by;
    const nx = Math.abs(sx);
    const ny = Math.abs(az * bx - ax * bz);
    const sz = ax * by - ay * bx;
    const nz = Math.abs(sz);
    for (let k = 0; k < 3; k++) {
      const x = pos[t + k * 3]!;
      const y = pos[t + k * 3 + 1]!;
      const z = pos[t + k * 3 + 2]!;
      let u: number;
      let v: number;
      const hh = Math.hypot(nx, nz);
      if (hh <= 1e-6 * (ny + hh) || (ny >= nx && ny >= nz && hh <= 0.02 * ny)) {
        // A level face: east and north.
        u = x;
        v = z;
      } else {
        // A wall or any sloped face: along the horizontal tangent (so courses run parallel to an eave whichever
        // way the house faces), and up the slope's own length.
        const h = Math.hypot(nx, nz) || 1;
        // The tangent points the same way whichever way the triangle is wound, so neighbours agree.
        let tx = sz / h;
        let tz = -sx / h;
        if (tx < -1e-9 || (Math.abs(tx) <= 1e-9 && tz < 0)) [tx, tz] = [-tx, -tz];
        u = x * tx + z * tz;
        v = y * (Math.hypot(nx, ny, nz) / h);
      }
      uv[(t / 3 + k) * 2] = u / tileW;
      uv[(t / 3 + k) * 2 + 1] = v / tileH;
    }
  }
  return uv;
}

const tiles = new Map<
  TilePattern,
  { map: THREE.DataTexture; normalMap: THREE.DataTexture; w: number; h: number }
>();

function surfaceTiles(pattern: TilePattern) {
  const have = tiles.get(pattern);
  if (have) return have;
  // Not pure white: the grain runs up to 1.1 times the base, and a white base would clip that half flat.
  const t = finish("wall", pattern, "#e6e6e6").tile;
  const make = (data: Uint8Array, space: string) => {
    const tex = new THREE.DataTexture(new Uint8Array(data), t.px, t.px, THREE.RGBAFormat);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.colorSpace = space;
    tex.needsUpdate = true;
    return tex;
  };
  const made = {
    map: make(t.colour, THREE.SRGBColorSpace),
    normalMap: make(t.normal, THREE.NoColorSpace),
    w: t.width_m,
    h: t.height_m,
  };
  tiles.set(pattern, made);
  return made;
}

/** The size in metres one repeat of a pattern's tile covers. */
export const surfaceTileSize = (pattern: TilePattern = "stucco"): [number, number] => {
  const t = surfaceTiles(pattern);
  return [t.w, t.h];
};

/** A house material: Lambert with a normal map on phones, Standard on desktops. Vertex colours tint the grain. */
export function surfaceMaterial(
  lowPower: boolean,
  pattern: TilePattern = "stucco",
  offset = true,
  doubleSided = true,
): THREE.Material {
  const t = surfaceTiles(pattern);
  const common = {
    vertexColors: true,
    // A shell wall draws its outer face only, so its far side never shows through a seam in the roof.
    side: doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    map: t.map,
    normalMap: t.normalMap,
    // Parts sit a few millimetres off the shell: pull them toward the camera so they never fight it. The shell
    // itself passes `offset = false`, or the pull would cancel.
    ...(offset ? { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 } : {}),
  };
  return lowPower
    ? new THREE.MeshLambertMaterial(common)
    : new THREE.MeshStandardMaterial({ ...common, roughness: 0.9, metalness: 0 });
}

/**
 * Splits every triangle of a non-indexed list at the given heights, so a vertex lands on each one and the
 * shading between them interpolates over the band it is meant for, not over the whole wall.
 */
export function splitAtHeights(pos: ArrayLike<number>, heights: readonly number[]): Float32Array {
  let tris: number[][] = [];
  for (let t = 0; t + 8 < pos.length; t += 9) tris.push(Array.from({ length: 9 }, (_, i) => pos[t + i]!));
  for (const h of [...heights].sort((a, b) => a - b)) {
    const next: number[][] = [];
    for (const tri of tris) {
      const v = [0, 1, 2].map((k) => tri.slice(k * 3, k * 3 + 3));
      const side = v.map((p) => Math.sign(Math.abs(p[1]! - h) < 1e-6 ? 0 : p[1]! - h));
      if (!(side.includes(1) && side.includes(-1))) {
        next.push(tri);
        continue;
      }
      const cut = (p: number[], q: number[]) => {
        const f = (h - p[1]!) / (q[1]! - p[1]!);
        return [p[0]! + (q[0]! - p[0]!) * f, h, p[2]! + (q[2]! - p[2]!) * f];
      };
      const on = side.indexOf(0);
      if (on >= 0) {
        // One vertex on the plane and the others on opposite sides: cut only the far edge, into two triangles.
        const z = v[on]!;
        const p = v[(on + 1) % 3]!;
        const q = v[(on + 2) % 3]!;
        const m = cut(p, q);
        next.push([...z, ...p, ...m], [...z, ...m, ...q]);
        continue;
      }
      // The lone vertex on one side, and the two on the other.
      const lone = [0, 1, 2].find((k) => side.filter((x) => x === side[k]).length === 1)!;
      const a = v[lone]!;
      const b = v[(lone + 1) % 3]!;
      const c = v[(lone + 2) % 3]!;
      const ab = cut(a, b);
      const ac = cut(a, c);
      next.push([...a, ...ab, ...ac], [...ab, ...b, ...c], [...ab, ...c, ...ac]);
    }
    tris = next;
  }
  return Float32Array.from(tris.flat());
}

/**
 * Vertex colours for a shell: the base colour for every corner, darkened toward the wall's base and, only when
 * a roof overhangs, under the eave. `base_y` is the lowest point of the walls and `eave_y` the eave's height (or
 * `null` for none); a corner above the eave, such as a gable's peak, is not under it and takes no eave shade.
 */
export function shellColours(
  pos: ArrayLike<number>,
  rgb: [number, number, number],
  base_y: number,
  eave_y: number | null,
): Float32Array {
  const out = new Float32Array(pos.length);
  // A wall face that rises above the eave (a gable end) has no level eave along it: its top edge slopes, so a flat
  // band of eave shade would cut a wedge across it. Such faces, found by their plane, take no eave shade.
  const planeOf = (t: number) => {
    const g = (i: number, j: number) => pos[t + i * 3 + j]! - pos[t + j]!;
    const nx = g(1, 1) * g(2, 2) - g(1, 2) * g(2, 1);
    const ny = g(1, 2) * g(2, 0) - g(1, 0) * g(2, 2);
    const nz = g(1, 0) * g(2, 1) - g(1, 1) * g(2, 0);
    const l = Math.hypot(nx, ny, nz) || 1;
    const [ux, uy, uz] = [nx / l, ny / l, nz / l];
    const sgn =
      ux < -1e-6 || (Math.abs(ux) <= 1e-6 && (uy < -1e-6 || (Math.abs(uy) <= 1e-6 && uz < 0))) ? -1 : 1;
    const d = sgn * (ux * pos[t]! + uy * pos[t + 1]! + uz * pos[t + 2]!);
    return [sgn * ux, sgn * uy, sgn * uz, d].map((x) => Math.round(x * 100)).join(",");
  };
  const gabled = new Set<string>();
  if (eave_y !== null)
    for (let t = 0; t + 8 < pos.length; t += 9)
      if ([1, 4, 7].some((o) => pos[t + o]! > eave_y + 1e-4)) gabled.add(planeOf(t));
  for (let i = 0; i < pos.length; i += 3) {
    const y = pos[i + 1]!;
    const tri = i - (i % 9);
    const shaded = eave_y !== null && y <= eave_y + 1e-4 && !gabled.has(planeOf(tri));
    const k = vertexShade({
      aboveBase: y - base_y,
      underEave: shaded && eave_y !== null ? eave_y - y : undefined,
    });
    out[i] = rgb[0] * k;
    out[i + 1] = rgb[1] * k;
    out[i + 2] = rgb[2] * k;
  }
  return out;
}
