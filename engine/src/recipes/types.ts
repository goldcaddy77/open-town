// The recipe contract. A recipe turns one layer's published features into scene objects, plus what
// the walk needs from them: solids to collide with and paths to walk along. A layer names its
// recipe in data; a new look is a new recipe, written once and reused by every layer that wants it.
import type { ChunkFeature, Projector, RenderSpec } from "@opentown/contracts";
import type * as THREE from "three";
import type { PickedPart } from "../feature";
import type { LoadedModel } from "../house/model";
import type { WaterHolder } from "../streaming/waters";
import type { Way } from "../way";
import type { BuiltChunk, Triangles } from "../worker/chunk-builder";

export interface RecipeContext {
  frame: Projector;
  settings: Record<string, unknown>;
  /** Shared materials from the carried finishes module, keyed by name. */
  materials: Record<string, { mat: THREE.Material; w: number; h: number }>;
  /** A small, stable integer from a string, for deterministic variety. */
  hash(s: string): number;
  /** Lower quality for phones: fewer shadow casters, simpler props. */
  lowPower: boolean;
  /** Ground height at a local point, metres (east, north); things are placed on it. */
  groundHeight(e: number, n: number): number;
  /** Base ground height, before driveway cuts, metres. Streets and curbs follow it. */
  baseHeight?(e: number, n: number): number;
  /** The scan itself, with no cut, way, lot or water: a pond's level is the height of its low shore here. */
  scanHeight?(e: number, n: number): number;
  /** Where a person, pole, hydrant or sign stands: the land, or the top of a curb or sidewalk. Props use it. */
  standHeight?(e: number, n: number): number;
  /** The roads' own heights, by feature id and line (`id#0`): the ground gives way to these. Strips build their own with none. */
  ways?: ReadonlyMap<string, Way>;
  /** The height each finished model stands at, by feature id: what fits its walk and drive to the street. */
  modelStands?: ReadonlyMap<string, number>;
  /** Driveway outlines in local metres: a road's curb drops where one crosses it. */
  driveways?: readonly (readonly (readonly [number, number])[])[];
  /** The ground draws flat paving itself (it is part of the land, split along each outline): `surface` draws only water. */
  groundPaves?: boolean;
  /** The scene's own sun, as it lights the town: a look that reflects the sky follows it. Unit vector in scene axes. */
  /** The scene is drawn at night: water shows a night sky and no sun. */
  dark?: boolean;
  /** In a streamed town: the square's hold on the page's bodies of water, so a lake in several squares is drawn once. */
  waters?: WaterHolder;
  daylight?: { sunDir: readonly [number, number, number]; elevationDeg: number };
  /** Where trees are known, local metres (east, north): the water look reflects them at its shore; parked cars keep clear of them. */
  trees?: readonly (readonly [number, number])[];
  /** Finished house models by feature id: each is drawn instead of its building's estimated shape. */
  models?: ReadonlyMap<string, LoadedModel>;
}

/** A footprint the walker cannot enter, as a ring in local metres. */
export interface Solid {
  id: string;
  ring: [number, number][];
}

/**
 * A roof or a crown a flyer must keep out of, standing on the scene's ground: its outline in local metres, and the
 * highest point, metres above the datum like the scene's own heights. A tree's outline is its crown's footprint.
 */
export interface Obstacle {
  id: string;
  kind: "building" | "tree";
  ring: [number, number][];
  top: number;
}

/** A walkable centreline in local metres. */
export interface Walkway {
  id: string;
  name: string;
  line: [number, number][];
}

/** One piece of a layer's far detail, built after the first frame. */
export interface DeferredJob {
  /** Arrays for the chunk builder, which a module worker can turn into buffers; absent for work that is the main thread's. */
  chunk?: { tris: Triangles; eye: [number, number, number] };
  /** Makes the meshes on the main thread, from the worker's buffers when they came back, else building them itself. */
  finish(built?: BuiltChunk): Built["pickables"];
  /** True when the job changes a mesh already standing, so a draw is wanted even when it hands out no new mesh. */
  touches?: boolean;
}

/** Meshes a recipe left to build after the first frame. */
export interface Deferred {
  /** Jobs not yet handed out. */
  remaining(): number;
  /** The job nearest `focus` (x and z of the scene, metres), or null when none is left. */
  next(focus: [number, number]): DeferredJob | null;
  /** The main-thread path (no worker): builds the nearest jobs until `budgetMs` is spent, at least one; returns what to pick. */
  step(budgetMs: number, focus: [number, number]): Built["pickables"];
}

export interface Built {
  object: THREE.Object3D;
  /** For picking: which feature a mesh triangle (or an instanced mesh's instance) belongs to. */
  pickables: {
    mesh: THREE.Mesh;
    owner(faceIndex: number): number;
    /** The part of a described house a triangle belongs to, when it belongs to one. */
    part?(faceIndex: number): PickedPart | null;
    /** What bare ground this mesh is (road, sidewalk, curb), when it is a surface rather than a thing. */
    surface?: string;
  }[];
  features: ChunkFeature[];
  /** Cell meshes built later, in slices; `ready` waits for them. */
  deferred?: Deferred;
  solids?: Solid[];
  /** What a flyer must keep out of: roofs and crowns (the walker's `solids` are footprints only). */
  obstacles?: Obstacle[];
  walkways?: Walkway[];
  /** Moves a look with the clock (seconds); true when something in view changed, so a frame is drawn. Costs nothing out of view. */
  animate?(seconds: number, camera: THREE.Camera): boolean;
  /** For a proof render, which never runs the frame loop: brings in what `animate` would (at clock 0) and resolves when it has. */
  settle?(camera: THREE.Camera): Promise<void>;
  /** The height of a drawn water at a point, metres, or null where there is none: what rowing asks. */
  waterHeightAt?(e: number, n: number): number | null;
}

