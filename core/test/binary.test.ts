import { expect, test } from "bun:test";
import {
  BinaryRangeError,
  CHUNK_CM,
  type Cm,
  chunkCenterCm,
  chunkIdOfCm,
  type FeatureInput,
  HEADER_BYTES,
  LIVE_SEQ,
  packCellId,
  slotOfChunkId,
  snapCm,
  superchunkCenterCm,
  superchunkIdOfChunkId,
} from "@opentown/contracts";
import {
  buildHistory,
  chunkRange,
  clipLineToChunks,
  decodeBinary,
  encodeBinary,
  encodePastSidecar,
  equalAreaObb,
  fullRange,
  packBundle,
  parseInspect,
  readBundleDirectory,
  ringAreaCm2,
  serializeInspect,
  simplifyRing,
  sliceChunk,
  stripInspect,
} from "../src/binary";

const chunk = packCellId(3, -2);
const [ccx, ccy] = chunkCenterCm(chunk);
const origin = (cx: number, cy: number, z = 12.5): [number, number, number] => [cx / 100, cy / 100, z];
const box = (e: number, n: number, w: number, h: number): [number, number][] => [
  [e, n],
  [e + w, n],
  [e + w, n + h],
  [e, n + h],
];
const snapped = (pts: [number, number][]): Cm[] => pts.map(([e, n]) => [snapCm(e), snapCm(n)]);

test("LOD 0 round-trips exactly, with facade, elevation and skirt", () => {
  const features: FeatureInput[] = [
    {
      entity_id: 70000,
      kind: "polygon",
      points: box(ccx / 100 + 3.337, ccy / 100 - 8.123, 10.01, 7.77),
      z: 14.25,
      facade: { floors: 3, window_cols: 5, window_rows: 3, flags: 0x81, uv_cm: 50 },
    },
    {
      entity_id: 5,
      part_idx: 2,
      kind: "line",
      points: [
        [ccx / 100 - 90.55, ccy / 100],
        [ccx / 100 + 90.55, ccy / 100 + 1],
      ],
    },
  ];
  const bytes = encodeBinary({ lod: 0, origin: origin(ccx, ccy), chunk_id: chunk, features });
  const d = decodeBinary(bytes);
  expect(d.header.lod).toBe(0);
  expect(d.header.format_version).toBe(1);
  expect(d.header.quantum_m).toBe(Math.fround(0.01));
  expect(d.header.base_z).toBe(12.5);
  expect(d.header.origin_enu_f64).toEqual([ccx / 100, ccy / 100, 12.5]);
  expect(d.header.skirt_cm).toBe(300);
  expect(d.header.chunk_id).toBe(chunk);
  expect(d.header.superchunk_id).toBe(superchunkIdOfChunkId(chunk));
  expect(d.features.map((f) => f.points_cm)).toEqual(features.map((f) => snapped(f.points)));
  expect(d.features[0]?.base_z_offset_cm).toBe(175);
  expect(d.features[0]?.facade).toEqual({
    floors: 3,
    window_cols: 5,
    window_rows: 3,
    flags: 0x81,
    uv_cm: 50,
  });
  expect(d.features[0]?.chunk_id).toBe(chunk);
  expect(d.features[1]?.part_idx).toBe(2);
  expect(d.features[1]?.kind).toBe("line");
  const b = d.header.bounds;
  expect(b[0]).toBeLessThan(b[2]);
  expect(encodeBinary({ lod: 0, origin: origin(ccx, ccy), chunk_id: chunk, features })).toEqual(bytes);
});

