import { expect, test } from "bun:test";
import * as THREE from "three";
import { wireMaterial } from "../src/recipes/prop";
import { chunkDepthMaterial, chunkMaterial } from "../src/render/chunk-mesh";
import { sharedUniforms, withSeqFilter } from "../src/render/shared";

// These run each onBeforeCompile patch against three's own shader text, not a stand-in. A patch whose
// target text three moved or renamed would otherwise change nothing and fail silently.

type Sh = { uniforms: Record<string, unknown>; vertexShader: string; fragmentShader: string };
const shaderOf = (lib: { vertexShader: string; fragmentShader: string }): Sh => ({
  uniforms: {},
  vertexShader: lib.vertexShader,
  fragmentShader: lib.fragmentShader,
});
const run = (m: THREE.Material, sh: Sh) => m.onBeforeCompile(sh as never, undefined as never);

test("three's lambert shader still has every target the building colour patch replaces", () => {
  const lib = THREE.ShaderLib.lambert;
  for (const t of ["#include <common>", "#include <begin_vertex>"]) expect(lib.vertexShader).toContain(t);
  for (const t of ["#include <common>", "#include <map_fragment>"]) expect(lib.fragmentShader).toContain(t);
  const sh = shaderOf(lib);
  const tex = new THREE.Texture();
  run(chunkMaterial({ time: tex, color: tex, facades: tex, shared: sharedUniforms }), sh);
  expect(sh.vertexShader).toContain("in uint aVersionIdx");
  expect(sh.vertexShader).toContain("vVersion = aVersionIdx;");
  expect(sh.fragmentShader).toContain("uniform highp sampler2D uColor;");
  expect(sh.fragmentShader).toContain("if (!versionVisible(t)) discard;");
  expect(sh.fragmentShader).not.toContain("#include <map_fragment>");
});

test("three's depth shader still has the main() the shadow depth patch wraps", () => {
  const sh = shaderOf(THREE.ShaderLib.depth);
  run(chunkDepthMaterial({ time: new THREE.Texture(), seq: { value: 1 }, era: { value: 1 } }), sh);
  expect(sh.vertexShader).toContain("vVersion = aVersionIdx;");
  expect(sh.fragmentShader).toContain("if (!versionVisible(versionAt(vVersion))) discard;");
});

test("the seq filter finds main() in three's lambert fragment shader", () => {
  const sh = shaderOf(THREE.ShaderLib.lambert);
  run(withSeqFilter(new THREE.MeshLambertMaterial()), sh);
  expect(sh.fragmentShader).toContain("if (uSeq < uBorn || uSeq >= uDied) discard;");
});

test("the wire patch finds its targets in three's lambert shader", () => {
  const lib = THREE.ShaderLib.lambert;
  expect(lib.fragmentShader).toContain("#include <alphamap_fragment>");
  const sh = shaderOf(lib);
  run(wireMaterial(), sh);
  expect(sh.vertexShader).toContain("attribute vec3 wireEdge;");
  expect(sh.vertexShader).toContain("uniform float wirePx;");
  expect(sh.vertexShader).toContain("vWireStrength = 1.0 / scale;");
  expect(sh.fragmentShader).toContain("diffuseColor.a *= vWireStrength;");
  expect(sh.fragmentShader).toContain("varying float vWireStrength;");
});

test("a patch whose target is missing leaves the shader unchanged, which these tests catch", () => {
  const sh: Sh = { uniforms: {}, vertexShader: "void x() {}", fragmentShader: "void x() {}" };
  run(wireMaterial(), sh);
  expect(sh.fragmentShader).not.toContain("vWireStrength");
});
