// The adapter between the `water` look and Open Cambridge's river water (`viewer/memorial-water.mjs`, MIT, credited in
// NOTICE.md): their shader, their wave picture, their shore mask. Their file stays where it is and is loaded only when a
// water is in view (`loadTheirWater`), so the opening download does not carry it. Their scene is in the survey's unit and ours is in
// metres: the outlines and trees are converted here, and the shader scales its positions the same way (marked in their file).
import * as THREE from "three";
import { FOOT_M } from "../adapters/frame";

/** Their scene's units in a metre (they draw in the survey's own unit): the outlines and trees are scaled by it here, and their shader by the same factor (marked in their file). */
export const THEIR_UNITS_PER_METRE = 1 / FOOT_M;

/** A ripple: direction in the ground plane (x, z), wavelength in metres, speed in metres a second, share of the height. */
export const RIPPLES = [
  { dx: 0.8, dz: 0.6, wavelengthM: 3.1, speedMps: 0.9, share: 0.5 },
  { dx: -0.4, dz: 0.92, wavelengthM: 1.7, speedMps: 0.7, share: 0.3 },
  { dx: 0.95, dz: -0.3, wavelengthM: 0.9, speedMps: 0.5, share: 0.2 },
] as const;
/** The tallest a ripple rises in full wind, metres: the height a boat floats at, beside the waves the shader draws. */
export const RIPPLE_HEIGHT_M = 0.03;

export const unitOf = (r: (typeof RIPPLES)[number]) => {
  const len = Math.hypot(r.dx, r.dz);
  return [r.dx / len, r.dz / len] as const;
};

/** What the adapter uses of their module. */
export interface TheirWater {
  riverWater(): THREE.ShaderMaterial;
  setRiverConditions(
    conditions: { wind: number; from: number; flow: number; hour: number },
    light: string,
  ): void;
  setWaterSurvey(water: number[][][], trees: number[][]): void;
}

let loading: Promise<TheirWater> | null = null;
let loaded: TheirWater | null = null;

/** Their module, loaded once, the first time it is asked for. A separate chunk: nothing of it is in the opening download. */
export function loadTheirWater(): Promise<TheirWater> {
  loading ??= import("../../../viewer/memorial-water.mjs").then(
    (m) => {
      loaded = m as unknown as TheirWater;
      return loaded;
    },
    (error: unknown) => {
      // Forget the failed attempt, so a later ask tries again.
      loading = null;
      throw error;
    },
  );
  return loading;
}

/** Their module when it has loaded already, else null. */
export const theirWaterIfLoaded = (): TheirWater | null => loaded;

/** The waters of each layer drawn now, as their survey wants them: a polygon is its ring and its holes, in tenths of their unit. */
const surveys = new Set<WeakRef<{ water: number[][][]; trees: number[][] }>>();

/** An outline in local metres (east, north) as one flat ring in tenths of their unit. */
const flatRing = (ring: readonly (readonly [number, number])[]): number[] =>
  ring.flatMap(([e, n]) => [
    Math.round(e * THEIR_UNITS_PER_METRE * 10),
    Math.round(n * THEIR_UNITS_PER_METRE * 10),
  ]);

/** What to put in `mesh.userData` for a layer: its waters as outlines in metres, and the trees known near it. */
export function surveyOf(
  waters: readonly {
    ring: readonly (readonly [number, number])[];
    holes?: readonly (readonly (readonly [number, number])[])[];
  }[],
  trees: readonly (readonly [number, number])[] = [],
) {
  return {
    water: waters.map((w) => [flatRing(w.ring), ...(w.holes ?? []).map(flatRing)]),
    trees: trees.map(([e, n]) => [
      Math.round(e * THEIR_UNITS_PER_METRE * 10),
      Math.round(n * THEIR_UNITS_PER_METRE * 10),
    ]),
  };
}

/** Tell their shore mask about a layer's waters (and trees), joined with every other layer's still alive. */
export function registerSurvey(
  owner: THREE.Object3D,
  survey: ReturnType<typeof surveyOf>,
  theirs: TheirWater,
) {
  owner.userData.waterSurvey = survey;
  const mine = new WeakRef(survey);
  surveys.add(mine);
  const water: number[][][] = [];
  const trees: number[][] = [];
  for (const ref of surveys) {
    const s = ref.deref();
    if (!s) surveys.delete(ref);
    else {
      water.push(...s.water);
      trees.push(...s.trees);
    }
  }
  theirs.setWaterSurvey(water, trees);
}

/** The steady wind of a town with no setting for it, metres a second. */
export const DEFAULT_WIND_MPS = 4;

/**
 * Give their module the wind and the hour: one wind from the west at `windMps`, no current. The light is their look for
 * the hour (`lateNight` is moonlit; a low sun is `golden`, calmer), which sets how lively the water is.
 */
export function setConditions(theirs: TheirWater, windMps: number, elevationDeg: number, dark: boolean) {
  const [hour, light] = dark ? [23, "lateNight"] : elevationDeg < 12 ? [17, "golden"] : [13, "day"];
  theirs.setRiverConditions({ wind: windMps, from: 270, flow: 0, hour: hour as number }, light as string);
}

/** The look of the water before their module has loaded: one flat colour, the deep water of the day or night. */
export const placeholderMaterial = (deep: readonly [number, number, number]) =>
  new THREE.MeshBasicMaterial({
    color: new THREE.Color().setRGB(deep[0], deep[1], deep[2], THREE.LinearSRGBColorSpace),
    side: THREE.DoubleSide,
  });

/** Set the clock of a water mesh's material, seconds: their material when it is in, nothing while the flat colour shows. */
export function setWaterClock(material: THREE.Material, seconds: number) {
  if (material instanceof THREE.ShaderMaterial) material.uniforms.time!.value = seconds;
}