test("LOD 1 uses 5 cm steps over a superchunk and bakes chunk and superchunk ids", () => {
  const sid = superchunkIdOfChunkId(chunk);
  const [scx, scy] = superchunkCenterCm(sid);
  const e = scx / 100 + 300;
  const n = scy / 100 - 300;
  const c = chunkIdOfCm(snapCm(e), snapCm(n));
  const f: FeatureInput = { entity_id: 9, kind: "polygon", points: box(e, n, 12, 9), z: 3 };
  const d = decodeBinary(encodeBinary({ lod: 1, origin: origin(scx, scy), chunk_id: sid, features: [f] }));
  expect(d.header.quantum_m).toBe(Math.fround(0.05));
  const got = d.features[0];
  expect(got?.chunk_id).toBe(c);
  expect(got?.superchunk_id).toBe(sid);
  // every point lands on the 5 cm grid, within half a step of the input
  got?.points_cm.forEach(([x, y], i) => {
    const [ix, iy] = snapped(f.points)[i] as Cm;
    expect(Math.abs(x - ix)).toBeLessThanOrEqual(3);
    expect(Math.abs(y - iy)).toBeLessThanOrEqual(3);
    expect((x - Math.round(scx)) % 5).toBe(0);
  });
  // beyond +/-1638 m of the superchunk centre throws instead of overflowing
  const far: FeatureInput = {
    entity_id: 1,
    kind: "line",
    points: [
      [scx / 100 + 1700, scy / 100],
      [scx / 100 + 1701, scy / 100],
    ],
  };
  expect(() => encodeBinary({ lod: 1, origin: origin(scx, scy), chunk_id: sid, features: [far] })).toThrow(
    BinaryRangeError,
  );
});

test("LOD 2 stores 1.5 m simplified footprints and equal-area OBBs", () => {
  const sid = superchunkIdOfChunkId(chunk);
  const [scx, scy] = superchunkCenterCm(sid);
  const e = scx / 100 + 100;
  const n = scy / 100 + 100;
  // a 20 x 10 m footprint with a 0.5 m notch that simplification removes
  const ring: [number, number][] = [
    [e, n],
    [e + 10, n + 0.3],
    [e + 20, n],
    [e + 20, n + 10],
    [e, n + 10],
  ];
  const input = {
    lod: 2 as const,
    origin: origin(scx, scy),
    chunk_id: sid,
    features: [{ entity_id: 4, kind: "polygon" as const, points: ring }],
    obbs: true,
  };
  const bytes = encodeBinary(input);
  const d = decodeBinary(bytes);
  const expected = simplifyRing(snapped(ring));
  expect(expected.length).toBe(4);
  // decoded points are the simplified, snapped ring moved onto the 5 cm grid (within 2.5 cm per axis)
  d.features[0]?.points_cm.forEach(([x, y], i) => {
    expect(Math.abs(x - (expected[i] as Cm)[0])).toBeLessThanOrEqual(3);
    expect(Math.abs(y - (expected[i] as Cm)[1])).toBeLessThanOrEqual(3);
  });
  expect(d.features[0]?.points_cm.length).toBe(4);
  expect(d.obbs.length).toBe(1);
  const o = d.obbs[0];
  expect(o?.feature_idx).toBe(0);
  const area = 4 * (o?.hw_cm ?? 0) * (o?.hh_cm ?? 0);
  const want = ringAreaCm2(expected);
  expect(Math.abs(area - want) / want).toBeLessThan(0.01);
  expect(encodeBinary(input)).toEqual(bytes);
});

test("equal-area OBB of a rotated rectangle matches its area and angle", () => {
  const a = Math.PI / 6;
  const corners: Cm[] = [
    [0, 0],
    [2000, 0],
    [2000, 1000],
    [0, 1000],
  ];
  const pts: Cm[] = corners.map(([x, y]) => [
    Math.round(x * Math.cos(a) - y * Math.sin(a)),
    Math.round(x * Math.sin(a) + y * Math.cos(a)),
  ]);
  const o = equalAreaObb(pts);
  expect(Math.abs(4 * o.hw_cm * o.hh_cm - 2000 * 1000) / 2e6).toBeLessThan(0.01);
  expect(Math.abs(o.angle - a) < 0.01 || Math.abs(o.angle - (a + Math.PI / 2)) < 0.01).toBe(true);
});

