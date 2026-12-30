// Encoder for the locked binary chunk format v1. Pure: bytes in, bytes out. Every range check
// throws BinaryRangeError; nothing is clamped or wrapped.
import {
  assertInt,
  assertUint,
  BINARY_MAGIC,
  BinaryRangeError,
  type Cm,
  DEFAULT_FACADE,
  DEFAULT_SKIRT_CM,
  ELEVATION_MAX_M,
  ELEVATION_MIN_M,
  FEATURE_BYTES,
  type FeatureInput,
  FORMAT_VERSION,
  HEADER_BYTES,
  INLINE_POINT_BYTES,
  INT16_MAX,
  type InspectSidecar,
  LINEAGE_ROW_BYTES,
  LIVE_SEQ,
  type LineageEdge,
  LOD_QUANTUM_CM,
  LOD2_SIMPLIFY_M,
  type Lod,
  OBB_BYTES,
  OVERFLOW_POINT_BYTES,
  PAST_ROW_BYTES,
  type PastRow,
  superchunkIdOfChunkId,
  VERSION_ROW_BYTES,
  type VersionRow,
} from "@opentown/contracts";
import { ownerChunkOfPolygon, snapPoints } from "./clip";

export interface EncodeInput {
  lod: Lod;
  /** Blob origin in global ENU metres [e, n, base_z]; e and n must sit on the centimetre grid. */
  origin: [number, number, number];
  /** The blob's own chunk id (LOD 0) or superchunk id (LOD 1, 2). */
  chunk_id: number;
  superchunk_id?: number;
  min_engine_version?: number;
  skirt_cm?: number;
  features?: FeatureInput[];
  versions?: VersionRow[];
  /** LOD 2 only: also write an equal-area oriented bounding box per polygon. */
  obbs?: boolean;
  /** LOD 2 only: the footprints were already simplified together (shared edges kept), so do not simplify each again. */
  presimplified?: boolean;
  past?: PastRow[];
  lineage?: LineageEdge[];
}

/** Perpendicular distance from p to the line a-b. */
function lineDist(p: Cm, a: Cm, b: Cm): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  return Math.abs(dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / len;
}

function douglasPeucker(pts: Cm[], tol: number): Cm[] {
  if (pts.length < 3) return pts;
  const a = pts[0] as Cm;
  const b = pts[pts.length - 1] as Cm;
  let worst = -1;
  let at = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = lineDist(pts[i] as Cm, a, b);
    if (d > worst) {
      worst = d;
      at = i;
    }
  }
  if (worst <= tol) return [a, b];
  return [...douglasPeucker(pts.slice(0, at + 1), tol).slice(0, -1), ...douglasPeucker(pts.slice(at), tol)];
}

/** Simplify an open ring (no repeated closing vertex) to a tolerance in metres, keeping at least 3 points. */
export function simplifyRing(ring: Cm[], tolM: number = LOD2_SIMPLIFY_M): Cm[] {
  if (ring.length <= 3) return ring;
  const tol = tolM * 100;
  let far = 1;
  let best = -1;
  for (let i = 1; i < ring.length; i++) {
    const d = Math.hypot((ring[i] as Cm)[0] - (ring[0] as Cm)[0], (ring[i] as Cm)[1] - (ring[0] as Cm)[1]);
    if (d > best) {
      best = d;
      far = i;
    }
  }
  const first = douglasPeucker(ring.slice(0, far + 1), tol);
  const second = douglasPeucker([...ring.slice(far), ring[0] as Cm], tol);
  const out = [...first.slice(0, -1), ...second.slice(0, -1)];
  return out.length >= 3 ? out : ring;
}

export function ringAreaCm2(ring: Cm[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i] as Cm;
    const [x2, y2] = ring[(i + 1) % ring.length] as Cm;
    s += x1 * y2 - x2 * y1;
  }
  return Math.abs(s) / 2;
}

function hull(points: Cm[]): Cm[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: Cm, a: Cm, b: Cm) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Cm[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2] as Cm, lower[lower.length - 1] as Cm, q) <= 0)
      lower.pop();
    lower.push(q);
  }
  const upper: Cm[] = [];
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2] as Cm, upper[upper.length - 1] as Cm, q) <= 0)
      upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

export interface Obb {
  cx_cm: number;
  cy_cm: number;
  hw_cm: number;
  hh_cm: number;
  /** Radians in [0, pi). */
  angle: number;
}

