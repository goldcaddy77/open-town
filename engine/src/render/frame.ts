// One frame: the near plane follows the camera's height above the ground, then a single render call.
import type * as THREE from "three";

export const NEAR_RATIO = 0.05;
export const NEAR_MIN_M = 0.1;
export const NEAR_MAX_M = 20;

/** 0.05 times the height above the ground, never below 0.1 m or above 20 m. */
export function cameraNear(heightM: number): number {
  const h = Number.isFinite(heightM) ? heightM : 0;
  return Math.min(NEAR_MAX_M, Math.max(NEAR_MIN_M, NEAR_RATIO * h));
}

/** Sets camera.near from the height above `groundY`, then draws the scene with one `renderer.render`. */
export function renderFrame(
  renderer: Pick<THREE.WebGLRenderer, "render">,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  groundY = 0,
): void {
  const near = cameraNear(camera.position.y - groundY);
  if (near !== camera.near) {
    camera.near = near;
    camera.updateProjectionMatrix();
  }
  renderer.render(scene, camera);
}
