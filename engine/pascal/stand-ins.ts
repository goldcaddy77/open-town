// @ts-nocheck
// Written here, not copied: what stands in for the parts of Pascal that scripts/copy-pascal.ts leaves
// out (its STAND_INS list says which and why). The script fails when a name here is missing or unused.

// The editor's live state. Nothing is being dragged, sculpted or previewed in a build, so it is empty.
const EMPTY = new Map();
export const livePreviewsVisible = () => false;
export const getDrawnNode = (node) => node;
export const useDrawnOverrides = { getState: () => ({ overrides: EMPTY }) };
export const useDrawnTransforms = { getState: () => ({ transforms: EMPTY, get: () => undefined }) };
export const useDrawnTerrain = {
  getState: () => ({ strokes: EMPTY, remoteStrokes: EMPTY, fieldOf: () => undefined }),
};
const NO_NODES = {};
export const useScene = {
  getState: () => ({ nodes: NO_NODES, collections: NO_NODES }),
  document: { retainedView: () => ({ nodes: NO_NODES }), transient: { shown: () => ({}) } },
};
/** Reads a mesh already on the editor's screen; there is no screen. */
export const createNodeTopSurfaceHeightSampler = () => null;

/** Pascal's texture library. Its pictures are outside the MIT licence, so no finish here has one. */
export const MATERIAL_CATALOG = [];

// Kinds left out. The entry point refuses them by name before any of these could run.
const leftOut = (kind) => () => {
  throw new Error(`Pascal's ${kind} code is not in this copy`);
};
export const buildPlainCabinetGeometry = leftOut("cabinet");
export const buildPlainDuctFittingGeometry = leftOut("duct-fitting");
export const buildPlainDuctSegmentGeometry = leftOut("duct-segment");
export const buildPlainDuctTerminalGeometry = leftOut("duct-terminal");
export const buildPlainElevatorGeometry = leftOut("elevator");
export const buildPlainHvacEquipmentGeometry = leftOut("hvac-equipment");
export const buildPlainImportedMeshGeometry = leftOut("imported-mesh");
export const buildPlainLawnGeometry = leftOut("lawn");
export const buildPlainLeanToExtensionGeometry = leftOut("lean-to-extension");
export const buildPlainLinesetGeometry = leftOut("lineset");
export const buildPlainLiquidLineGeometry = leftOut("liquid-line");
export const buildPlainPipeFittingGeometry = leftOut("pipe-fitting");
export const buildPlainPipeSegmentGeometry = leftOut("pipe-segment");
export const buildPlainPipeTrapGeometry = leftOut("pipe-trap");
export const buildPlainPlantingGeometry = leftOut("planting");
export const buildPlainProceduralGeometry = leftOut("procedural");
export const buildPlainShelfGeometry = leftOut("shelf");
export const buildPlainBoxVentGeometry = leftOut("roof-vent");
export const buildPlainEyebrowVentGeometry = leftOut("roof-vent");
export const buildPlainRidgeVentGeometry = leftOut("roof-vent");
export const buildPlainTurbineVentGeometry = leftOut("roof-vent");
export const ridgeVentSegmentLocalPose = leftOut("roof-vent");
export const ELEMENT_RECIPE_IDS = [];
export const buildElementRecipe = leftOut("element");
export const buildPlainElementGeometry = leftOut("element");
export const leanToParentLocalPoseMatrix = leftOut("lean-to-extension");
export const resolveEffectiveLeanTo = leftOut("lean-to-extension");
export const resolveLeanToGeometryDependenciesForNodes = leftOut("lean-to-extension");
export const resolveElevatorGeometryDependenciesForNodes = leftOut("elevator");
export const resolveLawnGeometryDependenciesForNodes = leftOut("lawn");
export const resolvePlantingGeometryDependenciesForNodes = leftOut("planting");

// Types of the editor's plug-in registry, which mention React components.
export type AnyNodeDefinition = any;
export type Capabilities = any;
export type CutsContext = any;
export type DuplicateSubtreeCloneArgs = any;
export type FloorPlacedConfig = any;
export type FloorPlacedFootprint = any;
export type FloorPlacedFootprintContext = any;
export type FrameContext = any;
export type GeometryContext = any;
export type InspectorExtension = any;
export type LiveTransform = any;
export type NodeRegistry = any;
export type ReferenceDeclaration = any;
export type ReferenceDeletePolicy = any;
export type ReferenceNamespace = any;
export type ReferencePresetPolicy = any;
export type ReferenceRole = any;
export type RegisteredNodeDefinition = any;
export type RoofsCapability = any;
export type SceneApi = any;
export type SlotDeclaration = any;
