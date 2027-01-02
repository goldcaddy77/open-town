import { expect, test } from "bun:test";
import * as THREE from "three";
import { BLANK, ROOF, WALL } from "../oc/building-geometry.mjs";
import { surfaceLayer } from "../src/recipes/building";
import {
  ANISOTROPY,
  type AtlasLayer,
  facadeLayerSize,
  flipRows,
  halveRgba,
  LAYER_COUNT,
  layerIndex,
  ROOF_LAYER,
  rgbaAtlas,
  rgbaLayer,
  validateLayers,
} from "../src/render/atlas";
import {
  bindsAsInteger,
  chunkDepthMaterial,
  chunkGeometry,
  chunkMaterial,
  FRAGMENT_COLOR,
  FRAGMENT_DECL,
  VERTEX_DECL,
} from "../src/render/chunk-mesh";
import { compactNormals, indexArray, narrowest, unitBytes } from "../src/render/compact";
import {
  clampEra,
  ERA_GLSL,
  ERA_MAX,
  ERA_MIN,
  EraRamp,
  eraExtrasOf,
  eraHas,
  eraLevelOf,
  eraUniform,
} from "../src/render/eras";
import { cameraNear, renderFrame } from "../src/render/frame";
import {
  addShaderPatch,
  eraMoving,
  setEraLevel,
  sharedUniforms,
  stepEra,
  withSeqFilter,
} from "../src/render/shared";
import {
  ALIVE,
  lookupVersion,
  PRECISION_GLSL,
  packVersions,
  TIME_FILTER_GLSL,
  VERTEX_TIME_TEST,
  visibleAt,
} from "../src/render/time-texture";
import { BufferPool, buildChunk, resetWallUVs } from "../src/worker/chunk-builder";

const v = (born: number, died: number, flags = 0) => ({
  born,
  died,
  wave: 0,
  flags,
  tint: [1, 2, 3, 255] as [number, number, number, number],
});

test("time texture keeps uint32 seqs above 65,535 whole", () => {
  const d = packVersions([v(70_000, 4_000_000_000), v(0, ALIVE), v(65_536, 65_537)]);
  expect(d.time).toBeInstanceOf(Uint32Array);
  expect(lookupVersion(d, 0)).toMatchObject({ born: 70_000, died: 4_000_000_000 });
  expect(lookupVersion(d, 1).died).toBe(0xffffffff);
  expect(visibleAt(65_536, 65_537, 65_536)).toBe(true);
  expect(visibleAt(65_536, 65_537, 65_537)).toBe(false);
  expect(visibleAt(70_000, ALIVE, 69_999)).toBe(false);
  expect(visibleAt(70_000, ALIVE, 4_294_967_294)).toBe(true);
  expect(() => lookupVersion(d, 5000)).toThrow(RangeError);
});

test("ordered era levels are monotonic and bounded", () => {
  let prev = 0;
  for (let l = -3; l < 9; l++) {
    const c = clampEra(l);
    expect(c).toBeGreaterThanOrEqual(prev);
    expect(c).toBeGreaterThanOrEqual(ERA_MIN);
    expect(c).toBeLessThanOrEqual(ERA_MAX);
    prev = c;
  }
  expect(eraHas(eraUniform(3), 2)).toBe(true);
  expect(eraHas(eraUniform(1), 2)).toBe(false);
  const u = eraUniform(2, ["lit-windows"]);
  expect(eraLevelOf(u)).toBe(2);
  expect(eraExtrasOf(u)).toEqual(["lit-windows"]);
  expect(() => eraUniform(1, ["nope" as never])).toThrow(RangeError);
  expect(new EraRamp().to).toBe(ERA_MAX);
  expect(new EraRamp().level(0)).toBe(ERA_MAX);
  const r = new EraRamp(ERA_MIN);
  r.set(3, 1000);
  expect(r.level(1000)).toBe(1);
  expect(r.level(1250)).toBe(3);
  // Retargeting mid-ramp starts from the level on screen, never the one that was not shown yet.
  const q = new EraRamp(ERA_MIN);
  q.set(3, 1000);
  q.set(2, 1050);
  expect(q.from).toBe(1);
  expect(q.level(1050)).toBe(1);
  expect(q.level(1300)).toBe(2);
});