/** A piece of a recipe's work that is not one feature: what it handled, in the unit its `name` says (triangles, instances). */
export interface RecipeStep {
  name: string;
  units: number;
  /** For a step that compares each road with its neighbours: how many other roads it compared. */
  pairs?: number;
}

export interface Recipe {
  name: string;
  build(features: ChunkFeature[], spec: RenderSpec, ctx: RecipeContext): Built;
  /**
   * The same build as a generator, for a caller that gives the page a turn between pieces: it yields the number of
   * features it has handled since its last yield, and returns what `build` returns. Only a recipe that can pause
   * between features (its meshes are made after the loop) has one.
   */
  steps?(
    features: ChunkFeature[],
    spec: RenderSpec,
    ctx: RecipeContext,
  ): Generator<number | RecipeStep, Built>;
}

/** A recipe written as steps: `build` is its steps run to the end. */
export function defineSteppedRecipe(r: {
  name: string;
  steps(
    features: ChunkFeature[],
    spec: RenderSpec,
    ctx: RecipeContext,
  ): Generator<number | RecipeStep, Built>;
}): Recipe {
  return {
    name: r.name,
    steps: r.steps,
    build(features, spec, ctx) {
      for (const it = r.steps(features, spec, ctx); ; ) {
        const n = it.next();
        if (n.done) return n.value;
      }
    },
  };
}

export function defineRecipe(r: Recipe): Recipe {
  return r;
}

/** Number attribute named by the spec (falling back to a standard key), or null. */
export function num(f: ChunkFeature, spec: RenderSpec, specKey: string, fallbackKey: string): number | null {
  const key = typeof spec[specKey] === "string" ? (spec[specKey] as string) : fallbackKey;
  const v = f.properties[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Each polygon of a feature in local metres (east, north): its outer ring and its holes (islands in a pond). */
export function polygonsOf(
  f: ChunkFeature,
  frame: Projector,
): { ring: [number, number][]; holes: [number, number][][] }[] {
  const g = f.geometry;
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  const local = (r: readonly (readonly number[])[]) =>
    r.map(([lon, lat]) => frame.toLocal(lon!, lat!, 0).slice(0, 2) as [number, number]);
  return polys.map((p) => ({ ring: local(p[0]!), holes: p.slice(1).map(local) }));
}

/** Outer rings of a polygon feature in local metres (east, north). */
export function ringsOf(f: ChunkFeature, frame: Projector): [number, number][][] {
  return polygonsOf(f, frame).map((p) => p.ring);
}

export function linesOf(f: ChunkFeature, frame: Projector): [number, number][][] {
  const g = f.geometry;
  const lines = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
  return lines.map((l) =>
    l.map(([lon, lat]) => frame.toLocal(lon!, lat!, 0).slice(0, 2) as [number, number]),
  );
}

export function pointOf(f: ChunkFeature, frame: Projector): [number, number] | null {
  const g = f.geometry;
  if (g.type !== "Point") return null;
  return frame.toLocal(g.coordinates[0]!, g.coordinates[1]!, 0).slice(0, 2) as [number, number];
}

/**
 * The standing trees a layer list knows of, as points in local metres: what a pond reflects on its shore. A felled tree
 * (`tree.standing` false) is left out, as the `tree` recipe leaves it out of the drawing.
 */
export function standingTreePoints(
  layers: readonly { key: string; render?: { recipe?: string } | null }[],
  featuresOf: (key: string) => readonly ChunkFeature[],
  frame: Projector,
): [number, number][] {
  return layers.flatMap((layer) =>
    layer.render?.recipe === "tree"
      ? featuresOf(layer.key).flatMap((f) => {
          const at = f.properties["tree.standing"] === false ? null : pointOf(f, frame);
          return at ? [at] : [];
        })
      : [],
  );
}

/** The poles and street furniture a layer list knows of, as points in local metres: what a parked car must not be drawn through. */
export function standingPostPoints(
  layers: readonly { key: string; render?: { recipe?: string } | null }[],
  featuresOf: (key: string) => readonly ChunkFeature[],
  frame: Projector,
): [number, number][] {
  return layers.flatMap((layer) =>
    layer.render?.recipe === "pole" || layer.render?.recipe === "prop"
      ? featuresOf(layer.key).flatMap((f) => {
          const at = pointOf(f, frame);
          return at ? [at] : [];
        })
      : [],
  );
}

/** The outlines of the buildings a layer list knows of, in local metres: what a parked car must not be drawn through. */
export function standingFootprints(
  layers: readonly { key: string; render?: { recipe?: string } | null }[],
  featuresOf: (key: string) => readonly ChunkFeature[],
  frame: Projector,
): [number, number][][] {
  return layers.flatMap((layer) =>
    layer.render?.recipe === "building" ? featuresOf(layer.key).flatMap((f) => ringsOf(f, frame)) : [],
  );
}

/** The outlines of the driveways a layer list knows of, in local metres: where a parked car may stand, and the mouth it must not block. */
export function standingDrivewayRings(
  layers: readonly { key: string; entity_kind?: string }[],
  featuresOf: (key: string) => readonly ChunkFeature[],
  frame: Projector,
): [number, number][][] {
  return layers.flatMap((layer) =>
    layer.entity_kind === "driveway" ? featuresOf(layer.key).flatMap((f) => ringsOf(f, frame)) : [],
  );
}
