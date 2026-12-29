// Decoder for the locked binary chunk format v1. Returns the exact stored values: points come
// back as global centimetre integers (origin + stored offset * quantum), so round trips are exact.
import {
  assertUint,
  BINARY_MAGIC,
  type BinaryHeader,
  BinaryRangeError,
  type Cm,
  type DecodedBlob,
  ENGINE_VERSION,
  FEATURE_BYTES,
  type FeatureRecord,
  FORMAT_VERSION,
  HEADER_BYTES,
  INLINE_POINT_BYTES,
  type InspectSidecar,
  LINEAGE_ROW_BYTES,
  type LineageEdge,
  LOD_QUANTUM_CM,
  type Lod,
  OBB_BYTES,
  type ObbRecord,
  OVERFLOW_POINT_BYTES,
  PAST_ROW_BYTES,
  type PastRow,
  VERSION_ROW_BYTES,
  type VersionRow,
} from "@opentown/contracts";

export function decodeHeader(bytes: Uint8Array): BinaryHeader {
  if (bytes.length < HEADER_BYTES) throw new BinaryRangeError("blob is shorter than its header");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(
    bytes[0] as number,
    bytes[1] as number,
    bytes[2] as number,
    bytes[3] as number,
  );
  if (magic !== BINARY_MAGIC) throw new BinaryRangeError(`bad magic ${JSON.stringify(magic)}`);
  const version = dv.getUint16(4, true);
  if (version !== FORMAT_VERSION) throw new BinaryRangeError(`unsupported format_version ${version}`);
  const minEngine = dv.getUint16(6, true);
  if (minEngine > ENGINE_VERSION)
    throw new BinaryRangeError(`blob needs engine ${minEngine}, have ${ENGINE_VERSION}`);
  const lod = dv.getUint8(8);
  if (lod !== 0 && lod !== 1 && lod !== 2) throw new BinaryRangeError(`bad lod ${lod}`);
  const n = (i: number) => dv.getUint32(88 + i * 4, true);
  return {
    magic,
    format_version: version,
    min_engine_version: minEngine,
    lod: lod as Lod,
    skirt_cm: dv.getUint16(12, true),
    origin_enu_f64: [dv.getFloat64(16, true), dv.getFloat64(24, true), dv.getFloat64(32, true)],
    quantum_m: dv.getFloat32(40, true),
    base_z: dv.getFloat32(44, true),
    bounds: [
      dv.getFloat64(48, true),
      dv.getFloat64(56, true),
      dv.getFloat64(64, true),
      dv.getFloat64(72, true),
    ],
    chunk_id: dv.getUint32(80, true),
    superchunk_id: dv.getUint32(84, true),
    counts: {
      features: n(0),
      inline_points: n(1),
      overflow_points: n(2),
      versions: n(3),
      obbs: n(4),
      past: n(5),
      lineage: n(6),
    },
  };
}