test("worker buffer pool hands back transferable buffers and refuses detached ones", () => {
  const pool = new BufferPool();
  const a = pool.acquire(100);
  expect(a.byteLength).toBe(128);
  expect(pool.release(a)).toBe(true);
  expect(pool.release(a)).toBe(false);
  expect(pool.acquire(120)).toBe(a);
  const moved = structuredClone(a, { transfer: [a] });
  expect(a.byteLength).toBe(0);
  expect(pool.release(a)).toBe(false);
  expect(pool.release(moved)).toBe(true);
  expect(pool.pooled).toBe(1);
});

const tris = {
  position: new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 5, 1, 0, 5, 0, 1, 5, 0, 0, 1, 1, 0, 1, 0, 1, 1,
  ]),
  uv: new Float32Array([
    1000, 2000, 1001, 2000, 1000, 2001, 500, 0, 501, 0, 500, 1, 1000.5, 2000.5, 1001, 2000, 1000, 2001,
  ]),
  version: new Uint32Array([7, 70_000, 9]),
  layer: new Uint32Array([1, 2, 3]),
  wall: new Uint32Array([0, 1, 0]),
  glass: new Uint8Array([0, 1, 0]),
  shade: new Float32Array([0.9, 0.9, 0.9, 0.5, 0.5, 0.5, 1, 1, 1]),
};

test("worker build splits glass out, sorts it and resets UVs per wall", () => {
  const built = buildChunk(tris, [0, 0, 0], new BufferPool());
  expect(built.opaque.aVersionIdx.length).toBe(6);
  expect(Array.from(built.transparent.aVersionIdx)).toEqual([70_000, 70_000, 70_000]);
  expect(built.transfer.length).toBe(10);
  expect(Array.from(built.opaque.aShade)).toEqual([0.9, 0.9, 0.9, 1, 1, 1].map(Math.fround));
  expect(Math.max(...built.opaque.uv)).toBeLessThan(2);
  expect(resetWallUVs(tris.uv, tris.wall)[6]).toBe(0);
  // Every array of both passes can be handed to the main thread without a copy.
  const moved = structuredClone(built, { transfer: built.transfer });
  expect(built.transfer.every((b) => b.byteLength === 0)).toBe(true);
  expect(moved.opaque.position.length).toBe(18);
});

test("chunk geometry binds the version index as an integer attribute", () => {
  const g = chunkGeometry(buildChunk(tris, [0, 0, 0], new BufferPool()).opaque);
  const a = g.getAttribute("aVersionIdx") as THREE.BufferAttribute;
  // The narrowest width that holds the numbers: 7 and 9 fit a byte, 70,000 needs 32 bits.
  expect(a.array).toBeInstanceOf(Uint8Array);
  expect(
    chunkGeometry(buildChunk(tris, [0, 0, 0], new BufferPool()).transparent).getAttribute("aVersionIdx")
      .array,
  ).toBeInstanceOf(Uint32Array);
  expect(a.gpuType).toBe(THREE.IntType);
  expect(bindsAsInteger(a)).toBe(true);
  expect(bindsAsInteger(g.getAttribute("uv") as THREE.BufferAttribute)).toBe(false);
  expect(bindsAsInteger(new THREE.BufferAttribute(new Uint32Array(3), 1))).toBe(false);
});

test("three binds IntType attributes with vertexAttribIPointer", async () => {
  const path = Bun.resolveSync("three", import.meta.dir).replace(
    /build\/.*$/,
    "src/renderers/webgl/WebGLBindingStates.js",
  );
  const src = await Bun.file(path).text();
  expect(src).toContain("gl.vertexAttribIPointer");
  expect(src).toContain("geometryAttribute.gpuType === IntType");
});

