// One merged BufferGeometry per pass for a chunk's buildings. Each vertex carries an unsigned integer version index
// (bound with vertexAttribIPointer, flat) into the time and colour textures, an unsigned integer facade layer (both the
// narrowest of 8, 16 or 32 bits that holds them) and a wall shade as a normalized byte.
// Lights, fog and shadows come from three's MeshLambertMaterial; only the colour and the time test are patched in.
import * as THREE from "three";
import { ATLAS_GLSL, ROOF_LAYER } from "./atlas";
import { narrowest, unitBytes } from "./compact";
import { ERA_GLSL } from "./eras";
import { addShaderPatch, type SharedUniforms, sharedUniforms } from "./shared";
import { PRECISION_GLSL, TIME_FILTER_GLSL, VERTEX_TIME_TEST } from "./time-texture";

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
    const attr = new THREE.BufferAttribute(narrowest(arr), 1);
    attr.gpuType = THREE.IntType; // makes three bind it with vertexAttribIPointer, whatever the width
    g.setAttribute(name, attr);
  }
  g.setAttribute("aShade", unitBytes(a.aShade, 1));
  return g;
}

/** three's own rule for choosing vertexAttribIPointer over vertexAttribPointer: the attribute says it is an integer. */
export const bindsAsInteger = (attr: THREE.BufferAttribute) =>
  (attr.array instanceof Uint32Array ||
    attr.array instanceof Int32Array ||
    attr.array instanceof Uint16Array ||
    attr.array instanceof Uint8Array) &&
  attr.gpuType === THREE.IntType;

export const VERTEX_DECL = /* glsl */ `
${TIME_FILTER_GLSL}
in uint aVersionIdx;
in uint aLayer;
in float aShade;
flat out highp uint vVersion;
flat out highp uint vLayer;
out vec2 vFacadeUv;
out float vShade;
`;
export const VERTEX_BODY = /* glsl */ `${VERTEX_TIME_TEST}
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

/** Replaces three's map_fragment: the era colour. The time test already ran per vertex, so nothing is discarded here. */
export const FRAGMENT_COLOR = /* glsl */ `
  highp uvec4 t = versionAt(vVersion);
  highp uint w = uint(textureSize(uColor, 0).x);
  vec4 tint = texelFetch(uColor, ivec2(int(vVersion % w), int(vVersion / w)), 0);
  bool isRoof = vLayer == ${ROOF_LAYER}u;
  diffuseColor.rgb = eraColor(uEra, tint.rgb, facade(vFacadeUv).rgb, isRoof) * (isRoof ? 1.0 : vShade);
  if ((t.w & 1u) != 0u) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.85, 0.3), 0.35);
  if (versionLight(t)) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), 0.55);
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
  // Set to 1 while a calendar year is shown over a full street: the tile then draws its buildings alone.
  const buildingsOnly = { value: 0 };
  m.userData.buildingsOnly = buildingsOnly;
  // The patch binds these on the compiled program only, so the speed page finds them here.
  m.userData.textures = [u.time, u.color, u.facades];
  return addShaderPatch(m, "chunk-building", (sh) => {
    Object.assign(sh.uniforms, {
      uTime: { value: u.time },
      uColor: { value: u.color },
      uFacades: { value: u.facades },
      uSeq: u.shared.seq,
      uWave: u.shared.wave,
      uYear: u.shared.year,
      uYearWave: u.shared.yearWave,
      uYearNow: u.shared.yearNow,
      uBuildingsOnly: buildingsOnly,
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
  });
}

/** Shadow depth with the same [born_seq, died_seq) test in the vertex shader, so hidden or demolished buildings cast nothing. */
export const DEPTH_VERTEX_DECL = /* glsl */ `
${PRECISION_GLSL}
${TIME_FILTER_GLSL}
in uint aVersionIdx;
`;

export function chunkDepthMaterial(shared: {
  time: THREE.Texture;
  seq: { value: number };
  era: { value: number };
  /** The sweep's place inside the moment; the scene's own unless given. */
  wave?: { value: number };
  year?: { value: number };
  yearWave?: { value: number };
}) {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.userData.textures = [shared.time];
  return addShaderPatch(m, "chunk-building-depth", (sh) => {
    sh.uniforms.uTime = { value: shared.time };
    sh.uniforms.uSeq = shared.seq;
    sh.uniforms.uWave = shared.wave ?? sharedUniforms.wave;
    sh.uniforms.uYear = shared.year ?? sharedUniforms.year;
    sh.uniforms.uYearWave = shared.yearWave ?? sharedUniforms.yearWave;
    sh.uniforms.uYearNow = sharedUniforms.yearNow;
    sh.uniforms.uBuildingsOnly = { value: 0 };
    sh.uniforms.uEra = shared.era;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", `#include <common>\n${DEPTH_VERTEX_DECL}`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>\n${VERTEX_TIME_TEST}`);
  });
}
