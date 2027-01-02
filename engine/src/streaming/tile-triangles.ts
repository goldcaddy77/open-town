// One decoded tile's triangles, in the tile's own frame (east, north, up metres from its origin). A building is its
// outline with the roof form its look names, standing from its foundation up; a tree is two crossed crown pictures, never a
// building; a road is a strip laid on the land; water is a level sheet. Every surface carries its own colour: the
// recorded one, else the town palette's pick the file already holds.
import {
  type DecodedBlob,
  type FeatureRecord,
  FLAG_CANOPY,
  FLAG_GRADE_SEPARATED,
  FLAG_ROAD,
  FLAG_WATER,
  type Look,
  unpackLook,
} from "@opentown/contracts";
import * as THREE from "three";
import { FOOT_M } from "../adapters/frame";
import { buildingSolid, type RoofForm } from "../recipes/building-form";
import { CROWN_KINDS, type CrownKind } from "../recipes/crown-sheet";
import { CROWN_LAYER_BASE, CROWN_ROWS, layerIndex, ROOF_LAYER } from "../render/atlas";
import type { Triangles } from "../worker/chunk-builder";

/** Metres a storey is tall at street level (LOD 0 stores floors, not a roof height). */
export const STOREY_M = 3;
/** The layer every plain surface uses: a blank light facade, so the surface's own colour shows as it is. */
export const PLAIN_LAYER = layerIndex("stucco", 0, true);
/** A road lies this far above the land it is laid on, metres: it must win the depth test against it at any distance. */
export const ROAD_LIFT_M = 0.15;
/** A road follows the land at least this often, metres: the land's own grid is coarser than a bend in a road. */
export const ROAD_STEP_M = 8;
/** Water lies this far above its recorded level, metres. */
export const WATER_LIFT_M = 0.1;

export type Tint = [number, number, number, number];
// The plain surface under a tint is a warm, dark plaster that the tint is multiplied by: these are far lighter and bluer
// than the grey they draw, so a road does not change colour when its full street arrives.
const ASPHALT: Tint = [149, 164, 199, 255];
const BRIDGE: Tint = [170, 187, 226, 255];
const CROWN: Tint = [86, 128, 74, 255];
const WATER: Tint = [88, 132, 170, 255];

/** One feature's triangles in a tile mesh: part ids and the triangle range they own. */
export interface TilePart {
  entity_id: number;
  part_idx: number;
  /** First triangle and how many. */
  first: number;
  count: number;
  kind: SurfaceKind;
}

export type SurfaceKind = "building" | "tree" | "road" | "water" | "line";

export function surfaceKindOf(f: Pick<FeatureRecord, "kind" | "facade">): SurfaceKind {
  const flags = f.facade.flags;
  if (f.kind === "line") return (flags & FLAG_ROAD) !== 0 ? "road" : "line";
  if ((flags & FLAG_WATER) !== 0) return "water";
  if ((flags & FLAG_CANOPY) !== 0) return "tree";
  return "building";
}

const rgba = (c: readonly [number, number, number]): Tint => [c[0], c[1], c[2], 255];

/** How far a pitched roof rises above its eave, metres, from the footprint's area: no height is stored for it. */
export const roofRiseM = (areaM2: number): number => Math.max(1.2, Math.min(5, 0.25 * Math.sqrt(areaM2)));

