import { expect, test } from "bun:test";
import * as THREE from "three";
import { chunkDepthMaterial, chunkMaterial } from "../src/render/chunk-mesh";
import { sharedUniforms, withSeqFilter } from "../src/render/shared";
import { wireMaterial } from "../src/render/wire";

// These run each onBeforeCompile patch against three's own shader text, not a stand-in. A patch whose
// target text three moved or renamed would otherwise change nothing and fail silently.

type Sh = { uniforms: Record<string, unknown>; vertexShader: string; fragmentShader: string };
const shaderOf = (lib: { vertexShader: string; fragmentShader: string }): Sh => ({
  uniforms: {},
  vertexShader: lib.vertexShader,
  fragmentShader: lib.fragmentShader,
});
const run = (m: THREE.Material, sh: Sh) => m.onBeforeCompile(sh as never, undefined as never);

/** The two pixels a chunk leaves out both belong to a crown picture (between its leaves, and its edge-on card): a wall or roof pixel always draws. */
function crownOnlyDiscard(fragment: string): void {
  expect(fragment.split("discard").length - 1).toBe(2);
  expect(fragment).toMatch(/if \(vLayer >= \d+u\) \{[^}]*if \(leaf\.a < 0\.5\) discard;/);
  expect(fragment).toMatch(/if \(vLayer >= \d+u\) \{\n {4}vec3 crownUp[^}]*crownGrain\)\) discard;/);
}

test("three's lambert shader still has every target the building colour patch replaces", () => {
  const lib = THREE.ShaderLib.lambert;
  for (const t of ["#include <common>", "#include <begin_vertex>"]) expect(lib.vertexShader).toContain(t);
  for (const t of ["#include <common>", "#include <map_fragment>"]) expect(lib.fragmentShader).toContain(t);
  const sh = shaderOf(lib);
  const tex = new THREE.Texture();
  run(
    chunkMaterial({
      time: tex,
      color: tex,
      facades: tex,
      crowns: { texture: tex, lowPower: false },
      shared: sharedUniforms,
    }),
    sh,
  );
  expect(sh.vertexShader).toContain("in uint aVersionIdx");
  expect(sh.vertexShader).toContain("vVersion = aVersionIdx;");
  expect(sh.fragmentShader).toContain("uniform highp sampler2D uColor;");
  expect(sh.vertexShader).toContain("versionVisible(versionAt(aVersionIdx))");
  crownOnlyDiscard(sh.fragmentShader);
  expect(sh.fragmentShader).not.toContain("#include <map_fragment>");
});

test("three's depth vertex shader still has the includes the shadow depth patch targets", () => {
  const sh = shaderOf(THREE.ShaderLib.depth);
  expect(sh.vertexShader).toContain("#include <common>");
  expect(sh.vertexShader).toContain("#include <begin_vertex>");
  run(chunkDepthMaterial({ time: new THREE.Texture(), seq: { value: 1 }, era: { value: 1 } }), sh);
  expect(sh.vertexShader).toContain("in uint aVersionIdx");
  expect(sh.vertexShader).toContain("versionVisible(versionAt(aVersionIdx))");
  expect(sh.fragmentShader).not.toContain("discard");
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