test("every shader says highp and the colour and shadow passes share one time filter", () => {
  expect(PRECISION_GLSL).toContain("precision highp float;");
  expect(PRECISION_GLSL).toContain("precision highp int;");
  expect(PRECISION_GLSL).toContain("precision highp usampler2D;");
  expect(PRECISION_GLSL).toContain("precision highp sampler2DArray;");
  expect(FRAGMENT_DECL).toContain("precision highp float;");
  expect(`${FRAGMENT_DECL}${FRAGMENT_COLOR}${VERTEX_DECL}`).not.toMatch(/mediump|lowp/);
  expect(TIME_FILTER_GLSL).toContain("uniform highp uint uSeq;");
  expect(TIME_FILTER_GLSL).toContain("(uSeq > t.x || (uSeq == t.x && uWave >= t.z)) && uSeq < t.y");
  expect(TIME_FILTER_GLSL).toContain("texelFetch(uTime");
  expect(VERTEX_TIME_TEST).toContain("versionVisible(versionAt(aVersionIdx))");
  expect(FRAGMENT_COLOR.match(/discard/g)?.length).toBe(1);
  expect(FRAGMENT_COLOR).toContain("if (leaf.a < 0.5) discard;");
  expect(FRAGMENT_DECL).toContain(TIME_FILTER_GLSL);
  expect(FRAGMENT_DECL).toContain("flat in highp uint vVersion");
  // The era test reads only the level byte, so extras in the upper bits never change which versions show.
  expect(TIME_FILTER_GLSL).toContain("uEra & 255u");
  expect(ERA_GLSL).toContain("era & 255u");
  expect(ERA_GLSL).toContain("mix(eraAt(uEraFrom");
  expect(eraLevelOf(eraUniform(1, ["lit-windows"]))).toBe(1);
  expect(eraUniform(1, ["lit-windows"])).toBe(257);
  // Every declaration in the filter and the depth pass is explicit highp.
  expect(TIME_FILTER_GLSL).toContain("highp uvec4 versionAt");
  expect(TIME_FILTER_GLSL).toContain("highp ivec2 at");
  expect(TIME_FILTER_GLSL).toContain("highp uint level");
});

test("the colour pass is three's Lambert shader with the version test and era colour patched in", () => {
  const tex = new THREE.Texture();
  const shared = { time: tex, color: tex, facades: tex, crowns: { texture: tex, lowPower: false } };
  const m = chunkMaterial({ ...shared, shared: sharedUniforms });
  expect(m).toBeInstanceOf(THREE.MeshLambertMaterial);
  const sh = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: "#include <common>\n#include <begin_vertex>\nvoid main() {}",
    fragmentShader: "#include <common>\nvoid main() {\n#include <map_fragment>\n}",
  };
  m.onBeforeCompile(sh as never, undefined as never);
  // Lights, fog and shadows stay three's own chunks; only the colour source is replaced.
  expect(sh.fragmentShader).not.toContain("#include <map_fragment>");
  expect(sh.fragmentShader.match(/discard/g)?.length).toBe(1);
  expect(sh.vertexShader).toContain(VERTEX_TIME_TEST);
  expect(sh.vertexShader).toContain("in uint aVersionIdx");
  expect(sh.uniforms.uSeq).toBe(sharedUniforms.seq);
  expect(sh.uniforms.uEra).toBe(sharedUniforms.era);
  expect(sh.uniforms.uWave).toBe(sharedUniforms.wave);
  // The shadow pass reads the very same uniform objects, so both passes test one [born_seq, died_seq).
  const depth = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: "#include <common>\n#include <begin_vertex>\nvoid main() {}",
    fragmentShader: "void main() {}",
  };
  chunkDepthMaterial({ time: shared.time, seq: sharedUniforms.seq, era: sharedUniforms.era }).onBeforeCompile(
    depth as never,
    undefined as never,
  );
  expect(depth.uniforms.uSeq).toBe(sh.uniforms.uSeq);
  expect(depth.uniforms.uEra).toBe(sh.uniforms.uEra);
  expect(depth.uniforms.uWave).toBe(sh.uniforms.uWave);
});

test("eras: level 3 adds no roof tint, level 2 flattens roofs, level 1 has no texture", () => {
  expect(ERA_GLSL).not.toContain("vec3(1.12, 1.0, 0.86)");
  expect(ERA_GLSL).toContain("level < 3u ? tint : textured * tint * 1.6");
  const level1 = ERA_GLSL.slice(ERA_GLSL.indexOf("level < 2u"), ERA_GLSL.indexOf("// Level 2"));
  expect(level1).not.toContain("textured");
});

test("camera.near is 0.05 times the height, between 0.1 and 20", () => {
  expect(cameraNear(0)).toBe(0.1);
  expect(cameraNear(1.6)).toBe(0.1);
  expect(cameraNear(100)).toBeCloseTo(5);
  expect(cameraNear(300)).toBeCloseTo(15);
  expect(cameraNear(5000)).toBe(20);
  expect(cameraNear(-4)).toBe(0.1);
  expect(cameraNear(Number.NaN)).toBe(0.1);
});