/** A ring's area, square metres. */
function areaOf(ring: readonly (readonly [number, number])[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [ring[i]!, ring[(i + 1) % ring.length]!];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

/** What `trianglesOf` makes of a tile, with the colour of each triangle by index into `tints`. */
export interface TileTriangles {
  tris: Triangles;
  parts: TilePart[];
  /** The version row of each feature (by feature index) in the blob's own numbering. */
  versionOf: number[];
  /** Distinct colours the tile draws. */
  tints: Tint[];
  /** The colour of each triangle, an index into `tints`. */
  tintOf: Uint32Array;
  /** The kind of surface of each part, in the order of `parts`. */
  kinds: SurfaceKind[];
}

class Builder {
  pos: number[] = [];
  uv: number[] = [];
  row: number[] = [];
  layer: number[] = [];
  wall: number[] = [];
  shade: number[] = [];
  tint: number[] = [];
  tints: Tint[] = [];
  private tintAt = new Map<string, number>();
  get count(): number {
    return this.row.length;
  }
  tintIndex(t: Tint): number {
    const k = t.join(",");
    let at = this.tintAt.get(k);
    if (at === undefined) {
      at = this.tints.length;
      this.tints.push(t);
      this.tintAt.set(k, at);
    }
    return at;
  }
  /** One triangle of a crown picture: its uv (three pairs) is the picture's own, 0 to 1, and its wall id is the pictures'. */
  pictureTri(
    a: readonly number[],
    b: readonly number[],
    c: readonly number[],
    uv: readonly number[],
    o: { row: number; layer: number; tint: Tint; shade: number },
  ): void {
    this.pos.push(a[0]!, a[1]!, a[2]!, b[0]!, b[1]!, b[2]!, c[0]!, c[1]!, c[2]!);
    this.uv.push(...uv);
    this.row.push(o.row);
    this.layer.push(o.layer);
    this.wall.push(CROWN_WALL);
    this.shade.push(o.shade, o.shade, o.shade);
    this.tint.push(this.tintIndex(o.tint));
  }
  /** One triangle: three [x, y, z] points, a layer, a colour, a shade (1 lit, less turned from the sun) and the feature's row. */
  tri(
    a: readonly number[],
    b: readonly number[],
    c: readonly number[],
    o: { row: number; layer: number; tint: Tint; shade: number; textured: boolean },
  ): void {
    this.pos.push(a[0]!, a[1]!, a[2]!, b[0]!, b[1]!, b[2]!, c[0]!, c[1]!, c[2]!);
    // A textured surface reads its UVs in tile metres; a plain one has nothing to read.
    const s = 1 / 3;
    this.uv.push(a[0]! * s, a[2]! * s, b[0]! * s, b[2]! * s, c[0]! * s, c[2]! * s);
    this.row.push(o.row);
    this.layer.push(o.layer);
    // Roofs share one wall id and plain surfaces another: their UVs restart per wall, and a plain one has none to read.
    this.wall.push(o.textured ? 0 : 1);
    this.shade.push(o.shade, o.shade, o.shade);
    this.tint.push(this.tintIndex(o.tint));
  }
}

/** The wall id of crown pictures: their uv is a picture's own, so it is never shifted with a wall's. */
const CROWN_WALL = 2;

/** The sheet's viewing-angle row a tile's trees are drawn at: a low one, which every device carries. */
export const TILE_CROWN_ROW = 1;

/** A tile tree's crown kind from how wide it is for its height. */
export function tileCrownKind(spreadM: number, heightM: number): CrownKind {
  const aspect = spreadM / Math.max(0.1, heightM);
  return aspect < 0.3 ? "tall" : aspect < 0.5 ? "conifer" : "broad";
}

/** Two crossed upright pictures of a crown (4 triangles), `spread` across and from `z0` up to `z1`, centred on (cx, cy). */
function crownCards(
  out: Builder,
  at: { cx: number; cy: number; z0: number; z1: number; spread: number; kind: CrownKind },
  row: number,
  tint: Tint,
): void {
  const layer = CROWN_LAYER_BASE + CROWN_KINDS.indexOf(at.kind) * CROWN_ROWS + TILE_CROWN_ROW;
  const h = at.spread / 2;
  for (const [ax, ay] of [
    [1, 0],
    [0, 1],
  ] as const) {
    const p = (s: number, z: number) => [at.cx + s * h * ax, at.cy + s * h * ay, z];
    const [a, b, c, d] = [p(-1, at.z0), p(1, at.z0), p(1, at.z1), p(-1, at.z1)];
    const o = { row, layer, tint, shade: 1 };
    out.pictureTri(a, b, c, [0, 0, 1, 0, 1, 1], o);
    out.pictureTri(a, c, d, [0, 0, 1, 1, 0, 1], o);
  }
}

/** A ring's triangles, as index triples into it. */
const triangulate = (ring: readonly (readonly [number, number])[]): number[][] =>
  THREE.ShapeUtils.triangulateShape(
    ring.map((p) => new THREE.Vector2(p[0], p[1])),
    [],
  );

/** The shade of a wall turned `nx` across the sun's east: a little darker the more it turns. */
const wallShade = (nx: number) => 0.8 + 0.2 * Math.abs(nx);

/** One triangle of a building's shell, and whether it is a wall (the rest are roof). */
type Piece = { a: number[]; b: number[]; c: number[]; wall: boolean };

const isConvex = (ring: readonly (readonly [number, number])[]): boolean => {
  let sign = 0;
  for (let i = 0; i < ring.length; i++) {
    const [p, q, r] = [ring[i]!, ring[(i + 1) % ring.length]!, ring[(i + 2) % ring.length]!];
    const cross = (q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]);
    if (Math.abs(cross) < 1e-9) continue;
    if (sign && Math.sign(cross) !== sign) return false;
    sign = Math.sign(cross);
  }
  return true;
};

/**
 * A convex outline's shell without the roof builder: the rough town has eighteen thousand of them and each is
 * seen from far. A gable (a hip is drawn as one) is two planes meeting at a ridge along the look's direction, a shed
 * one plane; each plane is a fan of the outline's corners cut at the ridge. Walls follow the roof at each corner.
 */
export function quickShell(
  ring: readonly [number, number][],
  bottom: number,
  eave: number,
  top: number,
  form: RoofForm,
  ridgeDeg: number,
): Piece[] {
  // A pitched roof with no recorded top has its eave under the walls' base: the walls stand at least this tall.
  const lift = Math.max(0, bottom + 0.5 - eave);
  eave += lift;
  top += lift;
  const [s, c] = [Math.sin((ridgeDeg * Math.PI) / 180), Math.cos((ridgeDeg * Math.PI) / 180)];
  const across = (p: readonly [number, number]) => p[1] * s - p[0] * c;
  const vs = ring.map(across);
  const [low, high] = [Math.min(...vs), Math.max(...vs)];
  const mid = (low + high) / 2;
  const half = (high - low) / 2;
  const flat = form === "flat" || top - eave < 0.4 || half < 1;
  const height = (v: number) =>
    flat
      ? top
      : form === "shed"
        ? eave + (top - eave) * ((v - low) / (high - low))
        : eave + (top - eave) * (1 - Math.abs(v - mid) / half);
  // The outline with a corner added where an edge crosses the ridge, each corner with its height.
  const corners: { p: [number, number]; v: number; h: number }[] = [];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    corners.push({ p, v: vs[i]!, h: height(vs[i]!) });
    if (!flat && form !== "shed" && (vs[i]! - mid) * (vs[(i + 1) % ring.length]! - mid) < 0) {
      const t = (mid - vs[i]!) / (vs[(i + 1) % ring.length]! - vs[i]!);
      corners.push({ p: [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t], v: mid, h: top });
    }
  });
  const out: Piece[] = [];
  const at = (k: { p: [number, number]; h: number }) => [k.p[0], k.p[1], k.h];
  // Roof: a fan for each plane (one for a flat or shed roof, one each side of the ridge for a gable).
  const planes =
    flat || form === "shed"
      ? [corners]
      : [corners.filter((k) => k.v <= mid + 1e-9), corners.filter((k) => k.v >= mid - 1e-9)];
  for (const plane of planes)
    for (let k = 1; k + 1 < plane.length; k++)
      out.push({ a: at(plane[0]!), b: at(plane[k]!), c: at(plane[k + 1]!), wall: false });
  corners.forEach((k, i) => {
    const n = corners[(i + 1) % corners.length]!;
    const [b0, b1] = [
      [k.p[0], k.p[1], bottom],
      [n.p[0], n.p[1], bottom],
    ];
    out.push({ a: b0, b: b1, c: at(n), wall: true }, { a: b0, b: at(n), c: at(k), wall: true });
  });
  return out;
}

