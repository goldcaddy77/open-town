// The fixed cameras of every scene. `ortho-front` is straight on at the front of the scene.
// Right-handed like the engine: the street is at +z and the cameras look toward -z.
import type { Vec3 } from "./geometry";

export interface SceneCamera {
  name: "ortho-front" | "three-quarter" | "walk-eye";
  position: Vec3;
  target: Vec3;
  /** Height of the view in metres when orthographic. */
  ortho_height_m?: number;
  /** Width of the view in metres when orthographic: the view is never narrower than this. */
  ortho_width_m?: number;
}

/** Street width the walk-eye camera stands back by, metres. */
const ACROSS_M = 14;
const EYE_M = 1.6;

export function sceneCameras(min: Vec3, max: Vec3): SceneCamera[] {
  const cx = (min[0] + max[0]) / 2;
  const cz = (min[2] + max[2]) / 2;
  const mid: Vec3 = [cx, (min[1] + max[1]) / 2, cz];
  const span = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 1);
  return [
    {
      name: "ortho-front",
      position: [cx, mid[1], max[2] + span * 2],
      target: mid,
      ortho_height_m: (max[1] - min[1]) * 1.2,
      ortho_width_m: (max[0] - min[0]) * 1.2,
    },
    { name: "three-quarter", position: [cx - span, max[1] * 1.2 + 2, max[2] + span * 1.2], target: mid },
    { name: "walk-eye", position: [cx, EYE_M, max[2] + ACROSS_M], target: [cx, Math.min(max[1] / 2, 3), cz] },
  ];
}
