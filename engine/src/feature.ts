// The feature contract. A feature is a folder under features/ with a `src/feature.ts` whose default
// export comes from defineFeature. The site finds every feature by a build-time glob, so adding
// one edits no core file; a town turns it on by listing its id in its town pack.
import type { CameraSpec, ReleaseManifest } from "@opentown/contracts";
import type * as THREE from "three";
import type { z } from "zod";
import type { Pad } from "./input";
import type { MapSettings } from "./ui/map-settings";

export type { Pad };

export interface InspectRow {
  key: string;
  label: string;
  value: string;
  /** "Measured, Town buildings layer", "Estimated", "Derived from assessor records"... */
  provenance: string;
  estimated: boolean;
}

/** One home in a building that holds several. */
export interface InspectHome {
  /** Its own address, e.g. "24 Elm St". */
  title: string;
  /** Unit, storeys and type, as known. */
  detail: string;
  /** The home on the side that was tapped (listed first). */
  tapped: boolean;
}

/** A part of a house under a tap: what it is, and how it is known. */
export interface PickedPart {
  id: string;
  /** "Window, front". */
  title: string;
  /** One plain sentence on how the part is known; an estimate always says "Estimated". */
  how: string;
  estimated: boolean;
}

export interface Inspection {
  entityId: string;
  layer: string;
  title: string;
  rows: InspectRow[];
  notes: string[];
  /** Every home in the building, the tapped one first, when it holds more than one. */
  homes: InspectHome[];
  /** The part that was tapped, when the tap landed on one; the panel shows it before the house. */
  part?: PickedPart;
}

export interface Hit {
  entityId: string;
  layer: string;
  /** Local metres. */
  point: [number, number, number];
  /** The window, door or other part of a described house under the pixel. */
  part?: PickedPart;
}

/** What the round map draws, in local metres (east, north): the outlines the town's own layers hold. */
export interface MapShapes {
  /** Street centre lines, each with the width of its surface. */
  roads: { line: [number, number][]; width: number }[];
  /** One outline for each building. */
  buildings: [number, number][][];
  /** One outline for each body of water. */
  water: [number, number][][];
}

/** A rider going fast enough that the street ahead must be asked for before they get there: a car or a bike. */
export interface Rider {
  e: number;
  n: number;
  /** The way the rider faces, radians clockwise from north. */
  headingRad: number;
  speedMps: number;
}

