// The town LOD pyramid, compiled whole from the published features: LOD 0 one file per 200 m chunk, LOD 1 one
// file per 400 m square, LOD 2 one overview per 800 m superchunk. Pure: features in, blobs out. The whole town is
// recompiled every time (no chunk halo to drift), and the blobs are named by content, so what did not change is
// the same file as before.
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import {
  BinaryRangeError,
  CHUNK_CM,
  type ChunkGround,
  type Cm,
  chunkCenterCm,
  chunkIdOfCm,
  DEFAULT_SKIRT_CM,
  type Facade,
  type FeatureInput,
  FLAG_CANOPY,
  FLAG_GRADE_SEPARATED,
  FLAG_ROAD,
  FLAG_WATER,
  type LineageEdge,
  LOD1_SIMPLIFY_M,
  LOD2_SIMPLIFY_M,
  type Lod,
  type PastRow,
  packNodes,
  SUPERCHUNK_M,
  squareCenterCm,
  squareIdOfChunkId,
  superchunkCenterCm,
  superchunkIdOfChunkId,
  unpackCellId,
  type VersionRow,
} from "@opentown/contracts";
import { clipLineToChunks, clipPolygonToChunks, ownerChunkOfPolygon, snapPoints } from "../binary/clip";
import { serializeInspect } from "../binary/decode";
import {
  buildHistory,
  encodeBinary,
  encodePastSidecar,
  equalAreaObb,
  type Obb,
  ringAreaCm2,
  stripInspect,
} from "../binary/encode";
import { type HistoryState, statesForLod } from "./history";
import { canonical } from "./reuse";
import { drapeLine, type GroundAt, roadElevation } from "./roads";

export type PyramidClass = "building" | "road" | "line" | "canopy" | "water";

/** One geometry an entity held, in local ENU metres. */
export interface PyramidState extends HistoryState {
  /** Polygon rings (open or closed) or lines. */
  parts: [number, number][][];
  /** Ground elevation under it, absolute metres. */
  z: number;
  /** Mean roof elevation, absolute metres (buildings and canopy). */
  top?: number;
  /**
   * Road stretches past the town line: drawn as plain strips, never in LOD 0 (no walk is made over them). The overview
   * (LOD 2) joins them to `parts` where they meet, so the road is one line across the town line; below it they are
   * a file of their own per superchunk (role `far`), which the tile index keeps drawn while a square refines.
   */
  far?: [number, number][][];
}

export interface PyramidFeature {
  /** The entity's id. */
  id: string;
  cls: PyramidClass;
  states: PyramidState[];
  /** Provenance as text: it goes to the inspect file, never into a binary blob. */
  p?: string;
  facade?: Partial<Facade>;
  /** A road on a bridge or in a tunnel. */
  grade_separated?: boolean;
}

export interface PyramidInput {
  features: PyramidFeature[];
  /** The town origin's height; the blob origins sit at the finest ground under their features. */
  groundAt: GroundAt;
  /**
   * The release has ground heights: each superchunk then gets a coarse land file, and a building's foundation
   * reaches the lowest ground under its outline. `originH` is the datum the land's heights are written from.
   */
  land?: { originH: number; cellM?: number };
  /** A uint32 per entity, see `numericIds`. */
  ids: ReadonlyMap<string, number>;
  /** Where the era level changes: the epoch starts that LOD 1 and LOD 2 keep one state each of. */
  epochStarts: readonly number[];
  past?: { id: string; superchunk_id: number; valid_from: [number, number]; valid_to: [number, number] }[];
  lineage?: { from: string; to: string; kind: number }[];
}

export type BlobRole = "lod0" | "lod1" | "lod2" | "far" | "inspect" | "past" | "land";

export interface PyramidBlob {
  role: BlobRole;
  chunk_id: number;
  superchunk_id: number;
  bytes: Uint8Array;
  /** Every entity the blob names or draws. */
  entities: string[];
  /** [min z, max z] of what it draws, absolute metres. */
  z: [number, number];
  /** [west, south, east, north] of what it draws, local metres. */
  bounds: [number, number, number, number];
  /** Set on a rough file when reuse is on: the hash of what it is made from and the code that makes it. */
  reuse_key?: string;
}

/** Rough files made by an earlier publish, by `roughKeys`: a group whose key is found is not worked out again. */
export interface RoughReuse {
  /** The hash of the code that makes rough files. */
  code: string;
  found: ReadonlyMap<string, PyramidBlob>;
}

/** A footprint smaller than this, square metres, stays a clean box at LOD 2. */
export const SMALL_FOOTPRINT_M2 = 36;
/** The shortest side a box may have at LOD 2, metres: no slivers. */
export const MIN_BOX_SIDE_M = 2;
/** Parts of a draped road stay within this of their elevation, metres. */
export const LOD0_DRAPE_TOL_M = 0.1;
export const LOD2_DRAPE_TOL_M = 0.25;
/** Tree crowns are drawn as this many sided polygons, with this radius when nothing says. */
export const CANOPY_SIDES = 8;
/** The land of a superchunk is a grid of this many metres a cell (the engine reads it at any step it likes). */
export const LAND_CELL_M = 20;
/** A land height is a whole number of these, metres. */
export const LAND_UNIT_M = 0.05;
/** A foundation reaches this far below the lowest ground under a building, metres, so it never hovers. */
export const FOUNDATION_EMBED_M = 0.2;

