// The town past the area's edge: one small file, drawn as a few merged meshes that cast no shadow and
// cannot be tapped. It loads after the street is ready and a failed load changes nothing. See docs/backdrop.md.
import {
  BACKDROP_SECTORS,
  BACKDROP_WOOD_CELL_M,
  Backdrop,
  type BlobRef,
  ROOF_FLAT,
  ROOF_GABLE,
  ROOF_PYRAMID,
  visibleSectors,
  woodSides,
} from "@opentown/contracts";
import * as THREE from "three";
import { triangulate } from "../driveway";

type V3 = [number, number, number];
/** East, north, up: metres. */
type P3 = V3;

/** The land is drawn this far under what stands on it, so it never cuts through the area's own ground. */
export const LAND_DROP_M = 0.5;
/** How far past the area's edge the haze has taken all colour. */
const HAZE_FULL_M = 1500;

const WALLS = ["#d9cfc0", "#c9c2b5", "#cdb9a0", "#bfc6c9", "#d8d2c4", "#b9b1a3", "#cfc4c4", "#c4cbb8"];
const ROOFS = ["#7b6a63", "#6d6f74", "#8a6b5a", "#5f6670", "#7d7b72", "#74605a"];
// The same hues as the area's own far trees (`treeColor`) and a spread round them.
const LEAVES = ["#5e803c", "#5d723b", "#5c8f3d", "#4c6a34", "#739744"];
const CONIFERS = ["#2d583e", "#2a4b33", "#2f654b"];
const WOOD = "#587048";
const TRUNK = "#5b4a3a";
const LAND = "#7c9a5a";
const ROAD = "#85827c";

