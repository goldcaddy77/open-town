// The era look for the surface tiles of a town's walls and roofs: the same three levels as the chunk
// material (1 clay massing, 2 textured walls with flat-colour roofs, 3 textured walls and shingle roofs),
// driven by the shared era uniforms, so the tiles follow the era slider like the rest of the town.
import type * as THREE from "three";
import { addShaderPatch, type SharedUniforms, sharedUniforms } from "./shared";

const TILE_ERA_GLSL = /* glsl */ `
uniform highp uint uTileEra;
uniform highp uint uTileEraFrom;
uniform highp float uTileEraBlend;
const vec3 TILE_CLAY_WALL = vec3(0.62, 0.58, 0.52);
const vec3 TILE_CLAY_ROOF = vec3(0.5, 0.46, 0.42);
vec3 tileEraAt(highp uint era, vec3 tint, vec3 textured, bool roof) {
  highp uint level = era & 255u;
  if (level < 2u) return mix(roof ? TILE_CLAY_ROOF : TILE_CLAY_WALL, tint, 0.12);
  if (roof && level < 3u) return tint;
  return textured * tint;
}
vec3 tileEra(vec3 tint, vec3 textured, bool roof) {
  vec3 to = tileEraAt(uTileEra, tint, textured, roof);
  if (uTileEraBlend >= 1.0) return to;
  return mix(tileEraAt(uTileEraFrom, tint, textured, roof), to, uTileEraBlend);
}
`;

/** Puts the era look on a tiled wall or roof material (one with vertex colours and a tile map). */
export function eraTile<M extends THREE.Material>(
  material: M,
  roof: boolean,
  shared: Pick<SharedUniforms, "era" | "eraFrom" | "eraBlend"> = sharedUniforms,
): M {
  return addShaderPatch(material, roof ? "tile-era-roof" : "tile-era-wall", (sh) => {
    Object.assign(sh.uniforms, {
      uTileEra: shared.era,
      uTileEraFrom: shared.eraFrom,
      uTileEraBlend: shared.eraBlend,
    });
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>\n${TILE_ERA_GLSL}`)
      .replace(
        "#include <color_fragment>",
        `diffuseColor.rgb = tileEra(vColor.rgb, diffuseColor.rgb, ${roof ? "true" : "false"});`,
      );
  });
}