test("interval history: deduplicated geometry pool, uint32 seqs above 65535, live sentinel", () => {
  const f = { entity_id: 8, kind: "polygon" as const, points: box(ccx / 100, ccy / 100, 8, 8) };
  const { features, versions } = buildHistory([
    { ...f, born_seq: 70000, died_seq: 4_000_000_000, wave_offset: 65535, flags: 0xabcd },
    { ...f, born_seq: 4_000_000_001, wave_offset: 7 },
    { ...f, points: box(ccx / 100, ccy / 100, 9, 9), born_seq: 1 },
  ]);
  expect(features.length).toBe(2);
  expect(versions.map((v) => v.geom_idx)).toEqual([0, 0, 1]);
  for (const lod of [0, 1, 2] as const) {
    const o = lod === 0 ? origin(ccx, ccy) : origin(...superchunkCenterCm(superchunkIdOfChunkId(chunk)));
    const id = lod === 0 ? chunk : superchunkIdOfChunkId(chunk);
    const d = decodeBinary(encodeBinary({ lod, origin: o, chunk_id: id, features, versions }));
    expect(d.versions).toEqual(versions);
    expect(d.versions[0]?.born_seq).toBe(70000);
    expect(d.versions[1]?.died_seq).toBe(LIVE_SEQ);
  }
  expect(() =>
    encodeBinary({
      lod: 0,
      origin: origin(ccx, ccy),
      chunk_id: chunk,
      features,
      versions: [{ geom_idx: 0, born_seq: 2 ** 32, died_seq: LIVE_SEQ, wave_offset: 0, flags: 0 }],
    }),
  ).toThrow(BinaryRangeError);
  expect(() =>
    encodeBinary({
      lod: 0,
      origin: origin(ccx, ccy),
      chunk_id: chunk,
      features,
      versions: [{ geom_idx: 0, born_seq: 1, died_seq: LIVE_SEQ, wave_offset: 65536, flags: 0 }],
    }),
  ).toThrow(BinaryRangeError);
});

test("Clock 2 past sidecar carries interval bounds and lineage edges", () => {
  const past = [
    {
      entity_id: 1,
      valid_from_min: 70000,
      valid_from_max: 80000,
      valid_to_min: 90000,
      valid_to_max: LIVE_SEQ,
    },
    { entity_id: 2, valid_from_min: 0, valid_from_max: 1, valid_to_min: 2, valid_to_max: 3 },
  ];
  const lineage = [
    { from_entity: 1, to_entity: 2, kind: 3 },
    { from_entity: 2, to_entity: 4_000_000_000, kind: 65535 },
  ];
  const d = decodeBinary(
    encodePastSidecar({ lod: 0, origin: origin(ccx, ccy), chunk_id: chunk }, past, lineage),
  );
  expect(d.past).toEqual(past);
  expect(d.lineage).toEqual(lineage);
  expect(d.features).toEqual([]);
});

test("inspect sidecar strips provenance out of the binary", () => {
  const secret = "provenance-zzqx-record-17";
  const feats: FeatureInput[] = [
    { entity_id: 11, kind: "polygon", points: box(ccx / 100, ccy / 100, 6, 6), _p: secret },
  ];
  const { features, inspect } = stripInspect(feats);
  expect(features[0]).not.toHaveProperty("_p");
  const raw = encodeBinary({ lod: 0, origin: origin(ccx, ccy), chunk_id: chunk, features: feats });
  const clean = encodeBinary({ lod: 0, origin: origin(ccx, ccy), chunk_id: chunk, features });
  expect(raw).toEqual(clean);
  expect(Buffer.from(raw).includes(secret)).toBe(false);
  expect(Buffer.from(raw).includes("_p")).toBe(false);
  const back = parseInspect(serializeInspect(inspect));
  expect(back.entries).toEqual([{ entity_id: 11, part_idx: 0, _p: secret }]);
  expect(() => parseInspect('{"schema":"x","entries":[]}')).toThrow(BinaryRangeError);
});