export function decodeBinary(bytes: Uint8Array): DecodedBlob {
  const header = decodeHeader(bytes);
  const c = header.counts;
  const total =
    HEADER_BYTES +
    c.features * FEATURE_BYTES +
    c.inline_points * INLINE_POINT_BYTES +
    c.overflow_points * OVERFLOW_POINT_BYTES +
    c.versions * VERSION_ROW_BYTES +
    c.obbs * OBB_BYTES +
    c.past * PAST_ROW_BYTES +
    c.lineage * LINEAGE_ROW_BYTES;
  if (bytes.length !== total)
    throw new BinaryRangeError(`blob is ${bytes.length} bytes, header says ${total}`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const qcm = LOD_QUANTUM_CM[header.lod];
  const ocx = Math.round(header.origin_enu_f64[0] * 100);
  const ocy = Math.round(header.origin_enu_f64[1] * 100);

  const featStart = HEADER_BYTES;
  const inStart = featStart + c.features * FEATURE_BYTES;
  const ovStart = inStart + c.inline_points * INLINE_POINT_BYTES;
  const verStart = ovStart + c.overflow_points * OVERFLOW_POINT_BYTES;
  const obbStart = verStart + c.versions * VERSION_ROW_BYTES;
  const pastStart = obbStart + c.obbs * OBB_BYTES;
  const linStart = pastStart + c.past * PAST_ROW_BYTES;

  const features: FeatureRecord[] = [];
  for (let i = 0; i < c.features; i++) {
    const o = featStart + i * FEATURE_BYTES;
    const kindByte = dv.getUint8(o + 6);
    const overByte = dv.getUint8(o + 7);
    if (kindByte > 1) throw new BinaryRangeError(`feature ${i} has bad kind ${kindByte}`);
    if (overByte > 1) throw new BinaryRangeError(`feature ${i} has bad overflow flag ${overByte}`);
    const over = overByte === 1;
    const npts = dv.getUint32(o + 28, true);
    const first = dv.getUint32(o + 32, true);
    const poolCount = over ? c.overflow_points : c.inline_points;
    if (npts > poolCount || first > poolCount - npts)
      throw new BinaryRangeError(`feature ${i} points ${first}+${npts} exceed pool of ${poolCount}`);
    const pts: Cm[] = [];
    for (let k = 0; k < npts; k++) {
      const p = first + k;
      const x = over ? dv.getInt32(ovStart + p * 8, true) : dv.getInt16(inStart + p * 4, true);
      const y = over ? dv.getInt32(ovStart + p * 8 + 4, true) : dv.getInt16(inStart + p * 4 + 2, true);
      pts.push([ocx + x * qcm, ocy + y * qcm]);
    }
    features.push({
      entity_id: dv.getUint32(o, true),
      part_idx: dv.getUint16(o + 4, true),
      kind: kindByte === 0 ? "polygon" : "line",
      overflow: over,
      chunk_id: dv.getUint32(o + 8, true),
      superchunk_id: dv.getUint32(o + 12, true),
      base_z_offset_cm: dv.getInt16(o + 16, true),
      skirt_cm: dv.getUint16(o + 18, true),
      facade: {
        floors: dv.getUint8(o + 20),
        window_cols: dv.getUint8(o + 21),
        window_rows: dv.getUint8(o + 22),
        flags: dv.getUint8(o + 23),
        uv_cm: dv.getUint16(o + 24, true),
      },
      points_cm: pts,
    });
  }
  const versions: VersionRow[] = [];
  for (let i = 0; i < c.versions; i++) {
    const o = verStart + i * VERSION_ROW_BYTES;
    versions.push({
      geom_idx: dv.getUint32(o, true),
      born_seq: dv.getUint32(o + 4, true),
      died_seq: dv.getUint32(o + 8, true),
      wave_offset: dv.getUint16(o + 12, true),
      flags: dv.getUint16(o + 14, true),
    });
  }
  const obbs: ObbRecord[] = [];
  for (let i = 0; i < c.obbs; i++) {
    const o = obbStart + i * OBB_BYTES;
    obbs.push({
      feature_idx: dv.getUint32(o, true),
      cx_cm: ocx + dv.getInt16(o + 4, true) * qcm,
      cy_cm: ocy + dv.getInt16(o + 6, true) * qcm,
      hw_cm: dv.getUint16(o + 8, true) * qcm,
      hh_cm: dv.getUint16(o + 10, true) * qcm,
      angle_u16: dv.getUint16(o + 12, true),
    });
  }
  const past: PastRow[] = [];
  for (let i = 0; i < c.past; i++) {
    const o = pastStart + i * PAST_ROW_BYTES;
    past.push({
      entity_id: dv.getUint32(o, true),
      valid_from_min: dv.getUint32(o + 4, true),
      valid_from_max: dv.getUint32(o + 8, true),
      valid_to_min: dv.getUint32(o + 12, true),
      valid_to_max: dv.getUint32(o + 16, true),
    });
  }
  const lineage: LineageEdge[] = [];
  for (let i = 0; i < c.lineage; i++) {
    const o = linStart + i * LINEAGE_ROW_BYTES;
    lineage.push({
      from_entity: dv.getUint32(o, true),
      to_entity: dv.getUint32(o + 4, true),
      kind: dv.getUint16(o + 8, true),
    });
  }
  return { header, features, versions, obbs, past, lineage };
}

export function serializeInspect(sidecar: InspectSidecar): string {
  return JSON.stringify(sidecar);
}

export function parseInspect(text: string): InspectSidecar {
  const v = JSON.parse(text) as InspectSidecar | null;
  if (typeof v !== "object" || v === null || v.schema !== "inspect.v1" || !Array.isArray(v.entries))
    throw new BinaryRangeError("not an inspect.v1 sidecar");
  for (const e of v.entries) {
    if (typeof e !== "object" || e === null || typeof e._p !== "string")
      throw new BinaryRangeError("bad inspect entry");
    assertUint("inspect entity_id", e.entity_id, 32);
    assertUint("inspect part_idx", e.part_idx, 16);
  }
  return v;
}