/** A uint32 per key, from the key alone, so adding an entity never renumbers the others. Never 0. */
export function numericIds(keys: Iterable<string>): Map<string, number> {
  const out = new Map<string, number>();
  const used = new Set<number>();
  for (const key of [...new Set(keys)].sort()) {
    let n = hash32(key);
    while (n === 0 || used.has(n)) n = (n + 1) >>> 0;
    used.add(n);
    out.set(key, n);
  }
  return out;
}

function hash32(s: string): number {
  // FNV-1a, then a finalizer so near keys do not land near each other.
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

// ---------------------------------------------------------------------------------------------
// Shared-edge simplification
// ---------------------------------------------------------------------------------------------

const ptKey = (p: Cm) => `${p[0]},${p[1]}`;
const edgeKey = (a: Cm, b: Cm) => {
  const x = ptKey(a);
  const y = ptKey(b);
  return x < y ? `${x}|${y}` : `${y}|${x}`;
};

function signedArea(ring: readonly Cm[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

function distToChord(p: Cm, a: Cm, b: Cm): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  return Math.abs(dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / len;
}

const sideOfChord = (p: Cm, a: Cm, b: Cm) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

/**
 * Drop vertices of an open chain, ends kept, one at a time, always the one whose removal moves the line least,
 * while every dropped vertex stays within `tol` of the new line. `outward` is the sign of `sideOfChord` that
 * means "outside the building"; when `inwardOnly`, a vertex on that side may go (the line moves inward) but one
 * on the other side may not (the line would push out).
 */
function simplifyChain(chain: readonly Cm[], tol: number, inwardOnly: boolean, outward: 1 | -1): Cm[] {
  let kept = chain.map((_, i) => i);
  for (;;) {
    let bestAt = -1;
    let bestCost = Number.POSITIVE_INFINITY;
    for (let k = 1; k < kept.length - 1; k++) {
      const lo = kept[k - 1]!;
      const hi = kept[k + 1]!;
      const a = chain[lo]!;
      const b = chain[hi]!;
      let cost = 0;
      let ok = true;
      for (let j = lo + 1; j < hi; j++) {
        const p = chain[j]!;
        cost = Math.max(cost, distToChord(p, a, b));
        if (inwardOnly && sideOfChord(p, a, b) * outward < 0) {
          ok = false;
          break;
        }
      }
      if (ok && cost <= tol && cost < bestCost) {
        bestCost = cost;
        bestAt = k;
      }
    }
    if (bestAt < 0) break;
    kept = [...kept.slice(0, bestAt), ...kept.slice(bestAt + 1)];
  }
  return kept.map((i) => chain[i]!);
}

/**
 * Simplify building footprints together, so walls they share stay shared.
 *
 * The rings are cut into chains at the vertices where the set of buildings changes: a wall two buildings
 * share is one chain, simplified once and used by both, so touching rowhouses never open a crack or overlap.
 * A wall only one building has is simplified inward only: a vertex may go when the new line runs inside the
 * old one, never when it would push out, so a footprint never grows into the street. The cost is that area
 * can only shrink, by at most `tolM` along the exposed perimeter. Rings are open (no repeated first point).
 */
export function simplifySharedEdges(rings: readonly Cm[][], tolM: number): Cm[][] {
  const tol = tolM * 100;
  const vertexRings = new Map<string, number>();
  const edgeRings = new Map<string, number>();
  for (const ring of rings) {
    for (const p of new Set(ring.map(ptKey))) vertexRings.set(p, (vertexRings.get(p) ?? 0) + 1);
    for (const e of new Set(ring.map((p, i) => edgeKey(p, ring[(i + 1) % ring.length]!))))
      edgeRings.set(e, (edgeRings.get(e) ?? 0) + 1);
  }
  const memo = new Map<string, Cm[]>();
  return rings.map((ring) => {
    const n = ring.length;
    if (n <= 3) return [...ring];
    const mult = (i: number) => vertexRings.get(ptKey(ring[i]!))!;
    const edge = (i: number) => edgeRings.get(edgeKey(ring[i]!, ring[(i + 1) % n]!))!;
    let fixed = ring.map((_, i) => !(mult(i) === edge((i + n - 1) % n) && mult(i) === edge(i)));
    if (fixed.filter(Boolean).length < 2) {
      // A ring that touches nothing: pin its lowest vertex and the one farthest from it.
      let lo = 0;
      for (let i = 1; i < n; i++)
        if (ring[i]![0] < ring[lo]![0] || (ring[i]![0] === ring[lo]![0] && ring[i]![1] < ring[lo]![1]))
          lo = i;
      let far = lo === 0 ? 1 : 0;
      for (let i = 0; i < n; i++)
        if (
          Math.hypot(ring[i]![0] - ring[lo]![0], ring[i]![1] - ring[lo]![1]) >
          Math.hypot(ring[far]![0] - ring[lo]![0], ring[far]![1] - ring[lo]![1])
        )
          far = i;
      fixed = ring.map((_, i) => i === lo || i === far);
    }
    const outward: 1 | -1 = signedArea(ring) > 0 ? -1 : 1;
    const at = fixed.flatMap((f, i) => (f ? [i] : []));
    const out: Cm[] = [];
    for (let c = 0; c < at.length; c++) {
      const from = at[c]!;
      const to = at[(c + 1) % at.length]!;
      const chain: Cm[] = [];
      for (let i = from; ; i = (i + 1) % n) {
        chain.push(ring[i]!);
        if (i === to && chain.length > 1) break;
        if (chain.length > n + 1) break;
      }
      const shared = edge(from) > 1;
      let simple: Cm[];
      if (shared) {
        // Both buildings ask for the same answer: work in one canonical direction and turn it back if needed.
        const flip =
          `${ptKey(chain[0]!)}|${ptKey(chain[1]!)}` >
          `${ptKey(chain[chain.length - 1]!)}|${ptKey(chain[chain.length - 2]!)}`;
        const canon = flip ? [...chain].reverse() : chain;
        const key = canon.map(ptKey).join(";");
        let r = memo.get(key);
        if (!r) memo.set(key, (r = simplifyChain(canon, tol, false, 1)));
        simple = flip ? [...r].reverse() : r;
      } else simple = simplifyChain(chain, tol, true, outward);
      out.push(...simple.slice(0, -1));
    }
    return out.length >= 3 && ringAreaCm2(out) > 0 ? out : [...ring];
  });
}

/** The equal-area box of a footprint as a four-point ring, with no side shorter than `MIN_BOX_SIDE_M`. */
export function guardedBox(ring: readonly Cm[]): Cm[] {
  const min = (MIN_BOX_SIDE_M * 100) / 2;
  let o: Obb;
  try {
    o = equalAreaObb([...ring]);
  } catch (e) {
    if (!(e instanceof BinaryRangeError)) throw e;
    // An outline that rounds to nothing: a safe box at its centre.
    return safeBox(ring, min);
  }
  const area = 4 * o.hw_cm * o.hh_cm;
  let hw = o.hw_cm;
  let hh = o.hh_cm;
  if (area < (2 * min) ** 2) {
    // Under 4 m2 (a sliver under 200 cm2 included) the area cannot be kept: a small safe box of the minimum side.
    hw = min;
    hh = min;
  } else if (Math.min(hw, hh) < min) {
    // Keep the area: widen the short side to the minimum and shorten the long one to match.
    if (hw <= hh) {
      hw = min;
      hh = area / 4 / hw;
    } else {
      hh = min;
      hw = area / 4 / hh;
    }
  }
  const c = Math.cos(o.angle);
  const s = Math.sin(o.angle);
  return (
    [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const
  ).map(
    ([u, v]) =>
      [Math.round(o.cx_cm + u * hw * c - v * hh * s), Math.round(o.cy_cm + u * hw * s + v * hh * c)] as Cm,
  );
}

/** A minimum-side square at the middle of a ring's bounding box. */
function safeBox(ring: readonly Cm[], half: number): Cm[] {
  if (!ring.length) throw new BinaryRangeError("a box needs at least one point");
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const cx = Math.round((Math.min(...xs) + Math.max(...xs)) / 2);
  const cy = Math.round((Math.min(...ys) + Math.max(...ys)) / 2);
  return [
    [cx - half, cy - half],
    [cx + half, cy - half],
    [cx + half, cy + half],
    [cx - half, cy + half],
  ];
}

/**
 * LOD 2 footprints: small buildings become clean boxes of the same area, the rest are simplified together at
 * 1.5 m with shared walls kept. Order follows the input.
 */
export function lod2Footprints(rings: readonly Cm[][]): Cm[][] {
  const small = rings.map((r) => ringAreaCm2(r) / 10000 < SMALL_FOOTPRINT_M2);
  const big = simplifySharedEdges(
    rings.filter((_, i) => !small[i]),
    LOD2_SIMPLIFY_M,
  );
  let b = 0;
  return rings.map((r, i) => (small[i] ? guardedBox(r) : big[b++]!));
}

// ---------------------------------------------------------------------------------------------
// The compile
// ---------------------------------------------------------------------------------------------

interface Piece {
  fi: number;
  entity_id: number;
  part_idx: number;
  kind: "polygon" | "line";
  /** Global centimetres. */
  cm: Cm[];
  chunk: number;
  z: number;
  top: number | undefined;
  born_seq: number;
  died_seq: number | undefined;
  facade: Partial<Facade>;
  p: string | undefined;
  /** Held in this chunk only to collide with: its owner chunk is another. */
  foreign?: boolean;
  /** How far the walls reach below the feature's elevation, centimetres; unset takes the file's own skirt. */
  skirt_cm?: number;
}

const mToCm = (cm: Cm[]): [number, number][] => cm.map(([x, y]) => [x / 100, y / 100]);

function openRing(pts: Cm[]): Cm[] {
  const out: Cm[] = [];
  for (const p of pts)
    if (!out.length || out[out.length - 1]![0] !== p[0] || out[out.length - 1]![1] !== p[1]) out.push(p);
  if (out.length > 1 && out[0]![0] === out[out.length - 1]![0] && out[0]![1] === out[out.length - 1]![1])
    out.pop();
  return out;
}

const canopyFlag = (f: PyramidFeature, s: PyramidState): Partial<Facade> =>
  f.cls === "canopy"
    ? // A tree's height rides in `floors`, whole metres, at every level: a crown is drawn down from its top by it.
      { flags: FLAG_CANOPY, floors: Math.max(1, Math.min(255, Math.round((s.top ?? s.z) - s.z))) }
    : f.cls === "water"
      ? { flags: FLAG_WATER }
      : {};

/**
 * How far a building's walls reach below its elevation `z`, centimetres: down to the lowest ground under its
 * outline and a little past it, so on a slope a wall never stops above the ground it stands on.
 */
export function foundationSkirtCm(ring: readonly Cm[], z: number, groundAt: GroundAt): number {
  let lowest = z;
  for (const [x, y] of ring) lowest = Math.min(lowest, groundAt(x / 100, y / 100));
  return Math.min(65535, Math.max(1, Math.round((z - lowest + FOUNDATION_EMBED_M) * 100)));
}

/** Two ends this close, metres, are one place: the cut of a road at the town line and the stretch past it. */
export const JOIN_TOL_M = 0.05;

/**
 * The lines of a road with its stretches past the town line joined to them where their ends meet (within
 * `JOIN_TOL_M`), one line across the town line so its height and its strip run on with no step. The near line's own
 * points stay; a far line's first point that meets an end is dropped. Lines that meet nothing stay as they are.
 */
export function joinAtEnds(
  near: readonly [number, number][][],
  far: readonly [number, number][][],
): [number, number][][] {
  const same = (a: readonly [number, number], b: readonly [number, number]) =>
    Math.abs(a[0] - b[0]) <= JOIN_TOL_M && Math.abs(a[1] - b[1]) <= JOIN_TOL_M;
  // Each line with whether it has a near part: two plain near lines are never joined to each other.
  let lines = [
    ...near.map((l) => ({ pts: l.slice(), near: true })),
    ...far.map((l) => ({ pts: l.slice(), near: false })),
  ];
  for (let again = true; again; ) {
    again = false;
    outer: for (let i = 0; i < lines.length; i++)
      for (let j = 0; j < lines.length; j++) {
        const [a, b] = [lines[i]!, lines[j]!];
        if (i === j || b.near) continue;
        const [aEnd, bStart, bEnd] = [a.pts[a.pts.length - 1]!, b.pts[0]!, b.pts[b.pts.length - 1]!];
        let joined: [number, number][] | null = null;
        if (same(aEnd, bStart)) joined = [...a.pts, ...b.pts.slice(1)];
        else if (same(aEnd, bEnd)) joined = [...a.pts, ...b.pts.slice(0, -1).reverse()];
        else if (same(a.pts[0]!, bEnd)) joined = [...b.pts.slice(0, -1), ...a.pts];
        else if (same(a.pts[0]!, bStart)) joined = [...b.pts.slice(1).reverse(), ...a.pts];
        if (!joined) continue;
        lines = lines.filter((_, k) => k !== i && k !== j);
        lines.splice(Math.min(i, j), 0, { pts: joined, near: a.near });
        again = true;
        break outer;
      }
  }
  return lines.map((l) => l.pts);
}

/** A line with the corners that sit within `tolM` of the line between their neighbours taken out (Douglas-Peucker); its ends stay. */
export function simplifyLine(line: readonly [number, number][], tolM: number): [number, number][] {
  if (line.length <= 2) return line.slice();
  const keep = new Array<boolean>(line.length).fill(false);
  keep[0] = keep[line.length - 1] = true;
  const stack: [number, number][] = [[0, line.length - 1]];
  while (stack.length) {
    const [lo, hi] = stack.pop()!;
    const [a, b] = [line[lo]!, line[hi]!];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let far = -1;
    let farD = tolM;
    for (let k = lo + 1; k < hi; k++) {
      const p = line[k]!;
      const d =
        len === 0
          ? Math.hypot(p[0] - a[0], p[1] - a[1])
          : Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / len;
      if (d > farD) [far, farD] = [k, d];
    }
    if (far >= 0) {
      keep[far] = true;
      stack.push([lo, far], [far, hi]);
    }
  }
  return line.filter((_, k) => keep[k]);
}

/** Pieces of one state at LOD 0 or in whole: polygons keep their rings; lines are clipped to 200 m chunks. */
function piecesOf(
  fi: number,
  f: PyramidFeature,
  s: PyramidState,
  entityId: number,
  zAt: GroundAt | null,
  clip: boolean,
  drapeTol: number,
  /** LOD 2: the stretches past the town line are part of the road. */
  rough = false,
  /** The far file: only the stretches past the town line, no near part. */
  farOnly = false,
): Piece[] {
  const base = {
    fi,
    entity_id: entityId,
    born_seq: s.born_seq,
    died_seq: s.died_seq,
    facade: { ...f.facade, ...canopyFlag(f, s) },
    p: f.p,
  };
  const out: Piece[] = [];
  if (f.cls === "building" || f.cls === "canopy" || f.cls === "water") {
    s.parts.forEach((ring, idx) => {
      const cm = openRing(snapPoints(ring));
      if (cm.length < 3 || ringAreaCm2(cm) === 0) return;
      if (f.cls === "water") {
        // Land and water reach past any one chunk: each chunk gets its own cut, so every vertex stays near its
        // own superchunk at the coarse levels.
        for (const [chunk, piece] of clipPolygonToChunks(cm)) {
          if (ringAreaCm2(piece) === 0) continue;
          out.push({ ...base, part_idx: idx, kind: "polygon", cm: piece, chunk, z: s.z, top: s.top });
        }
        return;
      }
      out.push({
        ...base,
        part_idx: idx,
        kind: "polygon",
        cm,
        chunk: ownerChunkOfPolygon(cm),
        z: s.z,
        top: s.top,
        ...(f.cls === "building" && zAt ? { skirt_cm: foundationSkirtCm(cm, s.z, zAt) } : {}),
      });
    });
    return out;
  }
  const counter = new Map<number, number>();
  const lines = farOnly ? (s.far ?? []) : rough && s.far?.length ? joinAtEnds(s.parts, s.far) : s.parts;
  for (const line of lines) {
    const elevation = zAt ?? (() => s.z);
    const lineZ = zAt && f.cls === "road" ? roadElevation(line, zAt, f.grade_separated === true) : elevation;
    const clipped = clip
      ? clipLineToChunks(entityId, line)
      : new Map([[0, [{ entity_id: entityId, part_idx: 0, chunk_id: 0, points_cm: snapPoints(line) }]]]);
    for (const [chunk, parts] of [...clipped].sort((a, b) => a[0] - b[0])) {
      for (const part of parts) {
        const draped =
          f.cls === "road" && zAt
            ? drapeLine(part.points_cm, lineZ, drapeTol)
            : [{ points_cm: part.points_cm, z: s.z }];
        for (const d of draped) {
          const idx = counter.get(chunk) ?? 0;
          counter.set(chunk, idx + 1);
          out.push({
            ...base,
            facade: {
              ...base.facade,
              flags:
                (base.facade.flags ?? 0) |
                (f.cls === "road" ? FLAG_ROAD : 0) |
                (f.grade_separated ? FLAG_GRADE_SEPARATED : 0),
            },
            part_idx: idx,
            kind: "line",
            cm: d.points_cm,
            chunk: clip ? chunk : chunkIdOfCm(d.points_cm[0]![0], d.points_cm[0]![1]),
            z: d.z,
            top: undefined,
          });
        }
      }
    }
  }
  return out;
}

function inputOf(p: Piece, withP: boolean): FeatureInput & { born_seq: number; died_seq?: number } {
  return {
    entity_id: p.entity_id,
    part_idx: p.part_idx,
    kind: p.kind,
    points: mToCm(p.cm),
    z: p.z,
    chunk_id: p.chunk,
    facade: p.facade,
    ...(p.skirt_cm !== undefined ? { skirt_cm: p.skirt_cm } : {}),
    ...(withP && p.p !== undefined ? { _p: p.p } : {}),
    born_seq: p.born_seq,
    ...(p.died_seq !== undefined ? { died_seq: p.died_seq } : {}),
  };
}

const zRange = (ps: Piece[], useTop: boolean): [number, number] => {
  if (!ps.length) return [0, 0];
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const p of ps) {
    lo = Math.min(lo, p.z);
    hi = Math.max(hi, useTop ? (p.top ?? p.z) : p.z);
  }
  return [lo, hi];
};

const boundsOf = (ps: Piece[]): [number, number, number, number] => {
  let w = Number.POSITIVE_INFINITY;
  let s = Number.POSITIVE_INFINITY;
  let e = Number.NEGATIVE_INFINITY;
  let n = Number.NEGATIVE_INFINITY;
  for (const p of ps)
    for (const [x, y] of p.cm) {
      w = Math.min(w, x / 100);
      e = Math.max(e, x / 100);
      s = Math.min(s, y / 100);
      n = Math.max(n, y / 100);
    }
  return ps.length ? [w, s, e, n] : [0, 0, 0, 0];
};

function encodeLod(
  lod: Lod,
  chunkId: number,
  superId: number,
  origin: [number, number, number],
  pieces: Piece[],
  extra: { obbs?: boolean; presimplified?: boolean } = {},
  inspect?: Map<string, { entity_id: number; part_idx: number; _p: string; _id: string }>,
  idOf?: Map<number, string>,
): Uint8Array {
  const states = pieces.map((p) => inputOf(p, true));
  const { features, versions } = buildHistory(states);
  const clean = stripInspect(features);
  if (inspect)
    for (const e of clean.inspect.entries) {
      const k = `${e.entity_id}:${e.part_idx}`;
      if (!inspect.has(k)) inspect.set(k, { ...e, _id: idOf?.get(e.entity_id) ?? "" });
    }
  return encodeBinary({
    lod,
    origin,
    chunk_id: chunkId,
    superchunk_id: superId,
    skirt_cm: DEFAULT_SKIRT_CM,
    features: clean.features,
    versions: versions as VersionRow[],
    ...extra,
  });
}

const originFor = (center: Cm, z: number): [number, number, number] => [
  center[0] / 100,
  center[1] / 100,
  Math.fround(z),
];

/**
 * A superchunk's land: its ground on a coarse grid, in the ground file's own format, so the page can draw the
 * whole town's hills before any chunk of it has loaded. Heights are above `originH`.
 */
export function landOf(
  superchunkId: number,
  groundAt: GroundAt,
  land: { originH: number; cellM?: number },
): ChunkGround {
  const cell = land.cellM ?? LAND_CELL_M;
  const [sx, sy] = unpackCellId(superchunkId);
  const [e0, n0] = [sx * SUPERCHUNK_M, sy * SUPERCHUNK_M];
  const side = Math.round(SUPERCHUNK_M / cell) + 1;
  const v = new Int16Array(side * side);
  for (let j = 0; j < side; j++)
    for (let i = 0; i < side; i++) {
      const h = Math.round((groundAt(e0 + i * cell, n0 + j * cell) - land.originH) / LAND_UNIT_M);
      v[j * side + i] = Math.max(-32767, Math.min(32767, h));
    }
  return {
    v: 1,
    id: `land_${superchunkId}`,
    e0,
    n0,
    cell_m: cell,
    cols: side,
    rows: side,
    unit_m: LAND_UNIT_M,
    data: packNodes(v, side, side),
  };
}

interface RoughGroup {
  /** `far` is a superchunk's roads past the town line, drawn with the LOD 1 header at its centre. */
  lod: 1 | 2 | "far";
  key: number;
  pieces: Piece[];
  rk?: { code: string; key: string };
}

/**
 * The pieces each rough file is made from, for every superchunk: each feature is cut once and its
 * pieces dealt out by superchunk, in feature order, so a superchunk never walks every feature again.
 * Lists come out as a LOD 1 run of squares in order, then the LOD 2 file.
 */
const roughMemo = new WeakMap<PyramidInput, Map<number, RoughGroup[]>>();
function roughGroupsOf(input: PyramidInput): Map<number, RoughGroup[]> {
  const memo = roughMemo.get(input);
  if (memo) return memo;
  const bySc = new Map<1 | 2 | "far", Map<number, Map<number, Piece[]>>>([
    [1, new Map()],
    [2, new Map()],
    ["far", new Map()],
  ]);
  for (const lod of [1, 2, "far"] as const)
    input.features.forEach((f, fi) => {
      if (f.cls === "line") return;
      for (const s of statesForLod(lod === "far" ? 1 : lod, f.states, input.epochStarts)) {
        if (lod === "far" && !s.far?.length) continue;
        for (const p of piecesOf(
          fi,
          f,
          s,
          input.ids.get(f.id) ?? missingId(f.id),
          input.groundAt,
          true,
          LOD2_DRAPE_TOL_M,
          lod === 2,
          lod === "far",
        )) {
          const sc = superchunkIdOfChunkId(p.chunk);
          const key = lod === 1 ? squareIdOfChunkId(p.chunk) : sc;
          // The rough town's tree is a simple crown: every other corner of a many-cornered one, at least three left.
          const piece =
            lod === 2 && f.cls === "canopy" && p.cm.length >= 6
              ? { ...p, cm: p.cm.filter((_, i) => i % 2 === 0) }
              : p;
          const scMap = bySc.get(lod)!;
          let squares = scMap.get(sc);
          if (!squares) scMap.set(sc, (squares = new Map()));
          const list = squares.get(key);
          if (list) list.push(piece);
          else squares.set(key, [piece]);
        }
      }
    });
  const out = new Map<number, RoughGroup[]>();
  for (const sc of new Set([...bySc.get(1)!.keys(), ...bySc.get(2)!.keys(), ...bySc.get("far")!.keys()])) {
    const groups: RoughGroup[] = [];
    for (const lod of [1, 2, "far"] as const)
      for (const [key, pieces] of [...(bySc.get(lod)!.get(sc) ?? [])].sort((a, b) => a[0] - b[0]))
        groups.push({ lod, key, pieces });
    out.set(sc, groups);
  }
  roughMemo.set(input, out);
  return out;
}

const missingId = (id: string): never => {
  throw new Error(`entity ${id} has no numeric id`);
};

/**
 * A rough file's reuse key: what it is made from (its pieces, as cut and draped, and which file it is) and the code
 * that makes it. The feature's place in the list is left out: it decides nothing in the file.
 */
function roughKeyOf(g: RoughGroup, code: string): string {
  if (g.rk?.code === code) return g.rk.key;
  const h = createHash("sha256").update(code).update(`${g.lod}:${g.key}:`);
  for (const p of g.pieces) h.update(canonical({ ...p, fi: 0 }));
  const key = h.digest("hex");
  g.rk = { code, key };
  return key;
}

/** The reuse key of every rough file the town's pyramid holds, for a caller to look up before compiling. */
export function roughKeys(input: PyramidInput, code: string): string[] {
  return [...roughGroupsOf(input).values()].flat().map((g) => roughKeyOf(g, code));
}

/** Compile every blob of the town. Pure and deterministic: the same features give the same bytes. */
export function compilePyramid(input: PyramidInput, reuse?: RoughReuse): PyramidBlob[] {
  const idOf = new Map<number, string>();
  for (const [k, v] of input.ids) idOf.set(v, k);
  const numeric = (id: string) => {
    const n = input.ids.get(id);
    if (n === undefined) throw new Error(`entity ${id} has no numeric id`);
    return n;
  };

  // LOD 0: every state of every feature, owned by one chunk, and carried by each other chunk its box overlaps.
  const lod0 = new Map<number, Piece[]>();
  const add = (map: Map<number, Piece[]>, chunk: number, p: Piece) => {
    const list = map.get(chunk);
    if (list) list.push(p);
    else map.set(chunk, [p]);
  };
  input.features.forEach((f, fi) => {
    for (const s of statesForLod(0, f.states, input.epochStarts))
      for (const p of piecesOf(fi, f, s, numeric(f.id), input.groundAt, true, LOD0_DRAPE_TOL_M)) {
        add(lod0, p.chunk, p);
        if (p.kind !== "polygon" || f.cls !== "building") continue;
        // Collision never goes by the centre alone: every chunk the footprint's box reaches knows the building.
        const xs = p.cm.map((c) => c[0]);
        const ys = p.cm.map((c) => c[1]);
        const [cx0, cx1] = [
          Math.floor((Math.min(...xs) - 1) / CHUNK_CM),
          Math.floor(Math.max(...xs) / CHUNK_CM),
        ];
        const [cy0, cy1] = [
          Math.floor((Math.min(...ys) - 1) / CHUNK_CM),
          Math.floor(Math.max(...ys) / CHUNK_CM),
        ];
        for (let cx = cx0; cx <= cx1; cx++)
          for (let cy = cy0; cy <= cy1; cy++) {
            const id = chunkIdOfCm(cx * CHUNK_CM, cy * CHUNK_CM);
            if (id !== p.chunk) add(lod0, id, { ...p, foreign: true });
          }
      }
  });

  const blobs: PyramidBlob[] = [];
  const bySuper = new Map<number, number[]>();
  const inspectOf = new Map<
    number,
    Map<string, { entity_id: number; part_idx: number; _p: string; _id: string }>
  >();
  const entitiesOf = (ps: Piece[]) => [...new Set(ps.map((p) => idOf.get(p.entity_id)!))].sort();
  for (const chunk of [...lod0.keys()].sort((a, b) => a - b)) {
    const pieces = lod0.get(chunk)!;
    const sc = superchunkIdOfChunkId(chunk);
    const list = bySuper.get(sc) ?? [];
    list.push(chunk);
    bySuper.set(sc, list);
    let ins = inspectOf.get(sc);
    if (!ins) inspectOf.set(sc, (ins = new Map()));
    const z = zRange(pieces, true);
    blobs.push({
      role: "lod0",
      chunk_id: chunk,
      superchunk_id: sc,
      bytes: encodeLod(0, chunk, sc, originFor(chunkCenterCm(chunk), z[0]), pieces, {}, ins, idOf),
      entities: entitiesOf(pieces),
      z,
      bounds: boundsOf(pieces),
    });
  }

  // LOD 1 (per 400 m square) and LOD 2 (per superchunk) are made from the features whose owner chunk is in it.
  const supers = new Set<number>([...bySuper.keys()]);
  for (const s of input.past ?? []) supers.add(s.superchunk_id);
  const rough = roughGroupsOf(input);
  /** Shared-edge simplification, one group per interval, so a building's past outline is never fused with its present one. */
  const simplifyGroups = (pieces: Piece[], fn: (rings: Cm[][]) => Cm[][]): Piece[] => {
    const polys = pieces.filter(
      (p) => p.kind === "polygon" && ((p.facade.flags ?? 0) & (FLAG_CANOPY | FLAG_WATER)) === 0,
    );
    const groups = new Map<string, Piece[]>();
    for (const p of polys) {
      const k = `${p.born_seq}:${p.died_seq ?? ""}`;
      const g = groups.get(k);
      if (g) g.push(p);
      else groups.set(k, [p]);
    }
    const swap = new Map<Piece, Piece>();
    for (const g of groups.values()) {
      const rings = fn(g.map((p) => p.cm));
      for (const [i, p] of g.entries()) swap.set(p, { ...p, cm: rings[i]! });
    }
    return pieces.map((p) => swap.get(p) ?? p);
  };
  for (const sc of [...supers].sort((a, b) => a - b)) {
    const centre = superchunkCenterCm(sc);
    for (const g of rough.get(sc) ?? []) {
      const { lod, key } = g;
      // LOD 1 is one file per 400 m square (named by its south-west chunk), LOD 2 one for the whole superchunk.
      const rk = reuse ? roughKeyOf(g, reuse.code) : undefined;
      const found = rk ? reuse!.found.get(rk) : undefined;
      if (found) {
        blobs.push({ ...found, reuse_key: rk });
        continue;
      }
      const pieces = simplifyGroups(
        g.pieces,
        lod === 1 ? (r) => simplifySharedEdges(r, LOD1_SIMPLIFY_M) : lod2Footprints,
      );
      const z = zRange(pieces, true);
      blobs.push({
        role: lod === 1 ? "lod1" : lod === 2 ? "lod2" : "far",
        chunk_id: key,
        superchunk_id: sc,
        // The blob's ground is its lowest base; each feature's elevation is its roof, a foundation skirt below.
        bytes: encodeLod(
          lod === 2 ? 2 : 1,
          key,
          sc,
          originFor(lod === 1 ? squareCenterCm(key) : centre, zRange(pieces, false)[0]),
          pieces.map((p) => ({
            ...p,
            z: p.top ?? p.z,
            // The walls reach from the roof down to the foundation: the skirt is measured from the elevation drawn.
            ...(p.skirt_cm !== undefined
              ? {
                  skirt_cm: Math.min(
                    65535,
                    Math.max(1, p.skirt_cm + Math.round(((p.top ?? p.z) - p.z) * 100)),
                  ),
                }
              : {}),
          })),
          lod === 2 ? { obbs: true, presimplified: true } : {},
        ),
        entities: entitiesOf(pieces),
        z,
        bounds: boundsOf(pieces),
        ...(rk ? { reuse_key: rk } : {}),
      });
    }
    if (input.land) {
      blobs.push({
        role: "land",
        chunk_id: sc,
        superchunk_id: sc,
        bytes: new TextEncoder().encode(JSON.stringify(landOf(sc, input.groundAt, input.land))),
        entities: [],
        z: [0, 0],
        bounds: [0, 0, 0, 0],
      });
    }
    const ins = inspectOf.get(sc);
    if (ins?.size) {
      const sidecar = {
        schema: "inspect.v1" as const,
        entries: [...ins.values()].sort((a, b) => a.entity_id - b.entity_id || a.part_idx - b.part_idx),
      };
      blobs.push({
        role: "inspect",
        chunk_id: sc,
        superchunk_id: sc,
        bytes: new TextEncoder().encode(serializeInspect(sidecar)),
        entities: [...new Set(sidecar.entries.map((e) => e._id))].sort(),
        z: [0, 0],
        bounds: [0, 0, 0, 0],
      });
    }
    const past = (input.past ?? []).filter((p) => p.superchunk_id === sc);
    if (past.length) {
      const rows: PastRow[] = past
        .map((p) => ({
          entity_id: numeric(p.id),
          valid_from_min: p.valid_from[0],
          valid_from_max: p.valid_from[1],
          valid_to_min: p.valid_to[0],
          valid_to_max: p.valid_to[1],
        }))
        .sort((a, b) => a.entity_id - b.entity_id);
      const here = new Set(past.map((p) => p.id));
      const edges: LineageEdge[] = (input.lineage ?? [])
        .filter((l) => here.has(l.from))
        .map((l) => ({ from_entity: numeric(l.from), to_entity: numeric(l.to), kind: l.kind }))
        .sort((a, b) => a.from_entity - b.from_entity || a.to_entity - b.to_entity || a.kind - b.kind);
      const named = new Set<string>([
        ...here,
        ...(input.lineage ?? []).filter((l) => here.has(l.from)).map((l) => l.to),
      ]);
      blobs.push({
        role: "past",
        chunk_id: sc,
        superchunk_id: sc,
        bytes: encodePastSidecar(
          { lod: 1, origin: originFor(centre, 0), chunk_id: sc, superchunk_id: sc },
          rows,
          edges,
        ),
        entities: [...named].sort(),
        z: [0, 0],
        bounds: [0, 0, 0, 0],
      });
    }
  }
  return blobs;
}

/** What the rough (LOD 2) files weigh: raw, and gzipped as a server sends them. The target is about 0.6 MB compressed for a whole town. */
export function roughFileSize(blobs: readonly PyramidBlob[]): {
  files: number;
  bytes: number;
  gzipBytes: number;
} {
  const rough = blobs.filter((b) => b.role === "lod2");
  return {
    files: rough.length,
    bytes: rough.reduce((n, b) => n + b.bytes.length, 0),
    gzipBytes: rough.reduce((n, b) => n + gzipSync(b.bytes).length, 0),
  };
}