test("range assertions throw instead of clamping or wrapping", () => {
  const enc = (f: FeatureInput, o = origin(ccx, ccy), lod: 0 | 1 = 0, over: object = {}) =>
    encodeBinary({ lod, origin: o, chunk_id: chunk, features: [f], ...over });
  const poly = (z?: number): FeatureInput => ({
    entity_id: 1,
    kind: "polygon",
    points: box(ccx / 100, ccy / 100, 5, 5),
    z,
  });
  expect(() => enc(poly(12.5 + 400))).toThrow(BinaryRangeError); // int16 cm offset exceeded
  expect(() => enc(poly(Number.NaN))).toThrow(BinaryRangeError);
  expect(() => enc(poly(20000))).toThrow(BinaryRangeError);
  expect(() =>
    enc({
      ...poly(),
      points: [
        [Number.POSITIVE_INFINITY, 0],
        [1, 1],
        [2, 2],
      ],
    }),
  ).toThrow(BinaryRangeError);
  expect(() => enc({ ...poly(), entity_id: 2 ** 32 })).toThrow(BinaryRangeError);
  expect(() => enc({ ...poly(), facade: { floors: 256 } })).toThrow(BinaryRangeError);
  expect(() => enc({ ...poly(), facade: { uv_cm: -1 } })).toThrow(BinaryRangeError);
  expect(() => enc({ ...poly(), skirt_cm: 70000 })).toThrow(BinaryRangeError);
  expect(() => enc(poly(), [ccx / 100 + 0.001, ccy / 100, 0])).toThrow(BinaryRangeError); // origin off the cm grid
  expect(() => enc(poly(), origin(ccx, ccy, 5e4))).toThrow(BinaryRangeError);
  // the largest in-range offset still encodes
  expect(decodeBinary(enc(poly(12.5 + 327.67))).features[0]?.base_z_offset_cm).toBe(32767);
});

test("oversized LOD 0 footprints route to the int32 overflow pool", () => {
  const big: FeatureInput = {
    entity_id: 3,
    kind: "polygon",
    points: box(ccx / 100 - 500, ccy / 100 - 40, 1000, 80),
  };
  const small: FeatureInput = { entity_id: 4, kind: "polygon", points: box(ccx / 100, ccy / 100, 5, 5) };
  const d = decodeBinary(
    encodeBinary({ lod: 0, origin: origin(ccx, ccy), chunk_id: chunk, features: [big, small] }),
  );
  expect(d.header.counts.overflow_points).toBe(4);
  expect(d.header.counts.inline_points).toBe(4);
  expect(d.features[0]?.overflow).toBe(true);
  expect(d.features[1]?.overflow).toBe(false);
  expect(d.features[0]?.points_cm).toEqual(snapped(big.points));
  expect(d.features[1]?.points_cm).toEqual(snapped(small.points));
  // at the int16 limit a feature stays inline; one cm past it overflows
  const edge: FeatureInput = {
    entity_id: 5,
    kind: "line",
    points: [
      [ccx / 100, ccy / 100],
      [ccx / 100 + 327.67, ccy / 100],
    ],
  };
  const past: FeatureInput = {
    entity_id: 6,
    kind: "line",
    points: [
      [ccx / 100, ccy / 100],
      [ccx / 100 + 327.68, ccy / 100],
    ],
  };
  const e = decodeBinary(
    encodeBinary({ lod: 0, origin: origin(ccx, ccy), chunk_id: chunk, features: [edge, past] }),
  );
  expect(e.features.map((f) => f.overflow)).toEqual([false, true]);
});