test("a frame sets near from the height above the ground and calls renderer.render once", () => {
  let calls = 0;
  const nears: number[] = [];
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
  const renderer = {
    render() {
      calls++;
      nears.push(camera.near);
    },
  };
  camera.position.set(0, 140, 0);
  renderFrame(renderer, new THREE.Scene(), camera, 40);
  expect(calls).toBe(1);
  expect(nears).toEqual([5]);
  camera.position.set(0, 41.5, 0);
  renderFrame(renderer, new THREE.Scene(), camera, 40);
  expect(calls).toBe(2);
  expect(nears[1]).toBe(0.1);
});

test("shadow depth material runs the same time test in its vertex shader and discards nothing", () => {
  const shared = { time: new THREE.Texture(), seq: { value: 5 }, era: { value: 1 } };
  const m = chunkDepthMaterial(shared);
  const sh = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: "#include <common>\n#include <begin_vertex>\nvoid main() {}",
    fragmentShader: "void main() {}",
  };
  m.onBeforeCompile(sh as never, undefined as never);
  expect(sh.vertexShader).toContain(VERTEX_TIME_TEST);
  expect(sh.vertexShader).toContain(TIME_FILTER_GLSL);
  expect(sh.vertexShader).toContain("in uint aVersionIdx");
  expect(sh.fragmentShader).not.toContain("discard");
  expect(sh.uniforms.uSeq).toBe(shared.seq);
});

test("colour and shadow materials carry the one time test, and no building material discards", () => {
  const tex = new THREE.Texture();
  const colour = {
    uniforms: {},
    vertexShader: "#include <common>\n#include <begin_vertex>\nvoid main() {}",
    fragmentShader: "#include <common>\nvoid main() {\n#include <map_fragment>\n}",
  };
  const depth = { uniforms: {}, vertexShader: colour.vertexShader, fragmentShader: "void main() {}" };
  chunkMaterial({
    time: tex,
    color: tex,
    facades: tex,
    crowns: { texture: tex, lowPower: false },
    shared: sharedUniforms,
  }).onBeforeCompile(colour as never, undefined as never);
  chunkDepthMaterial({ time: tex, seq: sharedUniforms.seq, era: sharedUniforms.era }).onBeforeCompile(
    depth as never,
    undefined as never,
  );
  for (const sh of [colour, depth]) {
    expect(sh.vertexShader).toContain("versionVisible(versionAt(aVersionIdx))");
    expect(sh.vertexShader).toContain("gl_Position = vec4(2.0, 2.0, 2.0, 1.0);");
    // The colour pass discards only a crown picture's empty pixels; the shadow depth pass never discards.
    expect(sh.fragmentShader.match(/discard/g)?.length ?? 0).toBe(sh === colour ? 1 : 0);
  }
});

test("an earlier onBeforeCompile on a building material still runs, first, after ours is added", () => {
  const tex = new THREE.Texture();
  const shared = {
    time: tex,
    color: tex,
    facades: tex,
    crowns: { texture: tex, lowPower: false },
    shared: sharedUniforms,
  };
  const depthShared = { time: tex, seq: sharedUniforms.seq, era: sharedUniforms.era };
  const sources = [
    [
      "colour",
      () => chunkMaterial(shared),
      "#include <common>\n#include <begin_vertex>\n",
      "#include <common>\n#include <map_fragment>\n",
    ],
    ["depth", () => chunkDepthMaterial(depthShared), "#include <common>\n#include <begin_vertex>\n", ""],
  ] as const;
  for (const [name, make, vertexShader, fragmentShader] of sources) {
    const ran: string[] = [];
    // A hook already on the material when the building factory builds it (what a plugin's wrapper looks like).
    const proto = THREE.Material.prototype as { onBeforeCompile: THREE.Material["onBeforeCompile"] };
    const original = proto.onBeforeCompile;
    proto.onBeforeCompile = function earlierHook() {
      ran.push("earlier");
    };
    let m: THREE.Material;
    try {
      m = make();
    } finally {
      proto.onBeforeCompile = original;
    }
    const sh = { uniforms: {} as Record<string, unknown>, vertexShader, fragmentShader };
    m.onBeforeCompile(sh as never, undefined as never);
    expect(ran).toEqual(["earlier"]);
    // Ours ran after it.
    expect(sh.vertexShader).toContain("versionVisible(versionAt(aVersionIdx))");
    expect(Object.keys(sh.uniforms).length).toBeGreaterThan(0);
    // The earlier hook's own cache key part is kept, and ours is added.
    expect(m.customProgramCacheKey()).toContain(
      name === "colour" ? "chunk-building" : "chunk-building-depth",
    );
    expect(m.customProgramCacheKey()).toContain("earlierHook");
    // A plugin that wraps the finished material still reaches ours.
    const ours = m.onBeforeCompile;
    m.onBeforeCompile = (s2, r) => {
      ran.push("plugin");
      ours.call(m, s2, r);
    };
    const sh2 = { uniforms: {}, vertexShader, fragmentShader };
    m.onBeforeCompile(sh2 as never, undefined as never);
    expect(ran).toEqual(["earlier", "plugin", "earlier"]);
  }
  expect(chunkMaterial(shared).customProgramCacheKey()).not.toBe(
    chunkDepthMaterial(depthShared).customProgramCacheKey(),
  );
});