function building(
  out: Builder,
  f: FeatureRecord,
  ring: [number, number][],
  zrel: number,
  lod: number,
  row: number,
  look: Look,
): void {
  const area = Math.abs(areaOf(ring));
  const pitched = look.roof !== "flat";
  const rise = pitched ? roofRiseM(area) : 0;
  const bottom = zrel - f.skirt_cm / 100;
  // Street level stores the base and the storeys; the coarser levels store the middle of the roof.
  const eave = lod === 0 ? zrel + Math.max(1, f.facade.floors) * STOREY_M : zrel - rise / 2;
  const top = eave + rise;
  const pieces: Piece[] = [];
  if (lod === 2 && ring.length <= 8 && isConvex(ring))
    pieces.push(...quickShell(ring, bottom, eave, top, look.roof, look.ridge_deg));
  else {
    const solid = buildingSolid({
      ring,
      eave_m: Math.max(0.5, eave - bottom),
      top_m: Math.max(0.5, top - bottom),
      roof: ring.length > 16 ? "flat" : look.roof,
      ridge_bearing_deg: look.ridge_deg,
    });
    const v = solid.vertices;
    const at = (k: number): number[] => [
      v[k * 3]! * FOOT_M,
      v[k * 3 + 1]! * FOOT_M,
      bottom + v[k * 3 + 2]! * FOOT_M,
    ];
    for (let t = 0; t < solid.index.length; t += 3) {
      const [a, b, c] = [at(solid.index[t]!), at(solid.index[t + 1]!), at(solid.index[t + 2]!)];
      // A wall is vertical, so its footprint on the ground is a line.
      const cross = (b[0]! - a[0]!) * (c[1]! - a[1]!) - (b[1]! - a[1]!) * (c[0]! - a[0]!);
      pieces.push({ a, b, c, wall: Math.abs(cross) < 1e-6 });
    }
  }
  const wallTint = rgba(look.wall);
  const roofTint = rgba(look.roofColor);
  for (const { a, b, c, wall } of pieces) {
    if (wall) {
      const len = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!, c[0]! - a[0]!, c[1]! - a[1]!) || 1;
      const nx = Math.abs(b[1]! - a[1]!) + Math.abs(c[1]! - a[1]!);
      out.tri(a, b, c, {
        row,
        layer: PLAIN_LAYER,
        tint: wallTint,
        shade: wallShade(nx / len),
        textured: false,
      });
    } else out.tri(a, b, c, { row, layer: ROOF_LAYER, tint: roofTint, shade: 1, textured: true });
  }
}

