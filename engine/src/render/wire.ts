// The wire material: three's Lambert shader with each vertex thickened to one pixel and its alpha faded by the
// share of a pixel it covers. Shader patches live in this folder only.
import * as THREE from "three";
import { addShaderPatch } from "./shared";

export const WIRE_RADIUS_M = 0.03;

/** Metres one canvas pixel spans at `distance`, for a canvas `heightPx` high and a vertical view of `fovDeg`. */
export function pixelSpanM(distance: number, heightPx: number, fovDeg: number): number {
  return (2 * distance * Math.tan((fovDeg * Math.PI) / 360)) / heightPx;
}

/** Shared by every wire material; the viewer sets it from the canvas and camera. */
const wireView = {
  pixelPerM: { value: pixelSpanM(1, 1170, 60) },
};

/** Tell the wires the canvas height in drawing-buffer pixels and the camera's vertical view in degrees. */
export function setWireView(heightPx: number, fovDeg: number): void {
  wireView.pixelPerM.value = pixelSpanM(1, Math.max(1, heightPx), fovDeg);
}

/** A wire material that thickens each vertex to one pixel and fades its alpha by the share of a pixel it covers (the width maths is in recipes/prop.ts). */
export function wireMaterial(): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ color: "#1d1d1f", transparent: true, depthWrite: false });
  return addShaderPatch(m, "wire", (sh) => {
    sh.uniforms.wirePx = wireView.pixelPerM;
    sh.vertexShader = sh.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute vec3 wireEdge;
uniform float wirePx;
varying float vWireStrength;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
{
  float r = ${WIRE_RADIUS_M.toFixed(4)};
  vec3 centre = position - wireEdge * r;
  float px = distance(cameraPosition, (modelMatrix * vec4(centre, 1.0)).xyz) * wirePx;
  float scale = max(1.0, px / (1.5 * r));
  transformed += wireEdge * r * (scale - 1.0);
  vWireStrength = 1.0 / scale;
}`,
      );
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vWireStrength;")
      .replace(
        "#include <alphamap_fragment>",
        "#include <alphamap_fragment>\n  diffuseColor.a *= vWireStrength;",
      );
  });
}