const layer = (w: number, h: number, shade: number): AtlasLayer =>
  rgbaLayer(new Uint8Array(w * h * 4).fill(shade), w, h);
const all = (w = 8, h = 8) => Array.from({ length: LAYER_COUNT }, (_, i) => layer(w, h, i));

test("texture array keeps one size, format and mip count over all 49 layers", () => {
  const layers = all();
  expect(layers.length).toBe(49);
  expect(() => validateLayers(layers)).not.toThrow();
  // Only the base image is uploaded: the driver builds the mips, so none is computed and thrown away.
  expect(layers[0]!.mips.length).toBe(1);
  const tex = rgbaAtlas(layers);
  expect(tex).toBeInstanceOf(THREE.DataArrayTexture);
  expect(tex.image.depth).toBe(49);
  expect(tex.anisotropy).toBe(ANISOTROPY);
  expect(tex.generateMipmaps).toBe(true);
  const rest = layers.slice(1);
  expect(() => validateLayers([...rest, layer(16, 16, 0)])).toThrow(/size differs/);
  expect(() => validateLayers([...rest, layer(8, 4, 0)])).toThrow(/size differs/);
  expect(() =>
    validateLayers([...rest, { ...layer(8, 8, 0), mips: [new Uint8Array(256), new Uint8Array(64)] }]),
  ).toThrow(/mip count/);
  expect(() => validateLayers([...rest, { ...layer(8, 8, 0), format: "astc6x6" }])).toThrow(/format/);
  expect(() => validateLayers(rest)).toThrow(RangeError);
  expect(() => validateLayers([...rest, { ...layer(8, 8, 0), width: 0 }])).toThrow(/size/);
  expect(() => validateLayers([...rest, { ...layer(8, 8, 0), mips: [] }])).toThrow(/mips/);
  expect(() =>
    validateLayers([
      ...rest,
      { ...layer(8, 8, 0), mips: layers[0]!.mips.map((m) => new Uint8Array(m.byteLength + 1)) },
    ]),
  ).toThrow(/byte length/);
  expect(layerIndex("brick", Number.NaN, false)).toBe(layerIndex("brick", 0, false));
});

test("facade layers are whole, distinct and the roof is last", () => {
  const seen = new Set<number>();
  for (const k of ["brick", "wood", "stucco", "stone", "metal", "glass"])
    for (let n = 0; n < 4; n++) for (const blank of [false, true]) seen.add(layerIndex(k, n, blank));
  expect(seen.size).toBe(48);
  expect([...seen].every((n) => Number.isInteger(n) && n >= 0 && n < ROOF_LAYER)).toBe(true);
  expect(surfaceLayer("brick", 1, ROOF)).toBe(ROOF_LAYER);
  expect(surfaceLayer("brick", 1, BLANK)).toBe(layerIndex("brick", 1, true));
  expect(surfaceLayer("brick", 1, WALL)).toBe(layerIndex("brick", 1, false));
  expect(() => layerIndex("plaid", 0, false)).toThrow(RangeError);
});

