// The glow of the street lamps at night: one batch of soft halos drawn in a single call, and no real light source.
// It is Open Cambridge's own `afterRain` in its dry form (`viewer/rain.js`, MIT, credited in NOTICE.md), called as it is:
// `lampGlow` there is not exported, and the dry pass adds exactly that batch. Only the places come from here: the
// lamps the town's records give a lamp post (`lampHeads` on the pole and prop groups), never a guess.
import * as THREE from "three";
import { afterRain } from "../../../viewer/rain.js";

/**
 * Their halo size is worked in their own length unit; a metre is this many of it, so the drawing buffer height is scaled
 * back. Their fade distances (72 to 355) are read as metres here, so a halo lasts about three times as far as theirs: intended.
 */
const OC_UNITS_PER_M = 3.28084;

/** Anything that may carry lamps: a built layer's scene object. */
export interface LampSource {
  object: THREE.Object3D;
}

/** The lamp heads the sources carry, in one list; a source without any adds none. */
export function lampHeadsOf(sources: readonly LampSource[]): THREE.Vector3[] {
  return sources.flatMap((s) => (s.object.userData.lampHeads as THREE.Vector3[] | undefined) ?? []);
}

export interface LampGlow {
  /** Lights the lamps of these sources; a draw is rebuilt only when the set of lamps changed. Returns whether it did. */
  sync(sources: readonly LampSource[]): boolean;
  /** Call before each draw of the scene. */
  beforeDraw(camera: THREE.Camera): void;
  /** How many lamps are lit now. */
  count(): number;
  dispose(): void;
}

export function createLampGlow(scene: THREE.Object3D, renderer: THREE.WebGLRenderer): LampGlow {
  let holder: THREE.Group | null = null;
  let effect: ReturnType<typeof afterRain> | null = null;
  let heightUniform: { value: number } | null = null;
  let lit: THREE.Vector3[] = [];
  const size = new THREE.Vector2();
  const clear = () => {
    effect?.dispose();
    if (holder) scene.remove(holder);
    holder = null;
    effect = null;
    heightUniform = null;
  };
  return {
    sync(sources) {
      const heads = lampHeadsOf(sources);
      if (heads.length === lit.length && heads.every((h, i) => h === lit[i])) return false;
      clear();
      lit = heads;
      if (!heads.length) return true;
      holder = new THREE.Group();
      holder.name = "lamp-glow";
      // The dry pass with no glass and no ground to wet: it adds the halos and nothing else.
      const ground = new THREE.Group();
      ground.userData.lampHeads = heads;
      effect = afterRain(holder, renderer, ground, new THREE.Group(), null, null, false);
      const points = holder.children.find((c) => (c as THREE.Points).isPoints) as THREE.Points;
      heightUniform = (points.material as THREE.ShaderMaterial).uniforms.height as { value: number };
      // The map controls ray-cast the scene: a halo is no surface, and a press near one must reach the ground.
      points.raycast = () => {};
      scene.add(holder);
      return true;
    },
    beforeDraw(camera) {
      if (!effect || !heightUniform) return;
      effect.beforeDraw(camera);
      renderer.getDrawingBufferSize(size);
      heightUniform.value = size.y / OC_UNITS_PER_M;
    },
    count: () => lit.length,
    dispose() {
      clear();
      lit = [];
    },
  };
}
