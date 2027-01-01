// The wire material: three's Lambert shader with each vertex thickened to one pixel and its alpha faded by the
// share of a pixel it covers. Shader patches live in this folder only.
import * as THREE from "three";
import { addShaderPatch } from "./shared";

/** Thickness each kind of wire is drawn at up close, metres: power lines and house drops thin, the communication cable a little thicker. */
export const WIRE_WIDTH_M = { power: 0.02, drop: 0.02, communication: 0.04 } as const;

/** The colour every wire is drawn in: a dark gray, not black. */
export const WIRE_COLOR = "#56585c";

/** The width group a span belongs to; an unknown or missing kind draws as a power line. */
export function wireWidthM(kind: unknown): number {
  if (kind === "communication") return WIRE_WIDTH_M.communication;
  if (kind === "service_drop") return WIRE_WIDTH_M.drop;
  return WIRE_WIDTH_M.power;
}

/** Radius of the three-sided tube whose thinnest view, 1.5 radii, is `widthM`. */
export function wireRadiusM(widthM: number): number {
  return widthM / 1.5;
}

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
  const m = new THREE.MeshLambertMaterial({ color: WIRE_COLOR, transparent: true, depthWrite: false });
  return addShaderPatch(m, "wire", (sh) => {
    sh.uniforms.wirePx = wireView.pixelPerM;
    sh.vertexShader = sh.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute vec3 wireEdge; // the radial from the centreline, as long as the wire's radius
uniform float wirePx;
varying float vWireStrength;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
{
  float r = length(wireEdge);
  vec3 centre = position - wireEdge;
  float px = distance(cameraPosition, (modelMatrix * vec4(centre, 1.0)).xyz) * wirePx;
  float scale = max(1.0, px / (1.5 * r));
  transformed += wireEdge * (scale - 1.0);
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