/** A tree's crown cover (the diameter of the circle of its footprint's area, metres), and where its middle is. */
function crownOf(ring: readonly (readonly [number, number])[]): { cx: number; cy: number; spread: number } {
  return {
    cx: ring.reduce((n, p) => n + p[0], 0) / ring.length,
    cy: ring.reduce((n, p) => n + p[1], 0) / ring.length,
    spread: Math.max(0.5, 2 * Math.sqrt(Math.abs(areaOf(ring)) / Math.PI)),
  };
}

/** Trees of a coarse tile closer than this to one another are drawn as one stand: a far tree is a group, not a single. */
export const STAND_CELL_M = 24;
/** Tiles from this level on (400 m squares and the rough town) draw their trees as stands. */
export const STAND_FROM_LOD = 1;

/** One stand of trees: what the tile draws for all the trees that fall in one cell of `STAND_CELL_M`. */
interface Stand {
  /** The first tree of the cell, which draws the stand. */
  leader: number;
  /** The cover of every tree added up as an area, so the picture is as wide as the trees together. */
  areaM2: number;
  heightM: number;
  cx: number;
  cy: number;
  count: number;
}

/**
 * Tile trees grouped by the cell they stand in: trees in a coarse tile (`lod` from `STAND_FROM_LOD`) share one picture
 * for each cell; at street level every tree is its own. Indexed by feature.
 */
