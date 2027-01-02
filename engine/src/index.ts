export * as THREE from "three";
export { tierFor } from "./compiler/mesh";
export { decode, HouseLod, type HouseManifest, loadHouse } from "./compiler/read";
export * from "./feature";
export { type Cut, Ground, type Pt as GroundPt } from "./ground";
export { WALK_INTENT } from "./input";
export { inspectFeature } from "./inspect";
export { loadTown, PageOutOfDate } from "./loader";
export type { TilePattern } from "./materials";
export { listModes, type ModeEntry } from "./modes";
export { defineRecipe, recipes } from "./recipes";
export { ERA_EXTRAS, ERA_LOOK, ERA_MAX, ERA_MIN, EraRamp, eraUniform } from "./render/eras";
export { setEraLevel, sharedUniforms } from "./render/shared";
export * from "./scene";
export {
  baseFeatureId,
  PANEL_FEATURE_IDS,
  START_RADIUS_M,
  type StartPoint,
  startPointNear,
  startPointsOf,
} from "./start-points";
export { type Pond, readPond } from "./streaming/pond";
export { FirstViewFailed } from "./streaming/tiles";
export {
  patternOf,
  shellColours,
  splitAtHeights,
  surfaceMaterial,
  surfaceTileSize,
  surfaceUVs,
} from "./surface";
export * from "./ui/map-settings";
export * from "./ui/timeline";
export { applyPose, cameraSpecOf, poseOf, spotBefore, viewLink } from "./view-report";
export { createViewer, type ViewerOptions, type ViewerPerf, type ViewerStats } from "./viewer";
export { installWorker } from "./worker/chunk-builder";