/** Minimum-area oriented box, scaled about its centre so its area equals the footprint's area. */
export function equalAreaObb(ring: Cm[]): Obb {
  const h = hull(ring);
  let best: Obb | null = null;
  let bestArea = Infinity;
  for (let i = 0; i < h.length; i++) {
    const [x1, y1] = h[i] as Cm;
    const [x2, y2] = h[(i + 1) % h.length] as Cm;
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const c = Math.cos(-ang);
    const s = Math.sin(-ang);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const [x, y] of h) {
      const u = x * c - y * s;
      const v = x * s + y * c;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea) {
      bestArea = area;
      const mu = (minU + maxU) / 2;
      const mv = (minV + maxV) / 2;
      best = {
        cx_cm: mu * Math.cos(ang) - mv * Math.sin(ang),
        cy_cm: mu * Math.sin(ang) + mv * Math.cos(ang),
        hw_cm: (maxU - minU) / 2,
        hh_cm: (maxV - minV) / 2,
        angle: ((ang % Math.PI) + Math.PI) % Math.PI,
      };
    }
  }
  const ringArea = ringAreaCm2(ring);
  if (!best || bestArea === 0 || ringArea === 0)
    throw new BinaryRangeError("footprint is degenerate: no oriented box");
  const k = Math.sqrt(ringArea / bestArea);
  return { ...best, hw_cm: best.hw_cm * k, hh_cm: best.hh_cm * k };
}

/** Collapse repeated geometry: one pool row per distinct feature, plus version rows that point at it. */
export function buildHistory(
  states: (FeatureInput & { born_seq: number; died_seq?: number; wave_offset?: number; flags?: number })[],
): { features: FeatureInput[]; versions: VersionRow[] } {
  const pool = new Map<string, number>();
  const features: FeatureInput[] = [];
  const versions: VersionRow[] = [];
  for (const { born_seq, died_seq, wave_offset, flags, ...geom } of states) {
    const key = JSON.stringify({ ...geom, _p: undefined });
    let idx = pool.get(key);
    if (idx === undefined) {
      idx = features.length;
      pool.set(key, idx);
      features.push(geom);
    }
    versions.push({
      geom_idx: idx,
      born_seq,
      died_seq: died_seq ?? LIVE_SEQ,
      wave_offset: wave_offset ?? 0,
      flags: flags ?? 0,
    });
  }
  return { features, versions };
}

/** Split provenance out of features: the binary never sees `_p`; the sidecar carries it. */
export function stripInspect(features: FeatureInput[]): {
  features: FeatureInput[];
  inspect: InspectSidecar;
} {
  const inspect: InspectSidecar = { schema: "inspect.v1", entries: [] };
  const clean = features.map((f) => {
    const { _p, ...rest } = f;
    if (_p !== undefined) inspect.entries.push({ entity_id: f.entity_id, part_idx: f.part_idx ?? 0, _p });
    return rest;
  });
  return { features: clean, inspect };
}

function originCm(origin: [number, number, number]): Cm {
  const out: Cm = [0, 0];
  for (const i of [0, 1] as const) {
    const cm = Math.round((origin[i] as number) * 100);
    if (!Number.isFinite(cm) || Math.abs((origin[i] as number) * 100 - cm) > 1e-6) {
      throw new BinaryRangeError(`origin ${origin[i]} is not on the centimetre grid`);
    }
    out[i] = cm;
  }
  return out;
}

export function assertElevation(name: string, z: number): void {
  if (!Number.isFinite(z) || z < ELEVATION_MIN_M || z > ELEVATION_MAX_M) {
    throw new BinaryRangeError(`${name} ${z} m is outside ${ELEVATION_MIN_M}..${ELEVATION_MAX_M} m`);
  }
}