function standsOf(blob: DecodedBlob, pts: (i: number) => [number, number][]): Map<number, Stand> {
  const byCell = new Map<string, Stand>();
  const leaders = new Map<number, Stand>();
  blob.features.forEach((f, i) => {
    if (surfaceKindOf(f) !== "tree" || f.points_cm.length < 3) return;
    const c = crownOf(pts(i));
    const key = `${Math.floor(c.cx / STAND_CELL_M)},${Math.floor(c.cy / STAND_CELL_M)}`;
    const h = Math.max(2, f.facade.floors || 8);
    const at = byCell.get(key);
    if (!at) {
      const st = {
        leader: i,
        areaM2: Math.PI * (c.spread / 2) ** 2,
        heightM: h,
        cx: c.cx,
        cy: c.cy,
        count: 1,
      };
      byCell.set(key, st);
      leaders.set(i, st);
    } else {
      at.areaM2 += Math.PI * (c.spread / 2) ** 2;
      at.heightM = Math.max(at.heightM, h);
      at.cx += (c.cx - at.cx) / (at.count + 1);
      at.cy += (c.cy - at.cy) / (at.count + 1);
      at.count++;
    }
  });
  return leaders;
}

/**
 * A tree: two crossed pictures of a leafy crown (4 triangles), standing on the ground to its top. At a coarse level a
 * stand draws the pictures for every tree of its cell, and the others of the cell draw nothing.
 */
function tree(
  out: Builder,
  f: FeatureRecord,
  ring: [number, number][],
  zrel: number,
  lod: number,
  row: number,
  stand: Stand | null,
): void {
  const height = Math.max(2, f.facade.floors || 8);
  // Street level stores the ground under the tree, the coarser levels the top of it.
  const topZ = lod === 0 ? zrel + height : zrel;
  const own = crownOf(ring);
  const at = stand
    ? {
        ...own,
        cx: stand.cx,
        cy: stand.cy,
        spread: Math.min(Math.sqrt((4 * stand.areaM2) / Math.PI), STAND_CELL_M * 1.2),
      }
    : own;
  const h = stand ? Math.max(height, stand.heightM) : height;
  // The ground is under the leader itself; the stand rises from there to the tallest tree's top.
  const ground = topZ - height;
  crownCards(out, { ...at, z0: ground, z1: ground + h, kind: tileCrownKind(at.spread, h) }, row, CROWN);
}

/** Where the land is at a point, east and north in metres, as a height above sea level; null where there is none. */
export type LandAt = (e: number, n: number) => number | null;

/** A line with a point at least every `step` metres, its own points kept. */
function densify(line: [number, number][], step: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const [a, b] = [line[i]!, line[i + 1]!];
    const parts = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 0; k < parts; k++)
      out.push([a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts]);
  }
  if (line.length) out.push(line[line.length - 1]!);
  return out;
}

/** A strip of `width` metres along a line, mitred at the bends and laid at `z(point)`. */
function strip(
  out: Builder,
  line: [number, number][],
  width: number,
  z: (p: [number, number]) => number,
  row: number,
  tint: Tint,
): void {
  if (line.length < 2) return;
  const half = width / 2;
  const left: number[][] = [];
  const right: number[][] = [];
  for (let i = 0; i < line.length; i++) {
    const dir = (a: [number, number], b: [number, number]) => {
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(b[0] - a[0]) / l, (b[1] - a[1]) / l] as const;
    };
    const d0 = i > 0 ? dir(line[i - 1]!, line[i]!) : dir(line[0]!, line[1]!);
    const d1 = i < line.length - 1 ? dir(line[i]!, line[i + 1]!) : d0;
    // The bend's normal is the two segments' normals added, stretched so the edges stay `half` from the line.
    let [nx, ny] = [-(d0[1] + d1[1]), d0[0] + d1[0]];
    const l = Math.hypot(nx, ny) || 1;
    [nx, ny] = [nx / l, ny / l];
    const along = Math.max(0.5, nx * -d0[1] + ny * d0[0]);
    const k = half / along;
    const p = line[i]!;
    // Each edge takes the height of the land under it: a road across a slope is laid on it, not level across it.
    const a: [number, number] = [p[0] + nx * k, p[1] + ny * k];
    const b: [number, number] = [p[0] - nx * k, p[1] - ny * k];
    left.push([a[0], a[1], z(a)]);
    right.push([b[0], b[1], z(b)]);
  }
  const o = { row, layer: PLAIN_LAYER, tint, shade: 1, textured: false };
  for (let i = 0; i < line.length - 1; i++) {
    out.tri(left[i]!, right[i]!, right[i + 1]!, o);
    out.tri(left[i]!, right[i + 1]!, left[i + 1]!, o);
  }
}

