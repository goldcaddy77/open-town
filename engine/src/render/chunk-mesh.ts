// One merged BufferGeometry per pass for a chunk's buildings. Each vertex carries a uint32 version index
// (bound with vertexAttribIPointer, flat) into the time and colour textures, a uint32 facade layer and a wall shade.
// Lights, fog and shadows come from three's MeshLambertMaterial; only the colour and the time test are patched in.
import * as THREE from "three";
import { ATLAS_GLSL, ROOF_LAYER } from "./atlas";
import { ERA_GLSL } from "./eras";
import type { SharedUniforms } from "./shared";
import { PRECISION_GLSL, TIME_FILTER_GLSL } from "./time-texture";

export interface ChunkArrays {
  position: Float32Array;
  uv: Float32Array;
  aVersionIdx: Uint32Array;
  aLayer: Uint32Array;
  aShade: Float32Array;
}

export function chunkGeometry(a: ChunkArrays): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(a.position, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(a.uv, 2));
  for (const [name, arr] of [
    ["aVersionIdx", a.aVersionIdx],
    ["aLayer", a.aLayer],
  ] as const) {
    const attr = new THREE.BufferAttribute(arr, 1);
    attr.gpuType = THREE.IntType; // makes three bind it with vertexAttribIPointer
    g.setAttribute(name, attr);
  }
  g.setAttribute("aShade", new THREE.BufferAttribute(a.aShade, 1));
  return g;
}

/** three's own rule for choosing vertexAttribIPointer over vertexAttribPointer. */
export const bindsAsInteger = (attr: THREE.BufferAttribute) =>
  (attr.array instanceof Uint32Array || attr.array instanceof Int32Array) && attr.gpuType === THREE.IntType;

export const VERTEX_DECL = /* glsl */ `
in uint aVersionIdx;
in uint aLayer;
in float aShade;
flat out highp uint vVersion;
flat out highp uint vLayer;
out vec2 vFacadeUv;
out float vShade;
`;
export const VERTEX_BODY = /* glsl */ `
  vVersion = aVersionIdx;
  vLayer = aLayer;
  vFacadeUv = uv;
  vShade = aShade;
`;

export const FRAGMENT_DECL = /* glsl */ `${PRECISION_GLSL}
${TIME_FILTER_GLSL}
${ATLAS_GLSL}
${ERA_GLSL}
uniform highp sampler2D uColor; // sRGB8_ALPHA8: fetched as linear
flat in highp uint vVersion;
in vec2 vFacadeUv;
in float vShade;
`;

/** Replaces three's map_fragment: the same time test as the shadow pass, then the era colour. */
export const FRAGMENT_COLOR = /* glsl */ `
  highp uvec4 t = versionAt(vVersion);
  if (!versionVisible(t)) discard;
  highp uint w = uint(textureSize(uColor, 0).x);
  vec4 tint = texelFetch(uColor, ivec2(int(vVersion % w), int(vVersion / w)), 0);
  bool isRoof = vLayer == ${ROOF_LAYER}u;
  diffuseColor.rgb = eraColor(uEra, tint.rgb, facade(vFacadeUv).rgb, isRoof) * (isRoof ? 1.0 : vShade);
  if ((t.w & 1u) != 0u) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.85, 0.3), 0.35);
  diffuseColor.a *= tint.a;
`;

export interface ChunkUniforms {
  time: THREE.Texture;
  color: THREE.Texture;
  facades: THREE.Texture;
  /** Uniform objects shared by every chunk material and shadow depth material, so one write reaches them all. */
  shared: SharedUniforms;
}

/** three's Lambert material with the version test and the era colour patched in. */
export function chunkMaterial(u: ChunkUniforms): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, {
      uTime: { value: u.time },
      uColor: { value: u.color },
      uFacades: { value: u.facades },
      uSeq: u.shared.seq,
      uEra: u.shared.era,
      uEraFrom: u.shared.eraFrom,
      uEraBlend: u.shared.eraBlend,
    });
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", `#include <common>\n${VERTEX_DECL}`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>\n${VERTEX_BODY}`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>\n${FRAGMENT_DECL}`)
      .replace("#include <map_fragment>", FRAGMENT_COLOR);
  };
  m.customProgramCacheKey = () => "chunk-building";
  return m;
}

/** Shadow depth with the same [born_seq, died_seq) test, so hidden or demolished buildings cast nothing. */
export const DEPTH_VERTEX_DECL = /* glsl */ `
in uint aVersionIdx;
flat out highp uint vVersion;
`;
export const DEPTH_FRAGMENT_DECL = /* glsl */ `
precision highp int;
precision highp usampler2D;
${TIME_FILTER_GLSL}
flat in highp uint vVersion;
`;
export const DEPTH_FRAGMENT_TEST = /* glsl */ `
  if (!versionVisible(versionAt(vVersion))) discard;
`;

export function chunkDepthMaterial(shared: {
  time: THREE.Texture;
  seq: { value: number };
  era: { value: number };
}) {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = { value: shared.time };
    sh.uniforms.uSeq = shared.seq;
    sh.uniforms.uEra = shared.era;
    sh.vertexShader = sh.vertexShader.replace(
      "void main() {",
      `${DEPTH_VERTEX_DECL}\nvoid main() {\n  vVersion = aVersionIdx;`,
    );
    sh.fragmentShader = sh.fragmentShader.replace(
      "void main() {",
      `${DEPTH_FRAGMENT_DECL}\nvoid main() {${DEPTH_FRAGMENT_TEST}`,
    );
  };
  return m;
}
