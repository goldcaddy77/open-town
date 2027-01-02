// The shader that draws a tree past the near ones as one picture of itself: Open Cambridge's `applyCrownViews`
// (`viewer/distant-trees.mjs`, MIT; see NOTICE.md), which turns a card to face the walker, picks the two nearest of
// the sheet's eight views and two heights, and lights it as a crown. Shader patching lives in this folder only.
import * as THREE from "three";
import { applyCrownViews } from "../../../viewer/distant-trees.mjs";
import type { CrownSheet } from "../recipes/crown-sheet";
import { addShaderPatch } from "./shared";

/**
 * Makes `material` draw as crown pictures from `sheet`. The trunk is bark brown whatever the tree's leaf tint is, and
 * every tree is fully drawn at once: the level swap is one step, not a screen-door fade.
 */
export function drawAsCrownViews(material: THREE.MeshLambertMaterial, sheet: CrownSheet): void {
  addShaderPatch(material, "crown-views", (shader) => {
    applyCrownViews(shader, sheet.texture);
    shader.uniforms.eye = { value: new THREE.Vector2() };
    shader.uniforms.reach = { value: new THREE.Vector2(-2, -1) };
    shader.vertexShader = shader.vertexShader.replace(
      "if (wood) {",
      "if (wood) { vColor.rgb = vec3(.31,.23,.17);",
    );
    // One uniform for every shader, so the picture reaches them all when it arrives.
    shader.uniforms.crownAtlas = sheet.uniform;
    // A mesh that sits off the scene's origin (a streamed tile) is seen from where the walker is in its own frame.
    shader.vertexShader = shader.vertexShader.replace(
      "vec3 sight = cameraPosition-centre;",
      "vec3 sight = cameraPosition-(modelMatrix*vec4(centre,1.)).xyz;",
    );
  });
}