/** The triangles of one decoded tile, in the tile's own frame (east, north, up metres from its origin). */
export function trianglesOf(blob: DecodedBlob, landAt?: LandAt): TileTriangles {
  const { header } = blob;
  const [ox, oy, oz] = header.origin_enu_f64;
  const out = new Builder();
  const parts: TilePart[] = [];
  const kinds: SurfaceKind[] = [];
  const versionOf: number[] = [];
  const rowOf = new Map<number, number>();
  blob.versions.forEach((v, i) => {
    if (!rowOf.has(v.geom_idx)) rowOf.set(v.geom_idx, i);
  });
  const ringOf = (i: number): [number, number][] =>
    blob.features[i]!.points_cm.map(([x, y]) => [x / 100 - ox, y / 100 - oy] as [number, number]);
  // At a coarse level trees are drawn as stands; `null` means every tree is its own.
  const stands = header.lod >= STAND_FROM_LOD ? standsOf(blob, ringOf) : null;
  blob.features.forEach((f: FeatureRecord, i) => {
    const row = rowOf.get(i) ?? 0;
    versionOf[i] = row;
    const kind = surfaceKindOf(f);
    if (kind === "line" || f.points_cm.length < (f.kind === "line" ? 2 : 3)) return;
    const pts = f.points_cm.map(([x, y]) => [x / 100 - ox, y / 100 - oy] as [number, number]);
    const zrel = f.base_z_offset_cm / 100;
    const first = out.count;
    if (kind === "road") {
      const bridge = (f.facade.flags & FLAG_GRADE_SEPARATED) !== 0;
      // A road lies on the land that is drawn under it, wherever that is known, and keeps its own height on a bridge.
      const onLand = !bridge && landAt !== undefined;
      strip(
        out,
        onLand ? densify(pts, ROAD_STEP_M) : pts,
        Math.max(1, f.facade.uv_cm / 100),
        (p) => (onLand ? (landAt(p[0] + ox, p[1] + oy) ?? zrel + oz) - oz : zrel) + ROAD_LIFT_M,
        row,
        bridge ? BRIDGE : ASPHALT,
      );
    } else {
      // Counter-clockwise from above, so walls face out and the roof faces up.
      const ring = areaOf(pts) < 0 ? [...pts].reverse() : pts;
      if (kind === "water") {
        const z = zrel + WATER_LIFT_M;
        const flat = triangulate(ring);
        const o = { row, layer: PLAIN_LAYER, tint: WATER, shade: 1, textured: false };
        for (const [a, b, c] of flat) out.tri([...ring[a!]!, z], [...ring[b!]!, z], [...ring[c!]!, z], o);
      } else if (kind === "tree") {
        // A tree of a stand that is not its first adds nothing: the first draws the whole stand.
        if (!stands) tree(out, f, ring, zrel, header.lod, row, null);
        else if (stands.has(i)) tree(out, f, ring, zrel, header.lod, row, stands.get(i)!);
      } else building(out, f, ring, zrel, header.lod, row, unpackLook(f.facade));
    }
    parts.push({ entity_id: f.entity_id, part_idx: f.part_idx, first, count: out.count - first, kind });
    kinds.push(kind);
  });
  return {
    tris: {
      position: new Float32Array(out.pos),
      uv: new Float32Array(out.uv),
      version: new Uint32Array(out.row),
      layer: new Uint32Array(out.layer),
      wall: new Uint32Array(out.wall),
      glass: new Uint8Array(out.count),
      shade: new Float32Array(out.shade),
    },
    parts,
    versionOf,
    tints: out.tints,
    tintOf: new Uint32Array(out.tint),
    kinds,
  };
}