test("global-cm pre-snap clipping gives bit-identical border vertices across chunks", () => {
  // A diagonal road with awkward fractional metres crossing several vertical and horizontal borders.
  const road: [number, number][] = [
    [-37.3377, 11.1111],
    [211.4949, 233.7071],
    [403.0013, 97.8888],
    [398.4321, -205.55555],
  ];
  const parts = clipLineToChunks(77, road);
  expect(parts.size).toBeGreaterThan(4);
  const all = [...parts.values()].flat();
  // every part is tagged (entity_id, part_idx) and sits inside its chunk
  for (const [chunkId, list] of parts) {
    list.forEach((p, i) => {
      expect(p.entity_id).toBe(77);
      expect(p.part_idx).toBe(i);
      expect(p.chunk_id).toBe(chunkId);
    });
  }
  // each part's endpoints on a border are shared exactly by the neighbouring chunk's part
  const onBorder = (p: Cm) => p[0] % CHUNK_CM === 0 || p[1] % CHUNK_CM === 0;
  const ends = new Map<string, number>();
  for (const p of all) {
    for (const pt of [p.points_cm[0], p.points_cm[p.points_cm.length - 1]] as Cm[]) {
      if (onBorder(pt)) ends.set(pt.join(","), (ends.get(pt.join(",")) ?? 0) + 1);
    }
  }
  expect(ends.size).toBeGreaterThan(0);
  for (const n of ends.values()) expect(n).toBe(2);
  // stitched back together in order, the parts reproduce the snapped polyline's endpoints
  const first = all[0]?.points_cm[0];
  expect(first).toEqual(snapped(road)[0] as Cm);
  // clipping the same road after snapping to the grid first is a no-op on the result
  const resnapped = clipLineToChunks(
    77,
    snapped(road).map(([x, y]) => [x / 100, y / 100]),
  );
  expect([...resnapped.entries()]).toEqual([...parts.entries()]);
  // and the reversed road meets the same border vertices
  const rev = [...clipLineToChunks(77, [...road].reverse()).values()].flat();
  const revEnds = new Set(
    rev
      .flatMap((p) => [p.points_cm[0], p.points_cm[p.points_cm.length - 1]])
      .filter((p): p is Cm => !!p && onBorder(p))
      .map((p) => p.join(",")),
  );
  for (const k of ends.keys()) expect(revEnds.has(k)).toBe(true);
});

test("a road that leaves and re-enters a chunk becomes numbered parts", () => {
  const parts = clipLineToChunks(5, [
    [10, 10],
    [250, 10],
    [250, 150],
    [10, 150],
  ]);
  const home = parts.get(chunkIdOfCm(1000, 1000));
  expect(home?.map((p) => p.part_idx)).toEqual([0, 1]);
  const back = clipLineToChunks(5, [
    [10, 10],
    [250, 10],
    [250, 50],
    [10, 50],
    [10, 120],
    [250, 120],
  ]);
  const list = back.get(chunkIdOfCm(1000, 1000)) ?? [];
  expect(list.map((p) => p.part_idx)).toEqual([0, 1]);
});

test("bundle byte ranges slice exact chunks and the whole superchunk", () => {
  const sid = superchunkIdOfChunkId(packCellId(0, 0));
  const blobs = new Map<number, Uint8Array>();
  for (const slot of [0, 5, 15]) {
    const cid = packCellId(slot % 4, Math.floor(slot / 4));
    expect(slotOfChunkId(cid)).toBe(slot);
    const [cx, cy] = chunkCenterCm(cid);
    blobs.set(
      slot,
      encodeBinary({
        lod: 0,
        origin: origin(cx, cy),
        chunk_id: cid,
        features: [{ entity_id: 100 + slot, kind: "polygon", points: box(cx / 100, cy / 100, 5 + slot, 5) }],
      }),
    );
  }
  const bundle = packBundle(sid, blobs);
  const dir = readBundleDirectory(bundle);
  expect(dir.superchunk_id).toBe(sid);
  expect(dir.total_bytes).toBe(bundle.length);
  expect(dir.slots.filter(Boolean).length).toBe(3);
  expect(chunkRange(dir, 1)).toBeNull();
  for (const [slot, bytes] of blobs) {
    const r = chunkRange(dir, slot) as [number, number];
    expect(r[0] % 4).toBe(0);
    expect(new Uint8Array(bundle.slice(r[0], r[1]))).toEqual(new Uint8Array(bytes));
    expect(sliceChunk(bundle, slot)).toEqual(bytes);
    expect(decodeBinary(bundle.slice(r[0], r[1])).features[0]?.entity_id).toBe(100 + slot);
  }
  expect(sliceChunk(bundle, 2)).toBeNull();
  expect(fullRange(dir)).toEqual([0, bundle.length]);
  // the directory alone (a first small Range fetch) is enough to plan the rest
  expect(readBundleDirectory(bundle.slice(0, 144)).slots).toEqual(dir.slots);
  expect(() => packBundle(sid, [{ slot: 16, bytes: new Uint8Array(4) }])).toThrow(BinaryRangeError);
  expect(() =>
    packBundle(sid, [
      { slot: 1, bytes: new Uint8Array(4) },
      { slot: 1, bytes: new Uint8Array(4) },
    ]),
  ).toThrow(BinaryRangeError);
});