export interface Soup {
  /** Triangles, nine numbers each, east-up-south (the scene's axes). */
  positions: number[];
  /** Three numbers a vertex, linear. */
  colors: number[];
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Heights of the land under a position, metres above the area's ground: bilinear across the file's grid. */
export function landAt(file: Pick<Backdrop, "land">, xDm: number, yDm: number): number {
  const l = file.land;
  const cell = l.cell_m * 10;
  const fx = (xDm - l.x0) / cell;
  const fy = (yDm - l.y0) / cell;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  if (ix < 0 || iy < 0 || ix >= l.cols - 1 || iy >= l.rows - 1) return 0;
  const at = (c: number, r: number) => (l.h[r * l.cols + c] ?? 0) / 10;
  const tx = fx - ix;
  const ty = fy - iy;
  return (
    at(ix, iy) * (1 - tx) * (1 - ty) +
    at(ix + 1, iy) * tx * (1 - ty) +
    at(ix, iy + 1) * (1 - tx) * ty +
    at(ix + 1, iy + 1) * tx * ty
  );
}

/** The triangles of one wedge, in the scene's axes, coloured and hazed. Pure but for the colour parser. */
export function sectorSoup(
  file: Backdrop,
  s: number,
  haze: readonly [number, number, number],
  /** The area's own ground height at a local position (east, north metres), when the town has ground heights. */
  groundHeight?: (e: number, n: number) => number,
): Soup {
  const out: Soup = { positions: [], colors: [] };
  const w = file.sectors[s]!;
  const [ae, an] = file.at;
  const lin = (hex: string) => new THREE.Color(hex).toArray() as [number, number, number];
  const tone = (hex: string, d: number, base = 0.12): [number, number, number] => {
    const c = lin(hex);
    // Softened by distance from the area's edge (trees start with none, to match the area's own), and all the way to haze at the file's far end.
    const k = Math.max(base + 0.5 * smooth(0, HAZE_FULL_M, d), smooth(900, HAZE_FULL_M, d));
    return [c[0] + (haze[0] - c[0]) * k, c[1] + (haze[1] - c[1]) * k, c[2] + (haze[2] - c[2]) * k];
  };
  const away = (x: number, y: number) => Math.max(0, Math.hypot(x / 10, y / 10) - file.radius_m);
  const tri = (a: P3, b: P3, c: P3, col: [number, number, number]) => {
    for (const p of [a, b, c]) {
      // East, north, up to the scene's east, up, south.
      out.positions.push(ae + p[0], p[2], -(an + p[1]));
      out.colors.push(col[0], col[1], col[2]);
    }
  };
  const quad = (a: P3, b: P3, c: P3, d: P3, col: [number, number, number]) => {
    tri(a, b, c, col);
    tri(a, c, d, col);
  };
  const ground = (xDm: number, yDm: number) => {
    const land = landAt(file, xDm, yDm);
    if (!groundHeight) return land;
    // Inside the square the area's ground covers: that ground. Past it: eased from its edge to the distant land.
    const half = file.flat_half_m;
    const x = xDm / 10;
    const y = yDm / 10;
    const out = Math.max(Math.abs(x), Math.abs(y));
    if (out <= half) return groundHeight(ae + x, an + y);
    const edge = groundHeight(
      ae + Math.max(-half, Math.min(half, x)),
      an + Math.max(-half, Math.min(half, y)),
    );
    const t = smooth(0, 400, out - half);
    return edge * (1 - t) + (file.ref_m + land) * t;
  };

  // Roofs and walls on a ring (counter-clockwise, metres relative to the file's own origin).
  const house = (
    ring: [number, number][],
    base: number,
    eave: number,
    top: number,
    roof: number,
    wall: [number, number, number],
    tile: [number, number, number],
  ) => {
    const k = ring.length;
    const at3 = (i: number, z: number): P3 => [ring[i % k]![0], ring[i % k]![1], z];
    for (let i = 0; i < k; i++) quad(at3(i, base), at3(i + 1, base), at3(i + 1, eave), at3(i, eave), wall);
    if (roof === ROOF_FLAT) {
      for (const [a, b, c] of triangulate(ring)) tri(at3(a, eave), at3(b, eave), at3(c, eave), tile);
    } else if (roof === ROOF_PYRAMID) {
      const mid: P3 = [ring.reduce((n, p) => n + p[0], 0) / k, ring.reduce((n, p) => n + p[1], 0) / k, top];
      for (let i = 0; i < k; i++) tri(at3(i, eave), at3(i + 1, eave), mid, tile);
    } else if (roof === ROOF_GABLE && k === 4) {
      // The ridge runs along the longer sides, between the middles of the shorter two.
      const len = (i: number) =>
        Math.hypot(ring[(i + 1) % 4]![0] - ring[i]![0], ring[(i + 1) % 4]![1] - ring[i]![1]);
      const r = len(0) >= len(1) ? 0 : 1;
      const v = (i: number) => ring[(r + i) % 4]!;
      const mid = (a: [number, number], b: [number, number], z: number): P3 => [
        (a[0] + b[0]) / 2,
        (a[1] + b[1]) / 2,
        z,
      ];
      const p = mid(v(3), v(0), top);
      const q = mid(v(1), v(2), top);
      const e = (i: number): P3 => [v(i)[0], v(i)[1], eave];
      quad(e(0), e(1), q, p, tile);
      quad(e(2), e(3), p, q, tile);
      tri(e(1), e(2), q, wall);
      tri(e(3), e(0), p, wall);
    }
  };

  // Land: the cells this wedge owns, under what stands on them.
  const lc = file.land;
  const cell = lc.cell_m;
  const cellDm = cell * 10;
  const corner = (c: number, r: number): P3 => {
    const x = lc.x0 + c * cellDm;
    const y = lc.y0 + r * cellDm;
    const h = groundHeight ? ground(x, y) : (lc.h[r * lc.cols + c] ?? 0) / 10;
    return [x / 10, y / 10, h - LAND_DROP_M];
  };
  const cells = lc.cells[s]!;
  for (let i = 0; i < cells.length; i += 2) {
    const c = cells[i]!;
    const r = cells[i + 1]!;
    const mid = away(lc.x0 + (c + 0.5) * cellDm, lc.y0 + (r + 0.5) * cellDm);
    // A little light and dark from the cell's own place, so the land is not one sheet.
    const shade = ((c * 7 + r * 13) % 5) / 5;
    const col = tone(LAND, mid);
    const k = 0.94 + 0.12 * shade;
    quad(corner(c, r), corner(c + 1, r), corner(c + 1, r + 1), corner(c, r + 1), [
      col[0] * k,
      col[1] * k,
      col[2] * k,
    ]);
  }

  for (let i = 0; i < w.near.length; ) {
    const k = w.near[i + 6]!;
    const cx = w.near[i + 1]!;
    const cy = w.near[i + 2]!;
    const g = ground(cx, cy);
    const d = away(cx, cy);
    const ring: [number, number][] = [];
    for (let j = 0; j < k; j++)
      ring.push([(cx + w.near[i + 7 + 2 * j]!) / 10, (cy + w.near[i + 8 + 2 * j]!) / 10]);
    const tint = w.near[i]!;
    house(
      ring,
      g - 0.8,
      g + w.near[i + 3]! / 10,
      g + w.near[i + 4]! / 10,
      w.near[i + 5]!,
      tone(WALLS[tint % WALLS.length]!, d),
      tone(ROOFS[(tint >> 3) % ROOFS.length]!, d),
    );
    i += 7 + 2 * k;
  }

  for (let i = 0; i < w.far.length; i += 9) {
    const cx = w.far[i + 1]!;
    const cy = w.far[i + 2]!;
    const g = ground(cx, cy);
    const a = (w.far[i + 5]! * Math.PI) / 180;
    const [ux, uy] = [Math.cos(a), Math.sin(a)];
    const hu = w.far[i + 3]! / 10;
    const hv = w.far[i + 4]! / 10;
    const c: [number, number] = [cx / 10, cy / 10];
    const at2 = (su: number, sv: number): [number, number] => [
      c[0] + su * hu * ux - sv * hv * uy,
      c[1] + su * hu * uy + sv * hv * ux,
    ];
    const tint = w.far[i]!;
    const d = away(cx, cy);
    house(
      [at2(-1, -1), at2(1, -1), at2(1, 1), at2(-1, 1)],
      g - 0.8,
      g + w.far[i + 6]! / 10,
      g + w.far[i + 7]! / 10,
      w.far[i + 8] === 1 ? ROOF_GABLE : ROOF_FLAT,
      tone(WALLS[tint % WALLS.length]!, d),
      tone(ROOFS[(tint >> 3) % ROOFS.length]!, d),
    );
  }

  for (let i = 0; i < w.trees.length; i += 5) {
    const x = w.trees[i]! / 10;
    const y = w.trees[i + 1]! / 10;
    const h = w.trees[i + 2]! / 10;
    const r = w.trees[i + 3]! / 10;
    const g = ground(w.trees[i]!, w.trees[i + 1]!);
    const conifer = w.trees[i + 4] === 1;
    // A tint from the tree's place in the wedge and its size, never from its position: the area's centre is rounded
    // from the database's geometry, so a machine that rounds it a decimetre differently must not recolour every tree.
    const pick = ((i / 5) * 7 + (w.trees[i + 2]! + w.trees[i + 3]! * 3)) % 5;
    const col = tone(
      conifer ? CONIFERS[pick % CONIFERS.length]! : LEAVES[pick]!,
      away(w.trees[i]!, w.trees[i + 1]!),
      0,
    );
    const p = (dx: number, dy: number, z: number): P3 => [x + dx, y + dy, g + z];
    const top = p(0, 0, h);
    // A trunk from under the land up into the crown: nothing hangs in the air.
    const trunkBaseM = -LAND_DROP_M - 0.5;
    const crownBaseM = h * (conifer ? 0.2 : 0.3);
    // The trunk runs on up into the crown, so its open top is hidden inside it.
    const trunkTopM = h * (conifer ? 0.4 : 0.55);
    const t = Math.max(0.15, Math.min(0.5, r * 0.12));
    const bark = tone(TRUNK, away(w.trees[i]!, w.trees[i + 1]!), 0);
    const corners = [
      [t, t],
      [-t, t],
      [-t, -t],
      [t, -t],
    ] as const;
    const stem = (k: number, z: number): P3 => p(corners[k % 4]![0], corners[k % 4]![1], z);
    for (let j = 0; j < 4; j++)
      quad(stem(j, trunkBaseM), stem(j + 1, trunkBaseM), stem(j + 1, trunkTopM), stem(j, trunkTopM), bark);
    if (conifer) {
      const ring = [
        p(r * 0.8, 0, crownBaseM),
        p(0, r * 0.8, crownBaseM),
        p(-r * 0.8, 0, crownBaseM),
        p(0, -r * 0.8, crownBaseM),
      ];
      for (let j = 0; j < 4; j++) tri(ring[j]!, ring[(j + 1) % 4]!, top, col);
    } else {
      // A rounded crown of six sides: a narrow flat-ish base, a full middle, and a low dome, as the area draws its own.
      const span = h - crownBaseM;
      const ringAt = (k: number, rad: number, z: number) =>
        p(rad * Math.cos((k * Math.PI) / 3), rad * Math.sin((k * Math.PI) / 3), z);
      const rings = [
        [0.6, 0],
        [1, 0.45],
        [0.55, 0.85],
      ].map(([f, u]) => [0, 1, 2, 3, 4, 5].map((k) => ringAt(k, r * f!, crownBaseM + span * u!)));
      const base = p(0, 0, crownBaseM);
      for (let j = 0; j < 6; j++) {
        const n = (j + 1) % 6;
        tri(rings[0]![n]!, rings[0]![j]!, base, col);
        for (let b = 0; b < 2; b++)
          quad(rings[b]![j]!, rings[b]![n]!, rings[b + 1]![n]!, rings[b + 1]![j]!, col);
        tri(rings[2]![j]!, rings[2]![n]!, top, col);
      }
    }
  }

  const sides = woodSides(w.wood);
  const half = (BACKDROP_WOOD_CELL_M * 10) / 20;
  for (let i = 0, n = 0; i < w.wood.length; i += 3, n++) {
    const cx = w.wood[i]! * BACKDROP_WOOD_CELL_M;
    const cy = w.wood[i + 1]! * BACKDROP_WOOD_CELL_M;
    const g = ground(cx * 10, cy * 10);
    const z = g + w.wood[i + 2]! / 10;
    const base = g - LAND_DROP_M - 0.5;
    const col = tone(WOOD, away(cx * 10, cy * 10));
    const dark: [number, number, number] = [col[0] * 0.86, col[1] * 0.86, col[2] * 0.86];
    const c = (sx: number, sy: number, h: number): P3 => [cx + sx * half, cy + sy * half, h];
    // An uneven top: each corner is raised or lowered by a hash of its own place, so blocks that meet share the
    // same fraction (their heights differ) and the canopy has no flat lid. Up to a fifth of the block's height either way.
    const lift = (sx: number, sy: number) => {
      const gx = w.wood[i]! + sx / 2;
      const gy = w.wood[i + 1]! + sy / 2;
      const hsh =
        Math.imul((Math.round(gx * 2) * 73856093) ^ (Math.round(gy * 2) * 19349663), 2654435761) >>> 0;
      return z + ((hsh & 1023) / 1023 - 0.5) * 0.4 * (z - g);
    };
    const top = (sx: number, sy: number) => c(sx, sy, lift(sx, sy));
    const [a, b, d, e] = [top(-1, -1), top(1, -1), top(1, 1), top(-1, 1)];
    quad(a, b, d, e, col);
    const m = sides[n]!;
    const low = (p: P3): P3 => [p[0], p[1], base];
    if (m & 1) quad(low(d), low(e), e, d, dark);
    if (m & 2) quad(low(b), low(d), d, b, dark);
    if (m & 4) quad(low(a), low(b), b, a, dark);
    if (m & 8) quad(low(e), low(a), a, e, dark);
  }

  for (let i = 0; i < w.roads.length; i += 5) {
    const [x1, y1, x2, y2] = [w.roads[i]!, w.roads[i + 1]!, w.roads[i + 2]!, w.roads[i + 3]!];
    const half2 = w.roads[i + 4]! / 20;
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    const nx = (-(y2 - y1) / len) * half2;
    const ny = ((x2 - x1) / len) * half2;
    // Just under the area's own street (0.010 m at the lowest): each corner stands on the ground at its own place.
    const col = tone(ROAD, away(x1, y1));
    const c = (x: number, y: number, sx: number, sy: number): P3 => [
      x / 10 + sx,
      y / 10 + sy,
      ground(x + sx * 10, y + sy * 10) + 0.005,
    ];
    quad(c(x1, y1, -nx, -ny), c(x2, y2, -nx, -ny), c(x2, y2, nx, ny), c(x1, y1, nx, ny), col);
  }
  return out;
}

/** The merged meshes of one file: a group the page adds to the scene. Cast no shadow, cannot be tapped. */
export function backdropGroup(
  file: Backdrop,
  camera: THREE.PerspectiveCamera,
  haze: THREE.Color,
  groundHeight?: (e: number, n: number) => number,
): THREE.Group & { sectors: (THREE.Mesh | null)[] } {
  const group = new THREE.Group() as THREE.Group & { sectors: (THREE.Mesh | null)[] };
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  group.sectors = [];
  for (let s = 0; s < BACKDROP_SECTORS; s++) {
    const soup = sectorSoup(file, s, [haze.r, haze.g, haze.b], groundHeight);
    if (!soup.positions.length) {
      group.sectors.push(null);
      continue;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(soup.positions, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(soup.colors, 3));
    g.computeVertexNormals();
    // The wedge is judged by `visibleSectors`, not by a bounding sphere that would take in most of the file.
    const mesh = new THREE.Mesh(g, material);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.raycast = () => {};
    mesh.visible = false;
    group.add(mesh);
    group.sectors.push(mesh);
  }
  const update = group.updateMatrixWorld.bind(group);
  group.updateMatrixWorld = (force?: boolean) => {
    const hfov =
      (2 * Math.atan(Math.tan((camera.fov * Math.PI) / 360) * (camera.aspect || 1)) * 180) / Math.PI;
    const show = new Set(
      visibleSectors(
        file,
        { e: camera.position.x, n: -camera.position.z },
        (-camera.rotation.y * 180) / Math.PI,
        hfov,
      ),
    );
    group.sectors.forEach((m, s) => {
      if (m) m.visible = show.has(s);
    });
    update(force);
  };
  group.raycast = () => {};
  return group;
}

export interface BackdropHost {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** The data root, as the loader takes it. */
  dataBase: string;
  /** The area's background file, when the release has one. */
  ref: BlobRef | undefined;
  /** Resolves when the street is ready: the file is not asked for before. */
  ready: Promise<unknown>;
  fetcher?: typeof fetch;
  /** The area's own ground height at a local position, when the town has ground heights. */
  groundHeight?: (e: number, n: number) => number;
  /** Called once the background is in the scene, so a frame is drawn. */
  onLoaded?: () => void;
  /** True once the viewer is gone: a file that arrives after that is dropped. */
  disposed?: () => boolean;
}

/**
 * Loads the area's background after the street is ready and adds it to the scene. Never throws: with no file,
 * a missing file or a file the page cannot read, the scene is left exactly as it was and this resolves null.
 */
export async function attachBackdrop(host: BackdropHost): Promise<THREE.Group | null> {
  if (!host.ref) return null;
  try {
    await host.ready;
    if (host.disposed?.()) return null;
    const base = host.dataBase.endsWith("/") ? host.dataBase : `${host.dataBase}/`;
    const res = await (host.fetcher ?? fetch)(new URL(host.ref.url, base).href);
    if (!res.ok) throw new Error(`${res.status} loading the background`);
    const file = Backdrop.parse(JSON.parse(await res.text()));
    if (host.disposed?.()) return null;
    const fog = host.scene.fog as THREE.Fog | null;
    const group = backdropGroup(
      file,
      host.camera,
      fog ? fog.color : new THREE.Color("#cfe0ea"),
      host.groundHeight,
    );
    host.scene.add(group);
    host.onLoaded?.();
    return group;
  } catch (e) {
    console.warn("the town past the area could not be drawn", e);
    return null;
  }
}