test("facade rows are flipped so the top canvas row lands at the v = 1 end of the layer", () => {
  const w = 2;
  const h = 3;
  const top = [1, 2, 3, 4];
  const rgba = new Uint8Array(w * h * 4);
  for (let x = 0; x < w; x++) rgba.set(top, x * 4); // canvas row 0 is the top
  const flipped = flipRows(rgba, w, h);
  expect([...flipped.subarray((h - 1) * w * 4, (h - 1) * w * 4 + 4)]).toEqual(top);
  expect([...flipped.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
  expect([...flipRows(flipped, w, h)]).toEqual([...rgba]);
});

test("recipe materials share the chunk shaders' exact seq uniform and test [born_seq, died_seq)", () => {
  const m = withSeqFilter(new THREE.MeshLambertMaterial());
  const sh = { uniforms: {} as Record<string, { value: unknown }>, fragmentShader: "void main() {}" };
  m.onBeforeCompile(sh as never, undefined as never);
  expect(sh.uniforms.uSeq).toBe(sharedUniforms.seq);
  expect(sh.fragmentShader).toContain("uSeq < uBorn || uSeq >= uDied");
  expect(sh.fragmentShader).toContain("uniform highp uint uSeq;");
});

test("a roof and the walls of one building reset their UVs separately", () => {
  const uv = new Float32Array([-3281, -2000, -3280, -2000, -3281, -1999, 0, 0, 4, 0, 0, 3]);
  const out = resetWallUVs(uv, new Uint32Array([1, 0]));
  expect(Math.max(...out.map(Math.abs))).toBeLessThan(5);
});

test("setEraLevel rejects bad extras without poisoning later steps", () => {
  expect(() => setEraLevel(2, 0, true, ["bogus" as never])).toThrow();
  expect(() => stepEra(10)).not.toThrow();
  setEraLevel(1, 20, true);
  expect(sharedUniforms.era.value).toBe(eraUniform(1));
});

test("a frame landing after the ramp still steps eraBlend to 1", () => {
  setEraLevel(1, 0, true);
  setEraLevel(2, 1000);
  stepEra(1100);
  expect(sharedUniforms.eraBlend.value).toBeLessThan(1);
  // The next frame arrives well past the ramp end: the viewer must still step and draw it.
  expect(eraMoving(1600)).toBe(true);
  stepEra(1600);
  expect(sharedUniforms.eraBlend.value).toBe(1);
  expect(eraMoving(1616)).toBe(false);
});

test("a phone's facade layer is half size each way, the desktop's is whole", () => {
  expect(facadeLayerSize(false)).toEqual({ width: 384, height: 512 });
  expect(facadeLayerSize(true)).toEqual({ width: 192, height: 256 });
});

test("halving averages each 2 x 2 block in all four channels and drops an odd last edge", () => {
  // Row 0: (0,0,0,0) (100,100,100,100); row 1: (200,...) (100,...). Their mean is 100.
  const px = (v: number) => [v, v, v, v];
  const img = new Uint8Array([...px(0), ...px(100), ...px(200), ...px(100)]);
  expect([...halveRgba(img, 2, 2)]).toEqual(px(100));
  // Each channel is averaged on its own: R, G, B, A of four pixels differ.
  const mixed = new Uint8Array([0, 4, 8, 12, 4, 8, 12, 16, 8, 12, 16, 20, 4, 8, 12, 16]);
  expect([...halveRgba(mixed, 2, 2)]).toEqual([4, 8, 12, 16]);
  // 3 x 1: the pair (10, 30) averages to 20 and the odd last pixel is dropped.
  const odd = new Uint8Array([...px(10), ...px(30), ...px(50)]);
  expect([...halveRgba(odd, 3, 1)]).toEqual(px(20));
  expect(() => halveRgba(new Uint8Array(0), 0, 0)).toThrow(RangeError);
  expect(() => halveRgba(new Uint8Array(7), 2, 1)).toThrow(RangeError);
});

test("compact buffers: the narrowest integer at each limit, bytes only for 0 to 1, clamped normals", () => {
  const kind = (top: number) => narrowest(Uint32Array.of(0, top)).constructor.name;
  expect(narrowest(new Uint32Array(0))).toBeInstanceOf(Uint8Array);
  expect([255, 256, 65535, 65536].map(kind)).toEqual([
    "Uint8Array",
    "Uint16Array",
    "Uint16Array",
    "Uint32Array",
  ]);
  expect(unitBytes([0, 0.5, 1], 3).array).toEqual(Uint8Array.of(0, 128, 255));
  for (const bad of [-0.1, 1.1, Number.NaN])
    expect(unitBytes([0.5, bad, 0.5], 3).array).toBeInstanceOf(Float32Array);
  const g = new THREE.BufferGeometry();
  g.setAttribute("normal", new THREE.BufferAttribute(Float32Array.of(0, 2, -3), 3));
  compactNormals(g);
  const once = (g.getAttribute("normal") as THREE.BufferAttribute).array;
  expect(once).toEqual(Int8Array.of(0, 127, -127));
  compactNormals(g);
  expect((g.getAttribute("normal") as THREE.BufferAttribute).array).toBe(once);
  expect([65535, 65536].map((n) => indexArray(3, n).constructor.name)).toEqual([
    "Uint16Array",
    "Uint32Array",
  ]);
});