test("a corrupt or too-new blob is refused", () => {
  const good = encodeBinary({ lod: 0, origin: origin(ccx, ccy), chunk_id: chunk });
  const bad = good.slice();
  bad[0] = 0;
  expect(() => decodeBinary(bad)).toThrow(BinaryRangeError);
  const newer = good.slice();
  new DataView(newer.buffer).setUint16(6, 99, true);
  expect(() => decodeBinary(newer)).toThrow(BinaryRangeError);
  expect(() => decodeBinary(good.slice(0, good.length - 1).slice(0, 50))).toThrow(BinaryRangeError);
});

test("LOD 2 bakes the same owner chunk as LOD 1 and bounds enclose decoded points", () => {
  const ring: [number, number][] = [
    [194, 10],
    [206.5, 10],
    [206.5, 20],
    [194, 20],
    [193, 15],
  ];
  const mk = (lod: 1 | 2) =>
    decodeBinary(
      encodeBinary({
        lod,
        origin: origin(0, 0),
        chunk_id: 0,
        features: [{ entity_id: 1, kind: "polygon", points: ring }],
      }),
    );
  expect(mk(2).features[0]?.chunk_id).toBe(mk(1).features[0]?.chunk_id);
  const b = mk(1);
  const [minE, minN, maxE, maxN] = b.header.bounds;
  for (const [x, y] of b.features[0]?.points_cm ?? []) {
    expect(x / 100).toBeGreaterThanOrEqual(minE);
    expect(x / 100).toBeLessThanOrEqual(maxE);
    expect(y / 100).toBeGreaterThanOrEqual(minN);
    expect(y / 100).toBeLessThanOrEqual(maxN);
  }
});

test("encoder rejects out-of-range ids; decoder rejects corrupt pools and sidecars", () => {
  expect(() => encodeBinary({ lod: 0, origin: origin(0, 0), chunk_id: -1 })).toThrow(BinaryRangeError);
  expect(() => packBundle(2 ** 32, new Map())).toThrow(BinaryRangeError);
  const blob = encodeBinary({
    lod: 0,
    origin: origin(0, 0),
    chunk_id: 0,
    features: [{ entity_id: 1, kind: "polygon", points: box(10, 10, 5, 5) }],
  });
  const bad = new Uint8Array(blob);
  new DataView(bad.buffer).setUint32(HEADER_BYTES + 32, 99, true);
  expect(() => decodeBinary(bad)).toThrow(BinaryRangeError);
  const bad2 = new Uint8Array(blob);
  bad2[HEADER_BYTES + 7] = 2;
  expect(() => decodeBinary(bad2)).toThrow(BinaryRangeError);
  expect(() => parseInspect("null")).toThrow(BinaryRangeError);
  expect(() => parseInspect('{"schema":"inspect.v1","entries":[null]}')).toThrow(BinaryRangeError);
  const bundle = packBundle(0, new Map([[0, blob]]));
  expect(() => sliceChunk(bundle.subarray(0, 144), 0)).toThrow(BinaryRangeError);
  const b3 = new Uint8Array(bundle);
  new DataView(b3.buffer).setUint16(6, 8, true);
  expect(() => readBundleDirectory(b3)).toThrow(BinaryRangeError);
});