export function encodeBinary(input: EncodeInput): Uint8Array {
  const { lod } = input;
  const qcm = LOD_QUANTUM_CM[lod];
  const [ocx, ocy] = originCm(input.origin);
  assertElevation("base_z", input.origin[2]);
  const baseZ = Math.fround(input.origin[2]);
  const skirt = input.skirt_cm ?? DEFAULT_SKIRT_CM;
  assertUint("skirt_cm", skirt, 16);
  const minEngine = input.min_engine_version ?? 1;
  assertUint("min_engine_version", minEngine, 16);
  assertUint("chunk_id", input.chunk_id, 32);
  if (input.superchunk_id !== undefined) assertUint("superchunk_id", input.superchunk_id, 32);
  const superId = input.superchunk_id ?? (lod === 0 ? superchunkIdOfChunkId(input.chunk_id) : input.chunk_id);

  const feats = input.features ?? [];
  const inline: number[] = [];
  const overflow: number[] = [];
  const featureRows: number[][] = [];
  const obbRows: number[][] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  feats.forEach((f, idx) => {
    assertUint("entity_id", f.entity_id, 32);
    const part = f.part_idx ?? 0;
    assertUint("part_idx", part, 16);
    const rawPts = snapPoints(f.points);
    if (
      rawPts.length === 0 ||
      (f.kind === "polygon" && rawPts.length < 3) ||
      (f.kind === "line" && rawPts.length < 2)
    ) {
      throw new BinaryRangeError(`entity ${f.entity_id} has too few points`);
    }
    // The owner chunk is decided on the unsimplified ring so every LOD bakes the same chunk_id.
    let chunk: number;
    if (f.chunk_id !== undefined) {
      assertUint("chunk_id", f.chunk_id, 32);
      chunk = f.chunk_id;
    } else {
      chunk = ownerChunkOfPolygon(rawPts);
    }
    assertUint("chunk_id", chunk, 32);
    const pts = lod === 2 && f.kind === "polygon" && !input.presimplified ? simplifyRing(rawPts) : rawPts;
    const local = pts.map(([x, y]): Cm => [Math.round((x - ocx) / qcm), Math.round((y - ocy) / qcm)]);
    for (const [x, y] of local) {
      const gx = ocx + x * qcm;
      const gy = ocy + y * qcm;
      minX = Math.min(minX, gx);
      maxX = Math.max(maxX, gx);
      minY = Math.min(minY, gy);
      maxY = Math.max(maxY, gy);
    }
    const fits16 = local.every(([x, y]) => Math.abs(x) <= INT16_MAX && Math.abs(y) <= INT16_MAX);
    if (!fits16 && lod !== 0) {
      throw new BinaryRangeError(`entity ${f.entity_id} is outside int16 at LOD ${lod}`);
    }
    for (const [x, y] of local) {
      assertInt("local x", x, 32);
      assertInt("local y", y, 32);
    }
    const z = f.z ?? baseZ;
    assertElevation(`entity ${f.entity_id} z`, z);
    const dz = Math.round((z - baseZ) * 100);
    assertInt("base_z offset", dz, 16);
    const fa = { ...DEFAULT_FACADE, ...f.facade };
    assertUint("floors", fa.floors, 8);
    assertUint("window_cols", fa.window_cols, 8);
    assertUint("window_rows", fa.window_rows, 8);
    assertUint("facade flags", fa.flags, 8);
    assertUint("uv_cm", fa.uv_cm, 16);
    const fskirt = f.skirt_cm ?? skirt;
    assertUint("skirt_cm", fskirt, 16);
    const pool = fits16 ? inline : overflow;
    const start = pool.length / 2;
    for (const [x, y] of local) pool.push(x, y);
    featureRows.push([
      f.entity_id,
      part,
      f.kind === "polygon" ? 0 : 1,
      fits16 ? 0 : 1,
      chunk,
      superchunkIdOfChunkId(chunk),
      dz,
      fskirt,
      fa.floors,
      fa.window_cols,
      fa.window_rows,
      fa.flags,
      fa.uv_cm,
      pts.length,
      start,
    ]);
    if (input.obbs && lod === 2 && f.kind === "polygon") {
      const o = equalAreaObb(pts);
      const cx = Math.round((o.cx_cm - ocx) / qcm);
      const cy = Math.round((o.cy_cm - ocy) / qcm);
      const hw = Math.max(1, Math.round(o.hw_cm / qcm));
      const hh = Math.max(1, Math.round(o.hh_cm / qcm));
      assertInt("obb cx", cx, 16);
      assertInt("obb cy", cy, 16);
      assertUint("obb hw", hw, 16);
      assertUint("obb hh", hh, 16);
      obbRows.push([idx, cx, cy, hw, hh, Math.round((o.angle / Math.PI) * 65536) % 65536]);
    }
  });

  const versions = input.versions ?? [];
  for (const v of versions) {
    assertUint("geom_idx", v.geom_idx, 32);
    if (v.geom_idx >= feats.length) throw new BinaryRangeError(`geom_idx ${v.geom_idx} has no geometry row`);
    assertUint("born_seq", v.born_seq, 32);
    assertUint("died_seq", v.died_seq, 32);
    assertUint("wave_offset", v.wave_offset, 16);
    assertUint("version flags", v.flags, 16);
  }
  const past = input.past ?? [];
  for (const p of past) {
    assertUint("entity_id", p.entity_id, 32);
    for (const k of ["valid_from_min", "valid_from_max", "valid_to_min", "valid_to_max"] as const) {
      assertUint(k, p[k], 32);
    }
  }
  const lineage = input.lineage ?? [];
  for (const e of lineage) {
    assertUint("from_entity", e.from_entity, 32);
    assertUint("to_entity", e.to_entity, 32);
    assertUint("lineage kind", e.kind, 16);
  }

  const nIn = inline.length / 2;
  const nOv = overflow.length / 2;
  const total =
    HEADER_BYTES +
    featureRows.length * FEATURE_BYTES +
    nIn * INLINE_POINT_BYTES +
    nOv * OVERFLOW_POINT_BYTES +
    versions.length * VERSION_ROW_BYTES +
    obbRows.length * OBB_BYTES +
    past.length * PAST_ROW_BYTES +
    lineage.length * LINEAGE_ROW_BYTES;
  const buf = new Uint8Array(total);
  const dv = new DataView(buf.buffer);
  for (let i = 0; i < 4; i++) buf[i] = BINARY_MAGIC.charCodeAt(i);
  dv.setUint16(4, FORMAT_VERSION, true);
  dv.setUint16(6, minEngine, true);
  dv.setUint8(8, lod);
  dv.setUint16(12, skirt, true);
  dv.setFloat64(16, input.origin[0], true);
  dv.setFloat64(24, input.origin[1], true);
  dv.setFloat64(32, input.origin[2], true);
  dv.setFloat32(40, qcm / 100, true);
  dv.setFloat32(44, baseZ, true);
  const bounds = feats.length ? [minX / 100, minY / 100, maxX / 100, maxY / 100] : [0, 0, 0, 0];
  bounds.forEach((b, i) => {
    dv.setFloat64(48 + i * 8, b, true);
  });
  dv.setUint32(80, input.chunk_id, true);
  dv.setUint32(84, superId, true);
  const counts = [featureRows.length, nIn, nOv, versions.length, obbRows.length, past.length, lineage.length];
  counts.forEach((n, i) => {
    dv.setUint32(88 + i * 4, n, true);
  });

  let o = HEADER_BYTES;
  for (const r of featureRows) {
    dv.setUint32(o, r[0] as number, true);
    dv.setUint16(o + 4, r[1] as number, true);
    dv.setUint8(o + 6, r[2] as number);
    dv.setUint8(o + 7, r[3] as number);
    dv.setUint32(o + 8, r[4] as number, true);
    dv.setUint32(o + 12, r[5] as number, true);
    dv.setInt16(o + 16, r[6] as number, true);
    dv.setUint16(o + 18, r[7] as number, true);
    dv.setUint8(o + 20, r[8] as number);
    dv.setUint8(o + 21, r[9] as number);
    dv.setUint8(o + 22, r[10] as number);
    dv.setUint8(o + 23, r[11] as number);
    dv.setUint16(o + 24, r[12] as number, true);
    dv.setUint32(o + 28, r[13] as number, true);
    dv.setUint32(o + 32, r[14] as number, true);
    o += FEATURE_BYTES;
  }
  for (const v of inline) {
    dv.setInt16(o, v, true);
    o += 2;
  }
  for (const v of overflow) {
    dv.setInt32(o, v, true);
    o += 4;
  }
  for (const v of versions) {
    dv.setUint32(o, v.geom_idx, true);
    dv.setUint32(o + 4, v.born_seq, true);
    dv.setUint32(o + 8, v.died_seq, true);
    dv.setUint16(o + 12, v.wave_offset, true);
    dv.setUint16(o + 14, v.flags, true);
    o += VERSION_ROW_BYTES;
  }
  for (const r of obbRows) {
    dv.setUint32(o, r[0] as number, true);
    dv.setInt16(o + 4, r[1] as number, true);
    dv.setInt16(o + 6, r[2] as number, true);
    dv.setUint16(o + 8, r[3] as number, true);
    dv.setUint16(o + 10, r[4] as number, true);
    dv.setUint16(o + 12, r[5] as number, true);
    o += OBB_BYTES;
  }
  for (const p of past) {
    dv.setUint32(o, p.entity_id, true);
    dv.setUint32(o + 4, p.valid_from_min, true);
    dv.setUint32(o + 8, p.valid_from_max, true);
    dv.setUint32(o + 12, p.valid_to_min, true);
    dv.setUint32(o + 16, p.valid_to_max, true);
    o += PAST_ROW_BYTES;
  }
  for (const e of lineage) {
    dv.setUint32(o, e.from_entity, true);
    dv.setUint32(o + 4, e.to_entity, true);
    dv.setUint16(o + 8, e.kind, true);
    o += LINEAGE_ROW_BYTES;
  }
  return buf;
}

/** A Clock 2 `past` sidecar: the same container with no geometry, only interval rows and lineage. */
export function encodePastSidecar(
  base: Pick<EncodeInput, "lod" | "origin" | "chunk_id" | "superchunk_id">,
  past: PastRow[],
  lineage: LineageEdge[] = [],
): Uint8Array {
  return encodeBinary({ ...base, past, lineage });
}