/** Everything a feature may touch. */
export interface FeatureContext {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** The town frame: local metres, east (x), up (y), south (z = -north). */
  town: { manifest: ReleaseManifest; settings: Record<string, unknown> };
  clock: {
    now(): number;
    /** Seconds since the last frame, clamped. */
    dt(): number;
  };
  input: {
    /** Look delta in radians since the last frame (drag or mouse). */
    look(): [number, number];
    /**
     * Movement intent: forward, right, at most 1 long. Keys alone give WALK_INTENT, keys with Shift
     * or the thumb stick at its rim give 1 (a run).
     */
    axes(): [number, number];
    /** Taps since the last frame, in canvas pixels. */
    taps(): { x: number; y: number }[];
    /** True while the pad `id` (see `setPads`) is held by a thumb or one of its keys; a bare key name (`escape`) also works. */
    held(name: string): boolean;
    /** Puts held pads on screen in place of the walking stick (null brings the stick back). Each pad names its own keys. */
    setPads(pads: Pad[] | null): void;
  };
  modes: {
    /** Ends this mode and puts the base mode (walk) back, standing at `to`. */
    leave(to: CameraSpec): void;
  };
  query: {
    /** Ground height at a point, metres. Through the Ground module (flat base lowered by cuts). */
    groundHeight(e: number, n: number): number;
    /** Moves a walker from (e, n) by (de, dn) without passing through any solid, metres. */
    move(e: number, n: number, de: number, dn: number): [number, number];
    /** The drawn height of the water at a point (its level plus the ripple now), metres; null where there is no water. */
    waterHeightAt(e: number, n: number): number | null;
    inside(e: number, n: number): boolean;
    /** Whether a straight step from one point to another crosses a deep retaining wall (the walls that stop a walker), metres. */
    blocks(from: [number, number], to: [number, number]): boolean;
    /** Whether a point is inside the town's published area (a town with no outline is all area). */
    inArea(e: number, n: number): boolean;
    /**
     * The highest roof or crown of a thing of `kind` (any kind when absent) whose outline lies within `radiusM` of the
     * point (0 asks what stands right there), metres above the datum like `groundHeight`; null where nothing does.
     * What a flyer keeps out of: the walker's `move` knows footprints only.
     */
    obstacleTop(e: number, n: number, radiusM: number, kind?: "building" | "tree"): number | null;
    /**
     * Whether `obstacleTop` knows this place: false where a streamed town's square has no built street yet, so a null
     * answer there means "not known", not "nothing here". Always true in a town that is loaded whole.
     */
    obstaclesKnown(e: number, n: number): boolean;
    nearestRoadPoint(
      e: number,
      n: number,
    ): { e: number; n: number; bearing_deg: number; name: string } | null;
    /** What is under a canvas pixel. */
    pick(x: number, y: number): Hit | null;
    /**
     * What is known about an entity. With the tapped point (local metres), a house holding several
     * homes lists the home on that side first.
     */
    inspect(entityId: string, point?: readonly number[], part?: PickedPart): Inspection | null;
  };
  ui: {
    showInspection(i: Inspection | null): void;
    setHint(text: string | null): void;
    /** One button on screen beside the controls ("Leave boat"); null removes it. */
    setAction(action: { label: string; run(): void } | null): void;
  };
  /** What a small map on the page needs. Nothing here draws in 3D. */
  map: {
    /** The 2D surface the page gives the round map; null where there is none (a proof render, or a page without one). */
    surface: HTMLCanvasElement | null;
    /** Whether the scene is lit as night. */
    dark: boolean;
    /** What the person asked of the map now (radius, size, shown, turns); read every frame, so a change shows at once. */
    settings(): MapSettings;
    /** The outlines loaded now. Cheap to call; it returns the same object until `revision` changes. */
    shapes(): MapShapes;
    /** A number that changes when `shapes` does (a square of a streamed town came in). */
    revision(): number;
    /**
     * Says which part of the town the map draws next: a disc round a point in local metres, or "whole". A streamed
     * town reads the outlines of those squares now (nearest first, a few files at a time) and `shapes` fills in as
     * they arrive; a town loaded whole ignores it. Cheap to call every frame. "whole" reads the town's rough files
     * (one for each superchunk), which `overview` holds; it does not read the near squares.
     */
    need(part: { e: number; n: number; radiusM: number } | "whole"): void;
    /**
     * The streets, buildings and water of the whole town for the overhead map, from the rough files in a streamed
     * town (after `need("whole")`), and the town's own layers in one loaded whole. Near squares loading never changes
     * it; `revision` changes only when another rough file arrives.
     */
    overview(): { shapes: MapShapes; revision: number };
    /** The town's outline in local metres (east, north): one ring for each part; empty for a town with none. */
    outline(): [number, number][][];
    /**
     * Says where a fast rider is, at their speed and heading, or null when they are walking. A streamed town then asks
     * for the tiles of the squares they can reach in the next seconds along its roads, and draws each of them as a full
     * street (with its walls) before they arrive. The roads it follows are read for it. Cheap to call every frame;
     * a town loaded whole ignores it.
     */
    lookAhead(rider: Rider | null): void;
    /**
     * Whether the square holding a point has its full street, and so its walls, drawn: a rider there meets every house
     * with its wall. False while it is being made; true at once in a town loaded whole, in a square known to hold
     * nothing, and in one whose street cannot be had. A fast rider stops short of a square where this is false.
     */
    streetIn(e: number, n: number): boolean;
    /** Whether the town shows a past moment, not today: its full streets are hidden then. */
    past(): boolean;
    /** The area's extent in local metres. */
    extent(): { minE: number; maxE: number; minN: number; maxN: number };
    /** The view now: street level, or the overhead map. */
    view(): "street" | "map";
    /**
     * Where you are, in local metres, with the way you face (radians clockwise from north). At street level that is
     * the walker; overhead it is the ground point in the middle of the screen.
     */
    focus(): { e: number; n: number; headingRad: number };
    /** Taps on the round map since the last call. A drag that starts on it turns the view and is not counted. */
    tapped(): number;
    /** Opens the overhead view above where the walker stands, facing the same way. */
    openOverhead(): void;
  };
  /** Requests a re-render (the loop renders on demand when nothing moves). */
  invalidate(): void;
}

export interface FeatureInstance {
  /**
   * Starts the mode at `start`. A mode other than the base one is entered where the town lists a start point
   * for it (setting `<id>.start_points`, see start-points.ts), and stands on the ground there.
   */
  enter(start: CameraSpec): void;
  /** Returns true while something is still moving, so the loop keeps rendering. */
  update(dt: number): boolean;
  exit(): void;
  /**
   * Ends the mode the way its own "leave" button does, putting the walker down. Called when someone picks another
   * mode from the switcher; a mode without it is left where the camera is.
   */
  leave?(): void;
}

/** Where the walker is when the switcher asks whether a mode can be used. */
export interface ModeHere {
  /** Local metres. */
  e: number;
  n: number;
  /** The town's start point for this mode within reach of here (a dock for a boat), or null. */
  startPoint: { e: number; n: number } | null;
}

/**
 * What the mode switcher knows about a mode without loading its code. It lives beside the feature in
 * `src/mode.ts`, a file of its own so the switcher can list modes while the mode's code waits for a pick.
 */
export interface ModeInfo {
  /** The feature's id. */
  id: string;
  /** What a person calls it: "Walk", "Row". */
  name: string;
  /** The icon as SVG path data on a 24 by 24 grid, drawn as an outline, one string for each path. */
  icon: string[];
  /** Whether it can be used from here now; a boat only near water it can get into. */
  usable(here: ModeHere): boolean;
}

export function defineMode(info: ModeInfo): ModeInfo {
  return info;
}

export interface FeatureDefinition<S extends z.ZodTypeAny = z.ZodTypeAny> {
  id: string;
  kind: "mode" | "panel";
  title: string;
  settings?: S;
  /**
   * The mode moves on water. In a streamed town the viewer then reads the whole outline of the pond round the start
   * point when the button is tapped, before `enter`, and `query.waterHeightAt` answers only where that outline is known.
   */
  water?: boolean;
  /** The mode knows only today's town: it cannot start while a past moment is shown, and ends when one is opened (`map.past`). */
  todayOnly?: boolean;
  setup(ctx: FeatureContext, settings: z.infer<S>): FeatureInstance;
}

export function defineFeature<S extends z.ZodTypeAny>(def: FeatureDefinition<S>): FeatureDefinition<S> {
  return def;
}
