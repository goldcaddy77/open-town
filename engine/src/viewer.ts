// The viewer: loads a town's live release, builds every published layer with its recipe, lights it
// with the sun for the town's place and time, and runs the enabled mode feature (walk, for now).
// Nothing here knows about any particular town; everything comes from the release manifest.
import {
  type CameraSpec,
  CHUNK_M,
  decodeBinary,
  projector,
  readSkySetting,
  type ViewPick,
  type ViewTap,
} from "@opentown/contracts";
import * as THREE from "three";
import { materials as carriedMaterials, sky as carriedSky } from "../oc/finishes.js";
import { createWalls } from "../oc/roam.mjs";
import { runSlices } from "../oc/slices.mjs";
import { ringToTenths, toEngine, toMetres } from "./adapters/frame";
import { confine, insideArea } from "./bounds";
import type { HouseLod } from "./compiler/read";
import { planDriveway } from "./driveway";
import type {
  FeatureContext,
  FeatureDefinition,
  FeatureInstance,
  Hit,
  Inspection,
  MapShapes,
  ModeInfo,
  Rider,
} from "./feature";
import { Ground } from "./ground";
import { heightfield } from "./heightfield";
import {
  forgetUndrawn,
  type LoadedModel,
  modelDoubles,
  modelDrive,
  modelLot,
  readModel,
} from "./house/model";
import { createInput, TAP_MS, TAP_PX } from "./input";
import { inspectFeature } from "./inspect";
import { latestRun } from "./latest-run";
import {
  FAR_BOX_M,
  FAR_MAP_SIZE,
  FOLLOW_DEPTH_BIAS,
  FOLLOW_DEPTH_RANGE_M,
  mayRedraw,
  normalBiasM,
  resolveMoment,
  SHADOW_BOX_M,
  shadowBoxCentre,
  shadowMapSize,
} from "./lighting";
import {
  areaIndexOf,
  indexLinks,
  type LoadedArea,
  loadAreaIndex,
  loadPyramid,
  loadTown,
  PageOutOfDate,
  pickArea,
} from "./loader";
import { createMapMode, type MapMode } from "./map-mode";
import { addShapes, emptyShapes } from "./map-shapes";
import { listModes, type ModeEntry } from "./modes";
import { indexObstacles, type ObstacleIndex } from "./obstacles";
import { type Built, recipes } from "./recipes";
import { fnv } from "./recipes/hash";
import { HouseLevels } from "./recipes/house-levels";
import { CROWN_M, roadWays } from "./recipes/ribbon";
import { ShellLevels } from "./recipes/shell-levels";
import { PAVING_RANK, PAVING_RANK_OTHER, pavingsOf, watersOf } from "./recipes/surface";
import { TreeLevels } from "./recipes/tree";
import { linesOf, ringsOf, type Solid, standingTreePoints, type Walkway } from "./recipes/types";
import { attachBackdrop, farRoadOutlines } from "./render/backdrop";
import { chunkMaterial } from "./render/chunk-mesh";
import { ERA_MAX, precompile } from "./render/eras";
import { facadeTextures } from "./render/facade-atlas";
import { renderFrame } from "./render/frame";
import { HAZE_FAR_M, HAZE_NEAR_M, lawnMaterial, makeHaze } from "./render/lawn";
import { installNearShadow } from "./render/near-shadow";
import { eraMoving, setEraLevel, sharedUniforms, stepEra } from "./render/shared";
import {
  DRAWN_LIGHT,
  DRAWN_LIGHT_MIN_ELEVATION_DEG,
  hoursFromSolarNoon,
  type ImageLoader,
  loadDrawnSky,
  loadSky,
  skyForSun,
  towardSun,
} from "./render/sky";
import { createTimeTextures, packVersions, TIME_TEXTURE_WIDTH, WAVE_FULL } from "./render/time-texture";
import { setWindowSky, windowSkyFor } from "./render/window-glass";
import { setWireView } from "./render/wire";
import { roadFinder } from "./road-point";
import {
  type BufferDesc,
  FPS_WINDOW_MS,
  type FrameSample,
  geometryMemory,
  longestFrame,
  partsText,
  splitTriangles,
  type TextureDesc,
  textureMemory,
  walkRates,
} from "./scene/detail";
import {
  baseFeatureId,
  PANEL_FEATURE_IDS,
  type StartPoint,
  startPointNear,
  startPointsFor,
  startRefused,
} from "./start-points";
import { areaIndexFile, EarlyFiles, openingStreetFiles, roughFiles } from "./streaming/early";
import { landIsWhole, landMaterial, loadLand, TownLand } from "./streaming/land";
import { type Heading, NearStreets, nextTurn } from "./streaming/near";
import { TownOutlines } from "./streaming/outlines";
import { type Pond, readPond } from "./streaming/pond";
import { LOOK_AHEAD_S, MIN_REACH_MPS, RoadGraph, RoadLookAhead } from "./streaming/road-prefetch";
import { RoughOutlines } from "./streaming/rough-outlines";
import {
  buildStreet,
  cellOf,
  holdsStreet,
  type Street,
  type StreetFiles,
  type StreetLook,
} from "./streaming/street";
import {
  createStreamCache,
  createStreamQueues,
  createTownTiles,
  firstViewGate,
  followSeq,
  hasWebGL2,
  isSettled,
  PinnedFetch,
  pixelRatioFor,
  readResume,
  roughTownDrawn,
  STREAM_TIME_ROWS,
  saveResume,
  startSeq,
  TileSession,
  type TownTiles,
  VersionTable,
  watchContext,
} from "./streaming/tiles";
import { WaterBodies } from "./streaming/waters";
import { sunPosition } from "./sun";
import { Terrain } from "./terrain";
import { MAP_NORMAL, type MapSettings } from "./ui/map-settings";
import { beatsOf, TimeLapse } from "./ui/timeline";
import { applyPose, cameraSpecOf, createReporter, lazy, spotBefore } from "./view-report";
import { stepAshore } from "./water-edge";
import { WAY_SINK_M, type Way } from "./way";
import { type ChunkWorker, startChunkWorker } from "./worker/chunk-client";

/** 0.188 dropped PCFSoftShadowMap; PCFShadowMap with a 1 texel radius keeps edges close to the old soft look. */
const SHADOW_RADIUS = 1;
/**
 * Flat ground is one sheet, pushed back by a constant only: 0 for the slope term, a few steps of the depth buffer for
 * the rest. Measured with one sheet: 8, 12 and 16 keep the far road over the lawn, 4 is too small, and 20 and up
 * pushes the lawn behind the land 0.5 m under it, which breaks the guard in flat-ground.test.ts. 12 is the middle.
 */
export const FLAT_GROUND_OFFSET_FACTOR = 0;
export const FLAT_GROUND_OFFSET_UNITS = 12;

export interface ViewerOptions {
  canvas: HTMLCanvasElement;
  /** How long far detail may be built before the first frame, milliseconds (30 when absent); a browser test sets it to put the first frame at either end. */
  firstFrameMs?: number;
  /** False builds the far detail on this thread, in slices, as a page does where no worker starts. */
  worker?: boolean;
  dataBase: string;
  town: string;
  area?: string | null;
  /** Mode features found by the site's build-time glob, keyed by id. */
  features: Record<string, () => Promise<FeatureDefinition>>;
  ui: Omit<FeatureContext["ui"], "setAction">;
  stick?: HTMLElement | null;
  /** The round map's canvas, a corner of the page over the scene; without it the map panel does not run. A drag that starts on it looks around. */
  round?: HTMLCanvasElement | null;
  /** What the person asked of the round map now; read every frame. Without it the map has its normal values. */
  mapSettings?: () => MapSettings;
  /** Told once the round map is drawing, so the page shows it and lets go of the switch it replaces; never when it could not start. */
  onRoundReady?: () => void;
  /** Told when the round map (not the page's own switch) changed the view. */
  onView?: (view: "street" | "map") => void;
  /** Where held pads (oars) are drawn in place of the stick. */
  pads?: HTMLElement | null;
  /** The one action button: a mode's own ("Leave boat"); null clears it. */
  onAction?: (action: { label: string; run(): void } | null) => void;
  /** What each mode the build has says about itself (`features/<id>/src/mode.ts`), read without loading the mode's code. */
  modeInfos?: Record<string, ModeInfo>;
  /** Told when the switcher's list changes: the modes that can be used from here now, the running one marked. Empty while overhead. */
  onModes?: (list: ModeEntry[]) => void;
  /** Starts in this mode once the street is up (`?go=`), if the town and the build have it. */
  go?: string | null;
  /** Told when `go` named a mode that did not start (the town or the build lacks it, or it cannot be used), so the address can drop it. */
  onGoMissed?: () => void;
  /** Told when the running mode changes; `base` is true for the walking mode, the only one the map switch suits. */
  onMode?: (id: string, base: boolean) => void;
  /** `now` for the live sun, an ISO time for that moment; nothing for the default fixed summer afternoon. */
  time?: string | null;
  /** Fixed time (the default summer afternoon when absent) and camera, device pixel ratio 1, no animation: for proof and golden renders. */
  deterministic?: { time?: string | null; camera?: CameraSpec } | null;
  /** For browser tests that walk: pins the phone quality, pixel ratio 1 and a kept drawing buffer, whatever the host is. */
  stable?: boolean;
  /** Where to start instead of the area's start camera (a share link). */
  start?: CameraSpec | null;
  /**
   * A building a link names and gives no camera for. A streamed town reads where it stands before the first view and
   * opens there, so the squares round it are the first asked for and nothing round the area's usual spot is.
   */
  thing?: string | null;
  /** Put the camera exactly at `start` (height and roll too), as a link made by `report()` asks. */
  startExact?: boolean;
  /** The mode a link opens in; street level when absent. */
  startView?: "street" | "map";
  /** The calendar year the time-lapse opens on ("through the years"), as a link with `?year=` asks; also reported. */
  year?: number | null;
  onStats?: (s: ViewerStats) => void;
  /** A newer release than the one shown needs a newer page: the viewer has stopped drawing and the page should ask for a reload. */
  onOutOfDate?: (e: PageOutOfDate) => void;
  /** Daylight (the default) or a dim night, for the same scene. */
  lighting?: "light" | "dark";
  /** Compiled houses to stand on the town, at local metres (east, north). A null tier follows the walker's distance. */
  showcase?: { house: HouseLod; e: number; n: number; yaw_deg: number; tier: number | null }[];
  /** Ordered visual era level: 1 light massing, 2 textured walls with flat roofs, 3 textured walls and shingle roofs (default). */
  eraLevel?: number;
  /** Fetches the sky picture; the browser loader by default. For proof. */
  skyLoader?: ImageLoader;
  /** Measure memory, compile time and frame rate for the speed page. Off, nothing is counted. */
  perf?: boolean;
  /** An area of more chunks than this streams from the town's tile pyramid; unset, the release's own limit. A test sets it low. */
  streamOver?: number;
  /** How far from the walker a square shows its full street, metres; unset, `STREET_REACH_M`. A test sets it low, so a small invented town has squares out of reach. */
  streetReachM?: number;
  /** A flat sky of this colour in place of the painted one (a `#rrggbb`): a test sees where the ground lets the sky through. */
  skyColor?: string;
  /** Called, and then the open fails with `WebGL2Unavailable`, when the browser cannot draw: the page shows its 2D map. */
  onNoWebGL2?: () => void;
}

/** The browser has no WebGL2: the page shows a 2D map instead. */
export class WebGL2Unavailable extends Error {
  constructor() {
    super("This browser cannot draw the 3D town.");
    this.name = "WebGL2Unavailable";
  }
}

export interface ViewerStats {
  bytes: number;
  entities: number;
  triangles: number;
  drawCalls: number;
  fps: number;
  buildMs: number;
  /** Only with `perf`: what the speed page shows beyond the counts above. */
  perf?: ViewerPerf;
}

export interface ViewerPerf {
  /** Triangles in the picture, and in the shadow pass, where known. */
  pictureTriangles: number | null;
  shadowTriangles: number | null;
  compileMs: number | null;
  fpsMiddle: number | null;
  fpsSlow: number | null;
  textureMb: number | null;
  textureNote: string | null;
  geometryMb: number | null;
  homeTriangles: [number, number, number] | null;
  /** The longest frame of the last walk, milliseconds, and what ran in it; null before a walk. */
  longestFrameMs: number | null;
  longestFrameParts: string | null;
}

/** Bytes a pixel of a texture as three.js uploads it, from its format and type. */
function pixelBytes(t: THREE.Texture): number {
  if (t.format === THREE.DepthFormat || t.format === THREE.DepthStencilFormat) return 4;
  const channels =
    t.format === THREE.RedFormat || t.format === THREE.RedIntegerFormat
      ? 1
      : t.format === THREE.RGFormat || t.format === THREE.RGIntegerFormat
        ? 2
        : 4;
  const each =
    t.type === THREE.FloatType || t.type === THREE.UnsignedIntType || t.type === THREE.IntType
      ? 4
      : t.type === THREE.HalfFloatType || t.type === THREE.UnsignedShortType || t.type === THREE.ShortType
        ? 2
        : 1;
  return channels * each;
}

/** Every texture and render target the page holds, as what is uploaded; sizes that cannot be read are NaN. */
function textureDescs(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  lights: readonly THREE.DirectionalLight[],
): TextureDesc[] {
  const seen = new Set<THREE.Texture>();
  const out: TextureDesc[] = [];
  const add = (t: unknown) => {
    if (!(t instanceof THREE.Texture) || seen.has(t)) return;
    seen.add(t);
    const raw =
      t instanceof THREE.CubeTexture
        ? Array.isArray(t.image)
          ? (t.image as unknown[])[0]
          : undefined
        : t.image;
    const img = (raw ?? {}) as { width?: number; height?: number; depth?: number };
    out.push({
      width: img.width ?? Number.NaN,
      height: img.height ?? Number.NaN,
      bytesPerPixel: pixelBytes(t),
      mips: t.generateMipmaps,
      layers: t instanceof THREE.CubeTexture ? 6 : (img.depth ?? 1),
    });
  };
  const addMaterial = (mat: THREE.Material | undefined) => {
    if (!mat) return;
    for (const v of Object.values(mat)) add(v);
    const u = (mat as { uniforms?: Record<string, unknown> }).uniforms;
    if (u) for (const x of Object.values(u)) add((x as { value?: unknown }).value);
    const patched = mat.userData?.textures;
    if (Array.isArray(patched)) for (const x of patched) add(x);
  };
  add(scene.background);
  add(scene.environment);
  scene.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    for (const mat of Array.isArray(m) ? m : m ? [m] : []) addMaterial(mat);
    addMaterial((o as THREE.Mesh).customDepthMaterial);
  });
  for (const l of lights) {
    const map = l.shadow.map;
    if (map)
      out.push({
        width: map.width,
        height: map.height,
        bytesPerPixel: map.depthTexture ? 4 : 8,
        target: true,
      });
  }
  // The drawing buffer: colour and depth, once for each sample.
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  out.push({
    width: size.x,
    height: size.y,
    bytesPerPixel: 8,
    samples:
      renderer.capabilities.isWebGL2 && renderer.getContext().getContextAttributes()?.antialias ? 4 : 1,
    target: true,
  });
  return out;
}

/** Every vertex and index buffer the scene holds, once each. */
function bufferDescs(scene: THREE.Scene): BufferDesc[] {
  const seen = new Set<unknown>();
  const out: BufferDesc[] = [];
  const add = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null | undefined) => {
    if (!a) return;
    const buf = a instanceof THREE.InterleavedBufferAttribute ? a.data : a;
    if (seen.has(buf)) return;
    seen.add(buf);
    const arr = a instanceof THREE.InterleavedBufferAttribute ? a.data.array : a.array;
    const itemSize = a instanceof THREE.InterleavedBufferAttribute ? a.data.stride : a.itemSize;
    out.push({ count: a.count, itemSize, bytesPer: arr.BYTES_PER_ELEMENT });
  };
  scene.traverse((o) => {
    const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (g && !seen.has(g)) {
      seen.add(g);
      for (const a of Object.values(g.attributes)) add(a);
      add(g.index);
    }
    const inst = o as THREE.InstancedMesh;
    if (inst.isInstancedMesh) {
      add(inst.instanceMatrix);
      add(inst.instanceColor);
    }
  });
  return out;
}

/** How far the map camera keeps from a house wall, metres. */
const WALL_CLEARANCE_M = 0.6;
/** How long a tile waits for the land before it is made without it, milliseconds. */
const LAND_WAIT_MS = 8000;
/** The words while a water mode's pond is read, and the walker's message when it cannot be. */
export const POND_LOADING_LABEL = "Loading pond";
export const POND_FAILED_HINT = "Pond did not load. Try again.";
/** Said when a mode that knows only today's town is picked while a past moment is shown. */
export const PAST_HINT = "This is not available in a past year.";
/** The longest the page keeps its loading picture for the first houses and streets, milliseconds: a town that cannot show them is shown as it is. */
const FIRST_VIEW_WAIT_MS = 20000;
/** Frames in a row a streamed town must be complete for before it counts as at rest. */
const REST_FRAMES = 12;

/** Cells built before the first frame, and per slice after it, milliseconds. A slice stays well under a 50 ms task. */
const FIRST_FRAME_CELLS_MS = 30;
/** The ground within this far of the walker is built before the first frame; the rest after it, metres. */
const TERRAIN_NEAR_M = 120;
/** A first-frame allowance this large means "build everything first", as the proof render does. */
const EVERYTHING_FIRST_MS = 100_000;
const CELL_SLICE_MS = 8;
/** The most a slice of a walking ground step may take, milliseconds. */
const TERRAIN_SLICE_MS = 5;

/** How far round each point of a rider's reach its tiles are asked for, metres: past the next point and a street's own width. */
const AHEAD_SPHERE_M = 60;

/** Which way the camera faces on the map: a unit step east and north, or undefined when it looks straight up or down. */
export function headingOf(camera: THREE.Camera): Heading | undefined {
  const d = camera.getWorldDirection(new THREE.Vector3());
  const len = Math.hypot(d.x, d.z);
  return len < 1e-3 ? undefined : [d.x / len, -d.z / len];
}

export async function createViewer(opts: ViewerOptions) {
  // Asked of a canvas of its own: a context made here on the page's canvas would ignore the attributes below.
  if (!hasWebGL2(document.createElement("canvas"))) {
    opts.onNoWebGL2?.();
    throw new WebGL2Unavailable();
  }
  const loaded: LoadedArea = await loadTown(
    opts.dataBase,
    opts.town,
    opts.area,
    fetch,
    undefined,
    undefined,
    undefined,
    opts.streamOver,
  );
  const det = opts.deterministic ?? null;
  // `stable` is for browser tests that walk: the host's cores and pointer never pick the quality, the phone's is used.
  const stable = opts.stable === true;
  // A reloaded tab picks up where it was: the camera and the moment of the town, kept per tab and per area. Read
  // before anything is asked for by place, so the files of the square the page opens on are the ones it needs.
  const resumable = !det && !stable;
  const resumeId = `${opts.town}/${loaded.area.slug}`;
  const resume = (() => {
    if (!resumable || opts.start) return null;
    try {
      return readResume(sessionStorage, resumeId);
    } catch {
      // A page that may not use its own storage only loses the resume.
      return null;
    }
  })();
  /** Where the page opens: one answer for the files asked for early, the street built first and the mode. */
  const usualCamera = det?.camera ?? opts.start ?? resume?.camera ?? loaded.area.start_camera;
  // The whole town's rough files start downloading now, before the scene and its finishes are made: they are the
  // first thing shown, and the tile library takes them from here when it asks.
  const early = new EarlyFiles();
  const pyramidAsked = loaded.streamed
    ? loadPyramid(opts.dataBase, opts.town).catch((e) => {
        // A page that cannot read the town says so, and asks for a reload; it never shows a blank sky.
        if (e instanceof PageOutOfDate) throw e;
        console.warn("the town's tile pyramid could not be read, so the town does not show", e);
        return null;
      })
    : Promise.resolve(null);
  // Where a linked building stands, read before anything else is asked for by place. Only a street-level page with no
  // camera of its own reads it; a page with no `thing=` asks for no spot file.
  const thingSpot: Promise<[number, number] | null> =
    loaded.streamed && opts.thing && !det && !opts.start && (opts.startView ?? "street") === "street"
      ? pyramidAsked.then((p) => p?.spotOf(opts.thing!) ?? null).catch(() => null)
      : Promise.resolve(null);
  if (loaded.streamed)
    pyramidAsked.then(
      async (p) => {
        if (!p) return;
        // The area's index file and the opening square's street files go with the rough files, not after them: the
        // manifest's own list names the square's files when it holds them, and the index file names the rest once it is in.
        const area = pickArea(p.release_manifest, opts.area) ?? loaded.area;
        early.start([...roughFiles(p), ...areaIndexFile(p, area)], (url, init) => fetch(url, init));
        // The square the walker opens in: the linked building's, else the usual one.
        const spot = await thingSpot;
        const opening = openingStreetFiles(
          { base: p.base, index: areaIndexOf(p.release_manifest, area), manifest: p.release_manifest },
          spot ? { e: spot[0], n: spot[1] } : usualCamera.position,
        );
        early.start(opening, (url, init) => fetch(url, init));
      },
      () => {}, // an out-of-date page is raised below, where the pyramid is awaited
    );
  const models = new Map<string, LoadedModel>();
  await Promise.all(
    [...loaded.models].map(async ([id, { spec, glb }]) => {
      try {
        models.set(id, await readModel(spec, glb));
      } catch (e) {
        console.warn("a house model could not be read, so its building keeps its estimated shape", e);
      }
    }),
  );
  if (loaded.streamed) await pyramidAsked;
  const linkedAt = await thingSpot;
  /** Where the page opens: the linked building's spot when there is one (the walker is put in front of it once it is in). */
  const startCamera: CameraSpec = linkedAt
    ? { ...usualCamera, position: { ...usualCamera.position, e: linkedAt[0], n: linkedAt[1] } }
    : usualCamera;
  forgetUndrawn([...loaded.layers.values()].flat(), models);
  // Building time counts from when the data has arrived, not from the request.
  const t0 = performance.now();
  const { manifest, area } = loaded;
  const frame = projector(manifest.frame.origin);
  const lowPower =
    stable || (!det && (matchMedia("(pointer: coarse)").matches || navigator.hardwareConcurrency <= 4));

  const renderer = new THREE.WebGLRenderer({
    canvas: opts.canvas,
    antialias: !lowPower,
    preserveDrawingBuffer: !!det || stable,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(det || stable ? 1 : Math.min(pixelRatioFor(devicePixelRatio), lowPower ? 1.5 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#a9cdea");
  scene.fog = makeHaze(false);
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, loaded.streamed ? 20_000 : 2000);
  camera.rotation.order = "YXZ";

  // The area's extent in local metres.
  const pts = area.outline.flat().map(([lon, lat]) => frame.toLocal(lon, lat, 0));
  // A showcase house stands outside the outline: its yard (up to 15 m round the origin) is in the extent too.
  for (const s of opts.showcase ?? [])
    for (const [de, dn] of [
      [-15, -15],
      [15, 15],
    ] as const)
      pts.push([s.e + de, s.n + dn, 0]);
  const minE = Math.min(...pts.map((p) => p[0]));
  const maxE = Math.max(...pts.map((p) => p[0]));
  const minN = Math.min(...pts.map((p) => p[1]));
  const maxN = Math.max(...pts.map((p) => p[1]));
  const cx = (minE + maxE) / 2;
  const cn = (minN + maxN) / 2;
  const radius = Math.hypot(maxE - minE, maxN - minN) / 2;

  // Daylight for this town at the chosen time (now, or fixed for a proof render).
  const when = resolveMoment(det ? det.time : opts.time, new Date(), manifest.frame.origin);
  let sun = sunPosition(when, manifest.frame.origin.lat, manifest.frame.origin.lon);
  // The hour picks the sky: the photograph at midday, a sky drawn in code at morning and evening (its sun is where the light is).
  const hourSky = skyForSun(sun, hoursFromSolarNoon(when, manifest.frame.origin.lon));
  if (hourSky.kind === "drawn")
    sun = {
      azimuth_deg: sun.azimuth_deg,
      elevation_deg: Math.max(sun.elevation_deg, DRAWN_LIGHT_MIN_ELEVATION_DEG),
    };
  else if (sun.elevation_deg < 12) sun = { azimuth_deg: 200, elevation_deg: 35 };
  const drawnLight = hourSky.kind === "drawn" ? DRAWN_LIGHT[hourSky.look] : null;
  const hemi = new THREE.HemisphereLight(
    drawnLight?.sky ?? "#cadfff",
    drawnLight?.ground ?? "#a08c74",
    drawnLight?.skyIntensity ?? 1.15,
  );
  scene.add(hemi);
  const light = new THREE.DirectionalLight(drawnLight?.sun ?? "#ffebce", drawnLight?.sunIntensity ?? 3.5);
  const az = (sun.azimuth_deg * Math.PI) / 180;
  const el = (sun.elevation_deg * Math.PI) / 180;
  const dist = radius + 120;
  light.position.set(
    cx + Math.sin(az) * Math.cos(el) * dist,
    Math.sin(el) * dist,
    -(cn + Math.cos(az) * Math.cos(el) * dist),
  );
  light.target.position.set(cx, 0, -cn);
  light.castShadow = true;
  light.shadow.mapSize.set(shadowMapSize(lowPower), shadowMapSize(lowPower));
  const sc = light.shadow.camera;
  sc.left = -radius - 20;
  sc.right = radius + 20;
  sc.top = radius + 20;
  sc.bottom = -radius - 20;
  sc.near = 1;
  sc.far = dist * 2 + 100;
  light.shadow.radius = SHADOW_RADIUS;
  // The area-wide map (proof renders) is hundreds of metres across; the following box sets its own in followShadow.
  light.shadow.bias = -0.0004;
  light.shadow.normalBias = normalBiasM(lowPower, 2 * (radius + 20));
  scene.add(light, light.target);
  // A walker also gets a fine shadow box round them: a second light with no colour of its own, there only for its
  // shadow map, which the sun's shader reads inside the box (render/near-shadow.ts). A proof render has no walker.
  const nearLight = !det && installNearShadow() ? new THREE.DirectionalLight("#000000", 0) : null;
  if (nearLight) {
    nearLight.castShadow = true;
    nearLight.shadow.mapSize.set(shadowMapSize(lowPower), shadowMapSize(lowPower));
    nearLight.shadow.radius = SHADOW_RADIUS;
    scene.add(nearLight, nearLight.target);
    // The sun's own map is the far one.
    light.shadow.mapSize.set(FAR_MAP_SIZE, FAR_MAP_SIZE);
  }
  setEraLevel(opts.eraLevel ?? ERA_MAX, performance.now(), true);
  const dark = opts.lighting === "dark";
  if (dark) {
    // The same scene at night: a dim blue sky light and a faint moon from the sun's side.
    // Dim, but bright enough that walls, roofs and ground still separate into distinct tones.
    hemi.color.set("#7e94c4");
    hemi.groundColor.set("#343a4a");
    hemi.intensity = 1.2;
    light.color.set("#b4c6f0");
    light.intensity = 0.9;
    scene.background = new THREE.Color("#18233d");
    scene.fog = makeHaze(true);
  }
  // The glass reflects this sky, and the rooms behind it are lit by day or by their lamps.
  const sunToward = (): [number, number, number] => {
    const d = light.position.clone().sub(light.target.position).normalize();
    return [d.x, d.y, d.z];
  };
  setWindowSky(windowSkyFor(dark, sunToward()));

  /** Where the drawn sky's sun stands once it is up (toward the sun, scene axes); null while the photograph or the painted sky shows. */
  let drawnSunToward: [number, number, number] | null = null;
  // The carried painted sky, centred on the camera every frame so it never shows an edge.
  let skyDome = carriedSky(scene) as THREE.Mesh;
  // The map controls ray-cast the scene to find what is under a finger; the sky is not a surface.
  skyDome.raycast = () => {};
  skyDome.scale.setScalar(1.6);
  skyDome.visible = !dark && !opts.skyColor;
  if (opts.skyColor) scene.background = new THREE.Color(opts.skyColor);
  const mats = carriedMaterials() as Record<string, { mat: THREE.Material; w: number; h: number }>;
  // The ground is one height function with local cuts; everything stands on it.
  const roadLines = manifest.layers
    .filter((l) => l.render?.recipe === "ribbon")
    .flatMap((l) => (loaded.layers.get(l.key) ?? []).flatMap((f) => linesOf(f, frame)));
  const modelDrives = [...models.values()].flatMap((m) => modelDrive(m.spec, frame) ?? []);
  // A model brings its own drive and trees: the town's copy of one is not drawn a second time.
  const doubled = modelDoubles(models.values(), frame);
  if (models.size)
    for (const l of manifest.layers)
      loaded.layers.set(
        l.key,
        (loaded.layers.get(l.key) ?? []).filter((f) => !doubled(l.entity_kind, f)),
      );
  const drivewayPlans = manifest.layers
    .filter((l) => l.entity_kind === "driveway")
    .flatMap((l) => loaded.layers.get(l.key) ?? [])
    .flatMap((f) =>
      ringsOf(f, frame).map((ring) =>
        planDriveway(
          ring,
          { kind: f.properties["driveway.kind"], garage_drop_m: f.properties["driveway.garage_drop_m"] },
          roadLines,
        ),
      ),
    );
  // A town with ground heights stands on them; one with none is flat, as it always was.
  const field = loaded.ground.length ? heightfield(loaded.ground, manifest.chunk_size_m) : null;
  // The ground gives way to what is built on it: roads take their own smooth heights, and a finished model brings its lot.
  const roadWayMap = new Map<string, Way>();
  if (field)
    for (const l of manifest.layers)
      if (l.render?.recipe === "ribbon")
        for (const [k, w] of roadWays(loaded.layers.get(l.key) ?? [], l.render, frame, field, CROWN_M, {
          driveways: [...drivewayPlans.map((p) => p.ring), ...modelDrives.map((d) => d.ring)],
        }))
          roadWayMap.set(k, w);
  // Level water: the ground opens inside its outline and sets itself just below it, as it gives way to a road.
  const waters = field
    ? manifest.layers.flatMap((l) =>
        l.render?.recipe === "surface"
          ? watersOf(loaded.layers.get(l.key) ?? [], l.render, frame, field)
          : [],
      )
    : [];
  // Flat paving on real ground is part of the ground: it is split along each outline, so grass never covers it. A tap
  // on it names the feature through `pavingTags`; its material (`pavingMats`) is the layer's colour.
  const pavingTags: { layer: (typeof manifest.layers)[number]; index: number }[] = [];
  const pavingMats: THREE.Material[] = [];
  const pavings = field
    ? manifest.layers.flatMap((l) => {
        if (l.render?.recipe !== "surface") return [];
        const group = pavingMats.length;
        pavingMats.push(
          new THREE.MeshLambertMaterial({
            color: typeof l.render.color === "string" ? l.render.color : "#8d8b86",
            side: THREE.FrontSide,
          }),
        );
        return pavingsOf(loaded.layers.get(l.key) ?? [], l.render, frame).map((p) => ({
          polygon: p.polygon,
          rank: PAVING_RANK[l.entity_kind] ?? PAVING_RANK_OTHER,
          group,
          tag: pavingTags.push({ layer: l, index: p.index }) - 1,
        }));
      })
    : [];
  // A model stands to the street as it is drawn: where its front lies on a way, the way's surface, else the scan.
  const standAt = (e: number, n: number) => {
    for (const w of roadWayMap.values()) {
      const s = w.sample(e, n);
      if (s && s.w >= 1) return s.target + WAY_SINK_M;
    }
    return field ? field(e, n) : 0;
  };
  const lots = field
    ? [...models.entries()].map(([id, m]) => [id, modelLot(m, frame, standAt)] as const)
    : [];
  const groundModel = new Ground({
    ...(field ? { base: field } : {}),
    ways: [...roadWayMap.values()],
    waters,
    pavings,
    lots: lots.map(([, l]) => l),
    cuts: [...drivewayPlans.flatMap((p) => (p.cut ? [p.cut] : [])), ...modelDrives.map((d) => d.cut)],
  });
  // The light looks at the ground under the middle of the area, not at the datum.
  const rise = groundModel.baseHeight(cx, cn);
  light.target.position.y = rise;
  light.position.y += rise;
  const half = radius + 450;
  const gm = field
    ? null
    : groundModel.mesh(
        [cx - half, cn - half],
        [cx + half, cn + half],
        groundModel.cuts.length ? 10 : half * 2,
      );
  const groundMat = (() => {
    const g = mats.grass;
    const m = g
      ? (g.mat.clone() as THREE.MeshLambertMaterial)
      : new THREE.MeshLambertMaterial({ color: "#7c9a5a" });
    m.vertexColors = false;
    // Flat ground is drawn alone (sloped ground is Terrain's, with its own offset): a constant push back in depth,
    // never a slope term, which at a low angle would push the lawn behind the land 0.5 m under it far out.
    if (!field) {
      m.polygonOffset = true;
      m.polygonOffsetFactor = FLAT_GROUND_OFFSET_FACTOR;
      m.polygonOffsetUnits = FLAT_GROUND_OFFSET_UNITS;
    }
    return lawnMaterial(m, lowPower);
  })();
  const groundMeshes: THREE.Mesh[] = [];
  const addGround = (pos: number[], material: THREE.Material, textured: boolean) => {
    if (!pos.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    if (textured) {
      const w = (mats.grass?.w ?? 1) * 0.3048;
      const h = (mats.grass?.h ?? 1) * 0.3048;
      const uv: number[] = [];
      for (let k = 0; k < pos.length; k += 3) uv.push(pos[k]! / w, -pos[k + 2]! / h);
      g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    }
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, material);
    mesh.receiveShadow = true;
    scene.add(mesh);
    groundMeshes.push(mesh);
  };
  const concrete = new THREE.MeshLambertMaterial({ color: "#8d8b86", side: THREE.DoubleSide });
  const terrainNearM = det || (opts.firstFrameMs ?? 0) >= EVERYTHING_FIRST_MS ? undefined : TERRAIN_NEAR_M;
  const terrain = field
    ? new Terrain(
        scene,
        groundModel,
        [cx - half, cn - half],
        [cx + half, cn + half],
        groundMat,
        concrete,
        pavingMats,
        (e, n) => [e / ((mats.grass?.w ?? 1) * 0.3048), n / ((mats.grass?.h ?? 1) * 0.3048)],
        groundMeshes,
      )
    : null;
  if (gm) {
    addGround(gm.ground, groundMat, true);
    addGround(gm.floor, concrete, false);
    addGround(gm.walls, concrete, false);
  }

  // Every published layer, drawn by the recipe it names.
  const built: { layer: (typeof manifest.layers)[number]; result: Built }[] = [];
  const solids: Solid[] = [];
  const walkways: Walkway[] = [];
  const ctxR = {
    frame,
    settings: manifest.settings,
    materials: mats,
    hash: fnv,
    lowPower,
    groundHeight: (e: number, n: number) => groundModel.height(e, n),
    groundPaves: field !== null,
    baseHeight: (e: number, n: number) => groundModel.landHeight(e, n),
    ...(field ? { scanHeight: (e: number, n: number) => groundModel.baseHeight(e, n) } : {}),
    standHeight: (e: number, n: number) => groundModel.standHeight(e, n),
    ways: roadWayMap,
    modelStands: new Map(lots.map(([id, l]) => [id, l.h])),
    driveways: [...drivewayPlans.map((p) => p.ring), ...modelDrives.map((d) => d.ring)],
    models,
    dark,
    trees: standingTreePoints(manifest.layers, (key) => loaded.layers.get(key) ?? [], frame),
    daylight: {
      sunDir: [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)] as [
        number,
        number,
        number,
      ],
      elevationDeg: sun.elevation_deg,
    },
  };
  for (const layer of manifest.layers) {
    const features = loaded.layers.get(layer.key) ?? [];
    if (!layer.render || !features.length) continue;
    const recipe = recipes[layer.render.recipe];
    if (!recipe) continue;
    const result = recipe.build(features, layer.render, ctxR);
    scene.add(result.object);
    built.push({ layer, result });
    solids.push(...(result.solids ?? []));
    walkways.push(...(result.walkways ?? []));
  }
  // Compiled houses, each standing on the ground where it is put.
  const standing = (opts.showcase ?? []).map((s) => {
    const h = s.house;
    h.position.set(s.e, groundModel.height(s.e, s.n), -s.n);
    h.rotation.y = (s.yaw_deg * Math.PI) / 180;
    scene.add(h);
    return s;
  });
  /** Show each compiled house in its tier; true when any changed, so a frame is drawn. */
  const pickTiers = () => {
    let changed = false;
    for (const s of standing) {
      const before = s.house.tier;
      if (s.tier === null) s.house.update(camera.position);
      else s.house.show(s.tier);
      changed ||= s.house.tier !== before;
    }
    return changed;
  };
  pickTiers();
  renderer.shadowMap.needsUpdate = true;
  const treeLevels: TreeLevels[] = [];
  scene.traverse((o) => {
    if (o instanceof TreeLevels) treeLevels.push(o);
  });

  // Collision and the street graph, through the carried modules in engine units.
  const wallsOf = (list: readonly Solid[]) =>
    createWalls(
      list.map((s) => {
        const ring = ringToTenths(s.ring);
        const xs = s.ring.map((p) => toEngine(p[0]));
        const ys = s.ring.map((p) => toEngine(p[1]));
        const rec = [s.id, 0, "BLDG", [[ring]]] as unknown[] & { box?: number[] };
        rec.box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
        return rec;
      }),
    );
  // The coarse land of a streamed town, once its files are in.
  let land: TownLand | null = null;
  // A streamed town's walls, ground and pickable things are those of the squares drawn as a full street now.
  let walls = wallsOf(solids);
  let streets: Street[] = [];
  const streetAt = (e: number, n: number): Street | undefined => {
    const size = manifest.chunk_size_m;
    const [i, j] = cellOf(e, n, size);
    return streets.find((s) => s.cell[0] === i && s.cell[1] === j);
  };
  /** The bodies of water the streets draw, each once however many squares hold it. */
  const streetWaters = new WaterBodies();
  scene.add(streetWaters.root);
  /** Whether a tile's group is in the scene and visible: the library takes a hidden tile out and keeps it. */
  const shownIn = (o: THREE.Object3D): boolean => {
    let top = o;
    for (let n: THREE.Object3D | null = o; n; n = n.parent) {
      if (!n.visible) return false;
      top = n;
    }
    return top === scene;
  };
  const streetOwner = new Map<THREE.Object3D, Street["pickables"][number]>();
  const streetGround = new Set<THREE.Object3D>();
  let streetTrees: TreeLevels[] = [];
  const useStreets = (list: Street[]) => {
    streets = list;
    streetTrees = [];
    for (const s of list)
      s.group.traverse((o) => {
        if (o instanceof TreeLevels) streetTrees.push(o);
      });
    walls = wallsOf(list.flatMap((s) => s.solids));
    streetOwner.clear();
    streetGround.clear();
    for (const s of list) {
      for (const p of s.pickables) streetOwner.set(p.mesh, p);
      for (const g of s.groundMeshes) streetGround.add(g);
    }
  };
  /** Where a walker stands in a streamed town: the street's own ground, else the coarse land, else the datum. */
  const streamedStand = (e: number, n: number): number =>
    streetAt(e, n)?.ground.standHeight(e, n) ?? land?.height(e, n) ?? 0;
  /** The ground's height at a point, metres above the datum: the street's own, else the land's, in a streamed town. */
  const groundAt = (e: number, n: number): number =>
    loaded.streamed
      ? (streetAt(e, n)?.ground.height(e, n) ?? land?.height(e, n) ?? 0)
      : groundModel.height(e, n);
  // The nearest street to a point. A streamed town's streets are those of the squares drawn as a full street now,
  // so the finder is made again when they change; an area opened whole has one for good.
  let roadFinderFor: unknown = null;
  let findRoad: ReturnType<typeof roadFinder> = null;
  const roadNear = (e: number, n: number) => {
    const key = loaded.streamed ? streets : walkways;
    if (roadFinderFor !== key) {
      roadFinderFor = key;
      findRoad = roadFinder(loaded.streamed ? streets.flatMap((s) => s.walkways) : walkways, areaRings);
    }
    return findRoad ? findRoad(e, n) : null;
  };

  const pickables = built.flatMap(({ layer, result }) =>
    result.pickables.map((p) => ({ ...p, layer, features: result.features })),
  );
  const meshes = pickables.map((p) => p.mesh);
  // Only buildings count as cover for the map camera: a tree crown or a wire must not lift it.
  const buildingMeshes = pickables.filter((p) => p.layer.render?.recipe === "building").map((p) => p.mesh);
  const byId = new Map<
    string,
    { layer: (typeof manifest.layers)[number]; feature: (typeof built)[number]["result"]["features"][number] }
  >();
  for (const { layer, result } of built)
    for (const f of result.features) byId.set(f.properties._id, { layer, feature: f });
  const ray = new THREE.Raycaster();

  let dirty = true;
  const invalidate = () => {
    dirty = true;
  };
  const input = createInput(
    opts.canvas,
    opts.stick ?? null,
    invalidate,
    opts.pads ?? null,
    opts.round ?? null,
  );
  let last = performance.now();
  let dt = 0;

  // The visitor stays inside the published area, though a home's street may be drawn past its edge.
  const areaRings = area.outline.map((r) =>
    r.map(([lon, lat]) => frame.toLocal(lon, lat, 0).slice(0, 2) as [number, number]),
  );
  const blocked = (from: [number, number], to: [number, number]): boolean =>
    loaded.streamed ? streets.some((s) => s.ground.blocks(from, to)) : groundModel.blocks(from, to);
  const moveFree = (e: number, n: number, de: number, dn: number): [number, number] => {
    const [x, y] = walls.move(toEngine(e), toEngine(n), toEngine(de), toEngine(dn));
    const to: [number, number] = [toMetres(x), toMetres(y)];
    // Deep retaining walls stop the walker like a building does; slide along an axis if one is free.
    if (!blocked([e, n], to)) return to;
    // Each slide goes through the building walls too, so it never ends inside a building.
    const slide = (sde: number, sdn: number): [number, number] => {
      const [sx, sy] = walls.move(toEngine(e), toEngine(n), toEngine(sde), toEngine(sdn));
      return [toMetres(sx), toMetres(sy)];
    };
    const alongE = slide(de, 0);
    if (!blocked([e, n], alongE)) return alongE;
    const alongN = slide(0, dn);
    if (!blocked([e, n], alongN)) return alongN;
    return [e, n];
  };

  // What a flyer keeps out of, found by place. Made on the first question, and again when the streamed squares change.
  // A streamed town's are those of every street built, drawn or not: a past moment hides the streets, not the houses.
  let obstacleStreets: Street[] = [];
  let obstacleSource: unknown = null;
  let obstacleIndex: ObstacleIndex | null = null;
  const obstaclesNow = (): ObstacleIndex => {
    const source = loaded.streamed ? obstacleStreets : built;
    if (obstacleIndex && obstacleSource === source) return obstacleIndex;
    obstacleSource = source;
    obstacleIndex = indexObstacles(
      loaded.streamed
        ? obstacleStreets.flatMap((s) => s.built.flatMap((b) => b.obstacles ?? []))
        : built.flatMap((b) => b.result.obstacles ?? []),
    );
    return obstacleIndex;
  };
  /** Whether the obstacles are known at a point: in a streamed town, where the square has its street built. */
  const obstaclesKnownAt = (e: number, n: number): boolean => {
    if (!loaded.streamed) return true;
    const [i, j] = cellOf(e, n, manifest.chunk_size_m);
    return obstacleStreets.some((s) => s.cell[0] === i && s.cell[1] === j);
  };
  /** A town with no heights keeps its roads on a flat base for `onWay` only: made at the first step near water, so standing still and starting cost nothing more. */
  let wayStripsMade = field != null;
  const makeWayStrips = () => {
    if (wayStripsMade) return;
    wayStripsMade = true;
    for (const l of manifest.layers)
      if (l.render?.recipe === "ribbon")
        groundModel.addWayStrips([
          ...roadWays(loaded.layers.get(l.key) ?? [], l.render, frame, () => 0, CROWN_M).values(),
        ]);
  };
  /** Whether a point is on a way (a road, a sidewalk or a bridge deck), which water under it does not make water. */
  const onWay = (e: number, n: number): boolean => {
    if (!loaded.streamed) makeWayStrips();
    return loaded.streamed ? (streetAt(e, n)?.ground.onWay(e, n) ?? false) : groundModel.onWay(e, n);
  };
  /** Water for a walker: drawn water that no way crosses. */
  const isWater = (e: number, n: number): boolean => ctx.query.waterHeightAt(e, n) != null && !onWay(e, n);
  const ctx: FeatureContext = {
    scene,
    camera,
    town: { manifest, settings: manifest.settings },
    clock: { now: () => (det ? 0 : performance.now() / 1000), dt: () => dt },
    input,
    query: {
      // The walker's eye stands on the sidewalk's top where it walks one.
      groundHeight: (e, n) => (loaded.streamed ? streamedStand(e, n) : groundModel.standHeight(e, n)),
      waterHeightAt(e, n) {
        for (const { result } of built) {
          const h = result.waterHeightAt?.(e, n);
          if (h != null) return h;
        }
        const street = streetWaters.heightAt(e, n);
        if (street !== null) return street;
        // A pond read for a water mode answers where no square holds its outline.
        for (const pond of ponds) {
          const h = pond.heightAt(e, n);
          if (h !== null) return h;
        }
        return null;
      },
      move: (e, n, de, dn) =>
        stepAshore(
          isWater,
          (sde, sdn) => confine(areaRings, [e, n], moveFree(e, n, sde, sdn), (a, b) => moveFree(e, n, a, b)),
          e,
          n,
          de,
          dn,
        ),
      inside: (e, n) => walls.inside(toEngine(e), toEngine(n)),
      blocks: (from, to) => blocked(from, to),
      inArea: (e, n) => !areaRings.length || insideArea([e, n], areaRings),
      obstacleTop: (e, n, radiusM, kind) => obstaclesNow().topWithin(e, n, radiusM, kind),
      obstaclesKnown: obstaclesKnownAt,
      nearestRoadPoint: (e, n) => roadNear(e, n),
      pick(x, y): Hit | null {
        const r = opts.canvas.getBoundingClientRect();
        ray.setFromCamera(new THREE.Vector2((x / r.width) * 2 - 1, -(y / r.height) * 2 + 1), camera);
        const hits = ray.intersectObjects(
          [...meshes, ...groundMeshes, ...streetOwner.keys(), ...streetGround],
          false,
        );
        const h = hits[0];
        if (!h) return null;
        const p: [number, number, number] = [h.point.x, -h.point.z, h.point.y];
        if (terrain?.isPaving(h.object)) {
          // Paving is the ground's own triangles: the outline it lies in names it.
          const tag = groundModel.pavingAt(p[0], p[1]);
          const named = tag ? pavingTags[tag.tag] : undefined;
          const f = named ? loaded.layers.get(named.layer.key)?.[named.index] : undefined;
          return { entityId: f?.properties._id ?? "", layer: f ? named!.layer.key : "", point: p };
        }
        if (groundMeshes.includes(h.object as THREE.Mesh) || streetGround.has(h.object))
          return { entityId: "", layer: "", point: p };
        const pk = streetOwner.get(h.object) ?? pickables.find((q) => q.mesh === h.object);
        // An instanced mesh owns by instance; every other mesh by triangle.
        const at = h.instanceId ?? h.faceIndex;
        const idx = pk && at != null ? pk.owner(at) : -1;
        const f = pk && idx >= 0 ? pk.features[idx] : undefined;
        const part = f && pk?.part && at != null ? pk.part(at) : null;
        return {
          entityId: f?.properties._id ?? "",
          layer: pk?.layer.key ?? "",
          point: p,
          ...(part ? { part } : {}),
        };
      },
      inspect(id, point, part): Inspection | null {
        const e = byId.get(id) ?? streets.map((s) => s.byId.get(id)).find((x) => x);
        const i = e ? inspectFeature(manifest, e.layer, e.feature, point) : null;
        return i && part ? { ...i, part } : i;
      },
    },
    modes: { leave: (to) => leaveMode(to) },
    ui: {
      ...opts.ui,
      setAction(action) {
        opts.onAction?.(action);
      },
    },
    map: {
      surface: opts.round ?? null,
      dark,
      settings: () => opts.mapSettings?.() ?? MAP_NORMAL,
      shapes: () => mapShapes(),
      revision: () => outlines?.revision ?? 0,
      need: (part) => (part === "whole" ? rough?.need() : outlines?.need(part)),
      overview: () => ({
        shapes: loaded.streamed ? (rough?.shapes() ?? emptyShapes()) : mapShapes(),
        revision: loaded.streamed ? (rough?.revision ?? 0) : 0,
      }),
      outline: () => areaRings,
      lookAhead: (rider) => lookAheadOf?.(rider),
      streetIn: (e, n) => (loaded.streamed ? (streetInOf?.(e, n) ?? false) : true),
      past: () => pastOf(),
      extent: () => ({ minE, maxE, minN, maxN }),
      view: () => view,
      focus: () => mapFocus(),
      tapped: () => input.roundTaps(),
      openOverhead() {
        // Afresh, above where the walker stands now, not where an earlier visit left the view. A second tap while
        // the first is still opening changes nothing, so the page is told once.
        const before = view;
        setView("map", { fresh: true }).then((now) => {
          if (now !== before) opts.onView?.(now);
        }, console.error);
      },
    },
    invalidate,
  };
  // The round map's outlines: read from the layers once for a whole area; a streamed town's come from its own reader,
  // which takes the squares the map needs a few at a time and keeps what it has read.
  const toLocalPt = (lon: number, lat: number): [number, number] => {
    const l = frame.toLocal(lon, lat, 0);
    return [l[0], l[1]];
  };
  let outlines: TownOutlines | null = null;
  // The overhead map's picture of a streamed town: the rough files only, read when the overhead map first asks.
  let rough: RoughOutlines | null = null;
  // A streamed town's ponds read for a water mode, and the way to read one (set once the town's files are known).
  const ponds: Pond[] = [];
  const pondReads = new Map<string, Promise<Pond>>();
  let readPondAt: ((at: StartPoint) => Promise<Pond>) | null = null;
  let wholeShapes: MapShapes | null = null;
  const mapShapes = (): MapShapes => {
    if (loaded.streamed) return outlines?.shapes() ?? emptyShapes();
    if (!wholeShapes) {
      wholeShapes = emptyShapes();
      for (const layer of manifest.layers)
        addShapes(wholeShapes, layer, loaded.layers.get(layer.key) ?? [], toLocalPt);
    }
    return wholeShapes;
  };
  // Where the walker stands and faces; overhead, the ground in the middle of the screen and the way the view faces.
  const aim = new THREE.Vector3();
  const mapFocus = () => {
    const p = camera.position;
    aim.set(0, 0, -1).applyQuaternion(camera.quaternion);
    // Looking straight down, forward has no compass direction: the top of the screen gives it.
    const flat = Math.hypot(aim.x, aim.z);
    const headingRad =
      flat < 0.05
        ? (() => {
            const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
            return Math.atan2(up.x, -up.z);
          })()
        : Math.atan2(aim.x, -aim.z);
    if (view === "street" || aim.y > -0.02) return { e: p.x, n: -p.z, headingRad };
    const reach = Math.min((p.y - groundAt(p.x, -p.z)) / -aim.y, radius * 2);
    return { e: p.x + aim.x * Math.max(0, reach), n: -(p.z + aim.z * Math.max(0, reach)), headingRad };
  };
  let leaveMode: (to: CameraSpec) => void = () => {};
  // Panel features running beside the base mode, updated every frame.
  const panels: FeatureInstance[] = [];

  // The base mode is walk when the town enables it (the published list is in alphabetical order, so its first entry
  // is not the base), else the first enabled feature the town lists.
  const enabled = manifest.features.map((f) => f.id).filter((id) => opts.features[id]);
  if (baseFeatureId(enabled) === undefined) throw new Error("this town enables no feature this site knows");
  const settingsOf = (d: FeatureDefinition) =>
    d.settings ? d.settings.parse(manifest.features.find((f) => f.id === d.id)?.settings ?? {}) : {};
  const baseId = baseFeatureId(enabled)!;
  const def = await opts.features[baseId]!();
  const baseMode: FeatureInstance = def.setup(ctx, settingsOf(def));
  let mode: FeatureInstance = baseMode;
  let modeId = def.id;
  if (resume) sharedUniforms.seq.value = resume.seq;
  baseMode.enter(startCamera);
  opts.onMode?.(modeId, true);
  // A streamed town's land and squares arrive after the camera is placed: until the walker moves, the camera is
  // seated again on the ground as it comes in, at the same height above it (or the height a proof render asks for).
  let seat: { x: number; z: number; stand: number; above: number } | null = loaded.streamed
    ? (() => {
        const stand = streamedStand(camera.position.x, -camera.position.z);
        const above = Math.max(camera.position.y - stand, det?.camera ? startCamera.position.u : 0);
        camera.position.y = stand + above;
        return { x: camera.position.x, z: camera.position.z, stand, above };
      })()
    : null;
  const reseat = () => {
    if (!seat || view !== "street") return;
    if (camera.position.x !== seat.x || camera.position.z !== seat.z) {
      seat = null;
      return;
    }
    const stand = streamedStand(seat.x, -seat.z);
    if (stand === seat.stand) return;
    seat.stand = stand;
    camera.position.y = stand + seat.above;
    invalidate();
  };

  // Other enabled modes start where the town's data says (a dock): found from data alone, their code loads on the tap.
  // A streamed area offers them too: a water mode reads the whole pond on the tap (`readPondOnce`).
  const startPoints = startPointsFor(
    enabled,
    baseId,
    manifest.settings,
    (lon, lat) => frame.toLocal(lon, lat, 0).slice(0, 2) as [number, number],
  );
  // While another mode runs, a reload would start walking at the boat: keep where the walker boarded instead.
  let walkerSpec: ReturnType<typeof cameraSpecOf> | null = null;
  let changing = false;
  // The pond round a start point, read once: a read that failed is asked for again on the next tap.
  const readPondOnce = (at: StartPoint): Promise<Pond> => {
    const key = `${at.e},${at.n}`;
    let made = pondReads.get(key);
    if (!made) {
      if (!readPondAt) return Promise.reject(new Error("the town's files are not known yet"));
      made = readPondAt(at).then((pond) => {
        ponds.push(pond);
        return pond;
      });
      made.catch(() => pondReads.delete(key));
      pondReads.set(key, made);
    }
    return made;
  };
  const startMode = async (at: StartPoint | Pick<StartPoint, "featureId" | "e" | "n" | "yaw_deg">) => {
    if (changing || switching || view !== "street" || modeId !== def.id) return;
    changing = true;
    try {
      const other = await opts.features[at.featureId]!();
      // The walker may have moved on or the viewer closed while the code loaded.
      if (disposed || switching || view !== "street" || modeId !== def.id) return;
      if (other.water && loaded.streamed) {
        // A water mode begins at a start point of the town (the pond is read round it); with none it does not begin.
        if (!("radius_m" in at)) return;
        // The boat is put on the water only once the whole pond is known; until then the walker keeps walking.
        opts.onAction?.({ label: POND_LOADING_LABEL, run() {} });
        try {
          await readPondOnce(at);
        } catch (e) {
          console.warn("the pond did not load", e);
          if (!disposed && modeId === def.id) {
            opts.onAction?.(null);
            opts.ui.setHint(POND_FAILED_HINT);
          }
          return;
        }
        // The viewer may have closed, or the walker gone to the map, while the pond loaded.
        if (disposed || switching || view !== "street" || modeId !== def.id) {
          if (!disposed && modeId === def.id) opts.onAction?.(null);
          return;
        }
      }
      if (startRefused(other, pastOf())) {
        opts.ui.setHint(PAST_HINT);
        return;
      }
      const next = other.setup(ctx, settingsOf(other));
      walkerSpec = cameraSpecOf(camera);
      baseMode.exit();
      mode = next;
      modeId = other.id;
      opts.onAction?.(null);
      opts.ui.showInspection(null);
      opts.onMode?.(modeId, false);
      input.taps(); // Taps made before the mode began are not for it.
      next.enter({
        position: { e: at.e, n: at.n, u: 0 },
        yaw_deg: at.yaw_deg,
        pitch_deg: 0,
        roll_deg: 0,
        vfov_deg: camera.fov,
      });
      publishModes();
      invalidate();
    } finally {
      changing = false;
    }
  };
  leaveMode = (to) => {
    if (modeId === def.id) return;
    mode.exit();
    input.setPads(null);
    opts.onAction?.(null);
    mode = baseMode;
    modeId = def.id;
    input.taps(); // Taps made on the boat's picture must not act on the walker's.
    baseMode.enter(to);
    opts.onMode?.(modeId, true);
    publishModes();
    invalidate();
  };
  // Tells the page which modes the switcher lists, when that list changes. Cheap: a few modes, run every frame.
  let listed: string | null = null;
  function publishModes() {
    const list =
      view === "street"
        ? listModes(
            // The way of walking first, then the others in the town's order: the person is always the first in the row.
            [baseId, ...enabled.filter((id) => id !== baseId)],
            opts.modeInfos ?? {},
            modeId,
            { e: camera.position.x, n: -camera.position.z },
            startPoints,
          )
        : [];
    const key = list.map((m) => `${m.id}${m.current ? "*" : ""}`).join(",");
    if (key === listed) return;
    listed = key;
    opts.onModes?.(list);
  }
  // The switcher's pick. Another mode is left first (by its own way out when it has one); a mode with a start point
  // (a dock) begins there, one without begins where the walker stands. `force` (an address) takes the nearest start
  // point when none is within reach, and a mode with none to take is not started.
  const pickMode = async (id: string, force = false): Promise<void> => {
    if (id === modeId || !enabled.includes(id) || PANEL_FEATURE_IDS.includes(id)) return;
    if (modeId !== def.id) {
      if (mode.leave) mode.leave();
      else leaveMode(cameraSpecOf(camera));
      if (modeId !== def.id) return; // it could not let go (no shore close enough); it says so itself
    }
    if (id === def.id) return;
    const e = camera.position.x;
    const n = -camera.position.z;
    const own = startPoints.filter((p) => p.featureId === id);
    let at = startPointNear(own, e, n);
    if (!at && force && own.length) {
      at = own.reduce((a, b) => (Math.hypot(b.e - e, b.n - n) < Math.hypot(a.e - e, a.n - n) ? b : a));
    }
    const info = opts.modeInfos?.[id];
    if (!at && (own.length || (info && !info.usable({ e, n, startPoint: null })))) return;
    const yaw = (-camera.rotation.y * 180) / Math.PI;
    await startMode(at ?? { featureId: id, e, n, yaw_deg: yaw });
  };

  const resize = () => {
    const w = opts.canvas.clientWidth || opts.canvas.width;
    const h = opts.canvas.clientHeight || opts.canvas.height;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    setWireView(renderer.domElement.height, camera.fov);
    invalidate();
  };
  resize();
  addEventListener("resize", resize);

  const triangles = built.reduce(
    (n, b) =>
      n +
      b.result.pickables.reduce(
        (m, p) =>
          m +
          (Math.min(
            p.mesh.geometry.index?.count ?? p.mesh.geometry.attributes.position!.count,
            p.mesh.geometry.drawRange.count,
          ) /
            3) *
            (p.mesh instanceof THREE.InstancedMesh ? p.mesh.count : 1),
        0,
      ),
    0,
  );
  const stats: ViewerStats = {
    bytes: loaded.bytes,
    entities: byId.size,
    triangles,
    drawCalls: 0,
    fps: 0,
    buildMs: performance.now() - t0,
  };
  let frames = 0;
  let fpsT = performance.now();

  // Speed page counts, taken only with `perf`: with it off nothing below measures or allocates.
  const perf = opts.perf === true;
  const homeLevels: HouseLevels[] = [];
  if (perf)
    scene.traverse((o) => {
      if (o instanceof HouseLevels) homeLevels.push(o);
    });
  const samples: FrameSample[] = [];
  let lastRates: { middle: number; slow: number } | null = null;
  let lastLongest: ReturnType<typeof longestFrame> = null;
  // What each part of the tick ran for, so a long frame says what was in it. Only with `perf`.
  let tickParts: [string, number][] = [];
  let partsBefore: [string, number][] | undefined;
  let lapAt = 0;
  const lap = (name: string) => {
    if (!perf) return;
    const t = performance.now();
    tickParts.push([name, t - lapAt]);
    lapAt = t;
  };
  let lastDrawMs: number | null = null;
  let wasMoving = false;
  let pictureTriangles: number | null = null;
  let pictureCalls: number | null = null;
  // Set while a walking frame is drawn, and when a frame ran two draws (its time is not a frame time).
  let drawingWhileMoving = false;
  let drewTwice = false;
  let shadowTriangles: number | null = null;
  let compileMs: number | null = null;
  // Per-level house counts are fixed once built, so they are read once.
  let homeTriangles: [number, number, number] | null | undefined;
  const readPerf = (): ViewerPerf => {
    // The last walk's numbers stay after the walker stops, until a new walk replaces them.
    // The window ends at the last frame walked, so stopping freezes the walk's numbers instead of sliding them away.
    lastRates = walkRates(samples, performance.now(), lastRates);
    const rates = lastRates;
    // Like the rates, the last walk's longest frame stays until a walk with frames replaces it.
    lastLongest = longestFrame(samples) ?? lastLongest;
    const tex = textureMemory(textureDescs(scene, renderer, nearLight ? [light, nearLight] : [light]));
    return {
      pictureTriangles,
      shadowTriangles,
      compileMs,
      fpsMiddle: rates?.middle ?? null,
      fpsSlow: rates?.slow ?? null,
      longestFrameMs: lastLongest?.ms ?? null,
      longestFrameParts: lastLongest ? partsText(lastLongest.parts) : null,
      textureMb: tex?.mb ?? null,
      textureNote: tex?.note ?? null,
      geometryMb: geometryMemory(bufferDescs(scene)),
      homeTriangles: (homeTriangles ??= homeLevels.length
        ? (([0, 1, 2] as const).map((l) => Math.max(...homeLevels.map((h) => h.worstHome()[l]))) as [
            number,
            number,
            number,
          ])
        : null),
    };
  };
  const publish = () => {
    if (perf) stats.perf = readPerf();
    opts.onStats?.(stats);
  };

  // Along a long street the one area-wide shadow map is too coarse: a walker's shadows follow them instead,
  // a far box 80 m across and a fine one 24 m across, moved in whole texels so the edges do not crawl,
  // redrawn at most four times a second.
  const NEAR_HALF = SHADOW_BOX_M / 2;
  const FOLLOW_HALF = FAR_BOX_M / 2;
  const followBoxM = FAR_BOX_M;
  let followed = false;
  let lastFollowMs: number | null = null;
  // Set when a move was held back by the redraw limit, so the box catches up once the wait is over.
  let shadowPending = false;
  const followShadow = () => {
    if (det) return;
    const nowMs = performance.now();
    if (followed && !mayRedraw(lastFollowMs, nowMs)) {
      shadowPending = true;
      return;
    }
    shadowPending = false;
    const c = shadowBoxCentre(
      { x: camera.position.x, z: camera.position.z },
      followBoxM,
      light.shadow.mapSize.x,
    );
    const cn = nearLight
      ? shadowBoxCentre(
          { x: camera.position.x, z: camera.position.z },
          SHADOW_BOX_M,
          nearLight.shadow.mapSize.x,
        )
      : c;
    // The light's centre rides the ground under the walker, so a hill never carries the frustum off them.
    const ty = Math.round(groundAt(camera.position.x, -camera.position.z));
    if (
      followed &&
      c.x === light.target.position.x &&
      c.z === light.target.position.z &&
      ty === light.target.position.y &&
      (!nearLight || (cn.x === nearLight.target.position.x && cn.z === nearLight.target.position.z))
    )
      return;
    followed = true;
    lastFollowMs = nowMs;
    const off = light.position.clone().sub(light.target.position).normalize().multiplyScalar(dist);
    const place = (l: THREE.DirectionalLight, at: { x: number; z: number }, half: number, boxM: number) => {
      l.target.position.set(at.x, ty, at.z);
      l.position.set(at.x + off.x, ty + off.y, at.z + off.z);
      l.target.updateMatrixWorld();
      const cam = l.shadow.camera;
      Object.assign(cam, { left: -half, right: half, top: half, bottom: -half });
      // A short depth range round the walker, so the depth bias is millimetres and cannot swallow a frame.
      cam.near = Math.max(1, dist - FOLLOW_DEPTH_RANGE_M / 2);
      cam.far = dist + FOLLOW_DEPTH_RANGE_M / 2;
      l.shadow.bias = FOLLOW_DEPTH_BIAS;
      l.shadow.normalBias = normalBiasM(lowPower, boxM, l.shadow.mapSize.x);
      cam.updateProjectionMatrix();
    };
    place(light, c, FOLLOW_HALF, followBoxM);
    if (nearLight) place(nearLight, cn, NEAR_HALF, SHADOW_BOX_M);
    renderer.shadowMap.needsUpdate = true;
  };

  /** What waits for the next drawn frame: the far detail saying it is drawn and counted. */
  let afterFrame: (() => void) | null = null;
  let movingNow = false;
  let shadowSeq = sharedUniforms.seq.value;
  let shadowEra = sharedUniforms.era.value;
  /** Frames drawn, and the count when far detail was last added: the page says it is built only after a frame drew the last. */
  let draws = 0;
  let drawsAtLastDetail = 0;
  /** Every call to the renderer, including the second pass a still frame takes when measuring: a walking frame makes one. */
  let drawPasses = 0;
  // What the panels (the round map) cost on this thread, for a browser test that holds them to a millisecond a frame.
  const panelTime = { ms: 0, frames: 0 };
  /** How long each slice of far detail took on this thread, for the printed table: how many, the longest and how many passed their budget. */
  const sliceLog = { count: 0, maxMs: 0, overBudget: 0 };
  /** A proof render runs no frame loop: the water in view takes their material, clock at 0, before a picture is drawn. */
  const settleWater = async () => {
    camera.updateMatrixWorld(true);
    const all = [...built.map((b) => b.result), ...streets.flatMap((s) => s.built)];
    await Promise.all([...all.map((r) => r.settle?.(camera)), streetWaters.settle(camera, shownIn)]);
  };
  const drawFrame = (afterFirstRender?: () => void) => {
    draws++;
    // A still frame (a test's, a picture's) shows the lakes its squares hold as they stand now, loop or no loop.
    streetWaters.sync(shownIn);
    skyDome.position.copy(camera.position);
    const redrewShadow = renderer.shadowMap.needsUpdate;
    drawPasses++;
    renderFrame(renderer, scene, camera, groundAt(camera.position.x, -camera.position.z));
    afterFirstRender?.();
    stats.drawCalls = renderer.info.render.calls;
    stats.triangles = renderer.info.render.triangles;
    drewTwice = false;
    if (perf && redrewShadow && drawingWhileMoving && pictureTriangles !== null) {
      // While walking a second draw would double that frame's time and skew the frame rate: the picture's
      // counts come from the walking frames either side, and only the shadow pass is taken off the total.
      const split = splitTriangles(stats.triangles, true, pictureTriangles);
      shadowTriangles = split.shadow;
      stats.drawCalls = pictureCalls ?? stats.drawCalls;
      stats.triangles = pictureTriangles;
    } else if (perf && redrewShadow) {
      // The renderer counts the shadow pass in; a second draw with the shadow map left alone is the picture
      // alone, taken fresh each time so a changed view or scene never leaves an old picture count behind.
      drewTwice = true;
      drawPasses++;
      renderFrame(renderer, scene, camera, groundAt(camera.position.x, -camera.position.z));
      const split = splitTriangles(stats.triangles, true, renderer.info.render.triangles);
      pictureTriangles = split.picture;
      shadowTriangles = split.shadow;
      pictureCalls = renderer.info.render.calls;
      stats.drawCalls = pictureCalls;
      stats.triangles = pictureTriangles ?? stats.triangles;
    } else if (perf) {
      pictureTriangles = stats.triangles;
      pictureCalls = stats.drawCalls;
    }
  };
  // Two ways to move: street level (the mode feature) and a map. Each keeps its own camera.
  let view: "street" | "map" = "street";
  let map: MapMode | null = null;
  let streetCam: { position: THREE.Vector3; quaternion: THREE.Quaternion } | null = null;
  let switching = false;
  let disposed = false;
  const down = new THREE.Raycaster();
  // The roof over a point, found only where a building footprint stands.
  const coverHeight = (e: number, n: number): number | null => {
    // A body's width of clearance around each footprint, so the near plane never slices a wall.
    const at = WALL_CLEARANCE_M;
    const d = at * Math.SQRT1_2;
    const spot = (
      [
        [0, 0],
        [at, 0],
        [-at, 0],
        [0, at],
        [0, -at],
        [d, d],
        [d, -d],
        [-d, d],
        [-d, -d],
      ] as const
    ).find(([de, dn]) => walls.inside(toEngine(e + de), toEngine(n + dn)));
    if (!spot) return null;
    e += spot[0];
    n += spot[1];
    down.set(new THREE.Vector3(e, 1000, -n), new THREE.Vector3(0, -1, 0));
    const hit = down.intersectObjects(buildingMeshes, false)[0];
    return hit ? hit.point.y : groundAt(e, n) + 12;
  };
  const baseFog = { near: HAZE_NEAR_M, far: HAZE_FAR_M };
  const setView = async (to: "street" | "map", how: { fresh?: boolean } = {}) => {
    // The map suits walking only: another mode is left first.
    if (to === view || switching || changing || modeId !== def.id) return view;
    switching = true;
    pictureTriangles = null;
    try {
      if (to === "map") {
        map ??= await createMapMode({
          scene,
          camera,
          canvas: opts.canvas,
          groundHeight: groundAt,
          extent: { minE, maxE, minN, maxN },
          eyeHeightM: 1.6,
          coverHeight,
          onInteract: () => opts.ui.setHint(null),
          invalidate,
        });
        if (disposed) {
          map.dispose();
          map = null;
          return view;
        }
        // A walk toward a tapped spot does not carry on behind the map.
        mode.exit();
        streetCam = { position: camera.position.clone(), quaternion: camera.quaternion.clone() };
        input.enable(false);
        opts.ui.showInspection(null);
        opts.ui.setHint("Drag to move. Pinch to zoom. Two fingers turn the view.");
        map.enter(how);
        // From high up the whole town is in view: keep the haze from washing it away.
        const fog = scene.fog as THREE.Fog;
        // Never past the ground's edge, or its straight border shows against the sky.
        fog.far = Math.min(baseFog.far, half * 0.8);
        fog.near = fog.far * 0.35;
      } else {
        const fog = scene.fog as THREE.Fog;
        fog.near = baseFog.near;
        fog.far = baseFog.far;
        map?.exit();
        if (streetCam) {
          camera.position.copy(streetCam.position);
          camera.quaternion.copy(streetCam.quaternion);
          camera.updateMatrixWorld(true);
        }
        input.enable(true);
        opts.ui.setHint(null);
      }
      view = to;
      publishModes();
      shadowFollowDirty();
      invalidate();
    } finally {
      switching = false;
    }
    return view;
  };
  const shadowFollowDirty = () => {
    followed = false;
  };
  // A walking step of the ground runs in slices of at most 5 ms between frames; the drawn ground is swapped when the
  // new one is complete. A newer step stops the one running, which leaves its pieces made and healed for the next.
  const terrainRun = latestRun();
  const walkTerrain = (t: Terrain, e: number, n: number) => {
    const steps = t.steps(e, n);
    if (!steps) return;
    const isCurrent = terrainRun.begin();
    runSlices(steps, () => isCurrent() && !disposed, undefined, TERRAIN_SLICE_MS).then(
      (changed) => {
        if (changed && !disposed) invalidate();
      },
      () => {},
    );
  };
  const frameOnce = () => {
    const now = performance.now();
    if (perf) {
      tickParts = [];
      lapAt = now;
    }
    dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const moving = view === "map" ? map?.update(dt) === true : mode.update(dt) === true || input.active();
    movingNow = moving;
    if (panels.length) {
      const from = performance.now();
      for (const panel of panels) panel.update(dt);
      panelTime.ms += performance.now() - from;
      panelTime.frames++;
    }
    streamStep?.();
    publishModes();
    if (pickTiers()) {
      dirty = true;
      renderer.shadowMap.needsUpdate = true;
    }
    lap("moving and streaming");
    // Trees in view take the leaves first, so a turn re-sorts them; the shadow map follows who casts.
    for (const lv of treeLevels) {
      if (lv.refresh(camera)) {
        dirty = true;
        renderer.shadowMap.needsUpdate = true;
      }
    }
    lap("trees");
    // A water in view ripples with the clock; one out of view does nothing. A proof render holds the clock at 0.
    for (const { result } of built) if (result.animate?.(now / 1000, camera)) dirty = true;
    lap("water");
    if (terrain) walkTerrain(terrain, camera.position.x, -camera.position.z);
    // After the first build is settled nothing else slices the far ground: it comes a few ms a frame.
    if (
      !resolveCells &&
      terrain?.pending() &&
      terrain.buildWaiting(4, [camera.position.x, -camera.position.z])
    )
      dirty = true;
    lap("ground");
    for (const street of streets)
      for (const result of street.built) if (result.animate?.(now / 1000, camera)) dirty = true;
    if (streetWaters.sync(shownIn)) dirty = true;
    if (streetWaters.animate(now / 1000, camera)) dirty = true;
    for (const lv of streetTrees) {
      if (lv.refresh(camera)) {
        dirty = true;
        renderer.shadowMap.needsUpdate = true;
      }
    }
    lap("street trees and water");
    if (eraMoving(now)) {
      stepEra(now);
      dirty = true;
    }
    // The shadow map is only redrawn on request: a new sequence number or era changes who casts.
    if (sharedUniforms.seq.value !== shadowSeq || sharedUniforms.era.value !== shadowEra) {
      shadowSeq = sharedUniforms.seq.value;
      shadowEra = sharedUniforms.era.value;
      renderer.shadowMap.needsUpdate = true;
      dirty = true;
    }
    if (shadowPending && mayRedraw(lastFollowMs, now)) dirty = true;
    lap("era and shadow");
    if (dirty || moving) {
      followShadow();
      drawingWhileMoving = moving;
      drawFrame();
      drawingWhileMoving = false;
      dirty = false;
      lap("draw");
      afterFrame?.();
      frames++;
      if (perf) {
        // Frame times count only while moving, and not across a pause where nothing was drawn.
        // A sample needs the tick before to have been drawn while moving too, so a stop or a start never counts.
        // `now` was taken before this draw, so a frame that ran two draws shows up as the next tick's gap: skip that one.
        if (moving && wasMoving && lastDrawMs !== null) {
          samples.push({ at: now, ms: now - lastDrawMs, parts: partsBefore });
          // Old samples go only when a new one arrives, so a stop leaves the whole last window to read.
          while (samples.length && samples[0]!.at < now - FPS_WINDOW_MS) samples.shift();
        }
        lastDrawMs = drewTwice ? null : now;
      }
    }
    if (perf) {
      wasMoving = moving;
      partsBefore = tickParts;
    }
    if (now - fpsT > 1000) {
      stats.fps = (frames * 1000) / (now - fpsT);
      frames = 0;
      fpsT = now;
      publish();
    }
  };
  // A link made by `report()` opens at exactly its view, in the mode it was made in.
  if (opts.start && opts.startExact && !det) {
    if (opts.startView === "map") await setView("map");
    applyPose(camera, opts.start);
    // The map must not treat the linked place as a move to settle on the first frame.
    if (opts.startView === "map") (map as MapMode | null)?.sync();
    shadowFollowDirty();
  }
  // Far detail left to build: the nearest is built before the first frame, the rest in slices after it. Cell
  // geometry goes to a module worker when one starts, and is built here, in slices, when none does.
  const deferredLeft = () =>
    built.reduce((n, b) => n + (b.result.deferred?.remaining() ?? 0), terrain?.pending() ?? 0);
  // The worker's script is not asked for until the first picture is drawn: the jobs built before it run on this
  // thread, and the rest go to the worker once the street is on screen.
  const workerWanted = !(det || opts.worker === false);
  let chunkWorker: ChunkWorker | null = null;
  let inFlight = 0;
  let resolveCells: (() => void) | null = null;
  const addDeferred = (
    layer: (typeof built)[number]["layer"],
    result: Built,
    made: Built["pickables"],
    touched = false,
  ) => {
    // A job that made nothing leaves the scene as it was: no shadow redraw, no second draw on the next frame.
    if (!made.length && !touched) return;
    for (const p of made) {
      pickables.push({ ...p, layer, features: result.features });
      meshes.push(p.mesh);
      if (layer.render?.recipe === "building") buildingMeshes.push(p.mesh);
    }
    drawsAtLastDetail = draws;
    // The new meshes stand in the scene already: their world matrices are made fresh now.
    result.object.updateMatrixWorld(true);
    if (perf) {
      result.object.traverse((o) => {
        if (o instanceof HouseLevels && !homeLevels.includes(o)) homeLevels.push(o);
      });
      homeTriangles = undefined;
    }
    // `pictureTriangles` stays: walking frames stay single-pass, and the next still frame takes the picture fresh.
    dirty = true;
    renderer.shadowMap.needsUpdate = true;
  };
  /** Ready to say "everything is built": nothing waits, nothing is out at the worker. Draws once with it all in. */
  const settleCells = () => {
    if (!resolveCells || deferredLeft() > 0 || inFlight > 0) return;
    const done = resolveCells;
    resolveCells = null;
    const settled = () => {
      afterFrame = null;
      if (!disposed) publish();
      performance.mark("opentown:detail-built", {
        detail: { drawsSinceLastDetail: draws - drawsAtLastDetail },
      });
      done();
    };
    if (movingNow && !disposed) {
      // While the walker moves, the next animation frame draws it all in, once; it is built, drawn and counted only then.
      afterFrame = settled;
      dirty = true;
      return;
    }
    if (!disposed) {
      drawFrame();
      dirty = false;
    }
    settled();
  };
  /** Starts the nearest jobs until `budgetMs` is spent (at least one when any is left); true while more are left. */
  const buildCells = (budgetMs: number): boolean => {
    const focus: [number, number] = [camera.position.x, camera.position.z];
    const from = performance.now();
    // The ground far from the walker comes first: it is one step the rest do not wait on. Its pieces are joined once, at the end.
    if (terrain?.pending()) {
      if (terrain.buildWaiting(budgetMs, [camera.position.x, -camera.position.z])) {
        dirty = true;
        drawsAtLastDetail = draws;
      }
      if (performance.now() - from >= budgetMs) return deferredLeft() > 0;
    }
    let ran = 0;
    for (
      let b = built.find((x) => x.result.deferred?.remaining());
      b;
      b = built.find((x) => x.result.deferred?.remaining())
    ) {
      if (ran && performance.now() - from >= budgetMs) break;
      const job = b.result.deferred!.next(focus)!;
      ran++;
      if (job.chunk && chunkWorker) {
        inFlight++;
        chunkWorker
          .build(job.chunk.tris, job.chunk.eye)
          .then(
            (made) => made,
            () => {
              // The worker died or could not run: this one and the rest are built here.
              chunkWorker?.stop();
              chunkWorker = null;
              return undefined;
            },
          )
          .then((made) => {
            inFlight--;
            if (!disposed) addDeferred(b.layer, b.result, job.finish(made), job.touches);
            settleCells();
          });
      } else addDeferred(b.layer, b.result, job.finish(), job.touches);
    }
    return deferredLeft() > 0;
  };
  let cellsBuilt: Promise<void> = Promise.resolve();
  if (det) while (buildCells(Infinity));
  else if (deferredLeft()) buildCells(opts.firstFrameMs ?? FIRST_FRAME_CELLS_MS);

  // The first frame is drawn here, so the counts and build time are real before anything reads them.
  terrain?.update(camera.position.x, -camera.position.z, true, terrainNearM);
  pickTiers();
  followShadow();
  // Compile every material off the main thread (KHR_parallel_shader_compile) before the first frame.
  const compileFrom = performance.now();
  await precompile(renderer, scene, camera);
  if (det) await settleWater();
  drawFrame(() => {
    if (perf) compileMs = performance.now() - compileFrom;
    stats.buildMs = performance.now() - t0;
  });
  dirty = false;
  publish();

  // The photographed sky is asked for only now, with the street ready. The painted sky stays until it
  // arrives, and for good when it fails, when the town has no setting, or at night.
  performance.mark("opentown:street-ready");
  if (det || !(deferredLeft() || inFlight)) performance.mark("opentown:detail-built");
  if (workerWanted && !disposed) chunkWorker = startChunkWorker();
  if (!det && (deferredLeft() || inFlight))
    cellsBuilt = new Promise<void>((done) => {
      resolveCells = done;
      // One way to build in slices: `runSlices` gives input and drawing a turn whenever a slice has used its budget.
      function* cellSteps() {
        while (!disposed) {
          const from = performance.now();
          const more = buildCells(CELL_SLICE_MS);
          const took = performance.now() - from;
          sliceLog.count++;
          sliceLog.maxMs = Math.max(sliceLog.maxMs, took);
          if (took > CELL_SLICE_MS) sliceLog.overBudget++;
          if (!more) return;
          yield;
        }
      }
      // The first slice waits one turn, so the page gets its first frame out before any of them runs.
      void new Promise((turn) => setTimeout(turn, 0))
        .then(() => runSlices(cellSteps(), () => !disposed, undefined, CELL_SLICE_MS))
        .then(() => {
          if (disposed) return done();
          settleCells();
        });
    });
  const skySetting =
    dark || opts.skyColor || hourSky.kind === "drawn" ? null : readSkySetting(manifest.settings);
  const drawnSkyWanted = !dark && !opts.skyColor && hourSky.kind === "drawn" ? hourSky : null;
  const sky: Promise<{ credit: string } | null> = skySetting
    ? loadSky(skySetting, opts.skyLoader, lowPower).then(
        (dome) => {
          if (disposed) {
            dome.dispose();
            return null;
          }
          scene.add(dome.mesh);
          skyDome.visible = false;
          skyDome = dome.mesh;
          skyDome.raycast = () => {};
          scene.background = new THREE.Color(dome.horizon);
          (scene.fog as THREE.Fog).color.set(dome.horizon);
          // The sun comes from the bright side of the picture, at the same height as before.
          const dir = light.position.clone().sub(light.target.position);
          const h = Math.hypot(dir.x, dir.z);
          const a = (dome.sunAzimuth * Math.PI) / 180;
          light.position.set(
            light.target.position.x + Math.sin(a) * h,
            light.position.y,
            light.target.position.z - Math.cos(a) * h,
          );
          setWindowSky(windowSkyFor(false, sunToward(), dome.horizon));
          nearLight?.position.copy(light.position).add(nearLight.target.position).sub(light.target.position);
          renderer.shadowMap.needsUpdate = true;
          dirty = true;
          pictureTriangles = null;
          if (det) drawFrame();
          // The counts include the sky just added, in every mode, so a reader never sees the pre-sky figures.
          publish();
          return { credit: dome.credit };
        },
        (e) => {
          console.warn("the sky picture could not be loaded, so the painted sky stays", e);
          return null;
        },
      )
    : drawnSkyWanted
      ? loadDrawnSky(drawnSkyWanted.look, towardSun(sun), lowPower).then(
          (dome) => {
            if (disposed) {
              dome.dispose();
              return null;
            }
            scene.add(dome.mesh);
            skyDome.visible = false;
            skyDome = dome.mesh;
            skyDome.raycast = () => {};
            drawnSunToward = towardSun(sun);
            scene.background = new THREE.Color(dome.horizon);
            (scene.fog as THREE.Fog).color.set(dome.horizon);
            setWindowSky(windowSkyFor(false, sunToward(), dome.horizon));
            dirty = true;
            pictureTriangles = null;
            if (det) drawFrame();
            publish();
            // Their sky is code, not a photograph: there is no credit line to show.
            return null;
          },
          (e) => {
            console.warn("the drawn sky could not be loaded, so the painted sky stays", e);
            return null;
          },
        )
      : Promise.resolve(null);
  if (det) await sky;
  // A streamed town's moment is set once its release is read; until then there is no moment to keep.
  let seqReady = !loaded.streamed || det || resume !== null;
  let timeLapse: TimeLapse | null = null;
  let timeLapseReady: (t: TimeLapse | null) => void = () => {};
  const timeLapseWhenReady = new Promise<TimeLapse | null>((r) => {
    timeLapseReady = r;
  });
  if (!loaded.streamed) timeLapseReady(null);
  const keepPlace = () => {
    if (disposed || !seqReady) return;
    try {
      // A moment picked in the time-lapse is never kept: the place is, at today's moment, so a reload opens today's town.
      const seq = timeLapse?.state.open ? timeLapse.today : sharedUniforms.seq.value;
      saveResume(sessionStorage, resumeId, {
        camera: modeId !== def.id && walkerSpec ? walkerSpec : cameraSpecOf(camera),
        seq,
      });
    } catch {
      // Storage the page may not use only costs the resume.
    }
  };
  const keepPlaceHidden = () => {
    if (document.visibilityState === "hidden") keepPlace();
  };
  if (resumable) {
    addEventListener("pagehide", keepPlace);
    document.addEventListener("visibilitychange", keepPlaceHidden);
  }
  // A lost context stops the drawing; three rebuilds its GPU objects on the restore, and the frame loop starts again.
  const stopWatchingContext = watchContext(opts.canvas, {
    lost: () => {
      renderer.setAnimationLoop(null);
    },
    restored: () => {
      renderer.shadowMap.needsUpdate = true;
      invalidate();
      if (!det && !disposed) renderer.setAnimationLoop(frameOnce);
      else if (det) void settleWater().then(() => drawFrame());
    },
  });
  // The whole-town area is drawn from its tile pyramid: the land and the rough town first, then what is in view, then
  // the squares nearest the walker as the full street, built by the same recipes a small area is.
  let session: TileSession | null = null;
  /** Whether the shown release has every square near the walker built (or given up on): set once streaming starts. */
  let squaresNearIn = () => false;
  let pyramidRelease = "";
  /** The streets of each release's tiles: each renderer's own, so two releases never mix. */
  const nearOf = new Map<TownTiles, NearStreets>();
  // The reach of a rider who has said where they are (`map.lookAhead`): each release's tiles are asked for the squares on
  // it, and its near streets build them, so the street and its walls are there before the rider is.
  const aheadOf = new Map<TownTiles, RoadLookAhead>();
  let lookAheadOf: ((rider: Rider | null) => void) | null = null;
  let streetInOf: ((e: number, n: number) => boolean) | null = null;
  // Whether the town shows a past moment: the time-lapse is open on any moment but today.
  let pastOf: () => boolean = () => false;
  /** Each release's chunk index once read: a square it lists nothing for holds nothing. */
  const indexOfRelease = new Map<string, ReadonlyMap<string, readonly { layers: object }[]>>();
  let aheadKey = "";
  let tilesMade = 0;
  let tilesOriginH = 0;
  // The roads of the outlines read so far, as a graph made again only when more came in.
  let graphRevision = -1;
  let graphOfRoads = new RoadGraph([]);
  const roadGraph = (): RoadGraph => {
    const revision = outlines?.revision ?? 0;
    if (revision !== graphRevision) {
      graphRevision = revision;
      graphOfRoads = new RoadGraph(mapShapes().roads.map((r) => r.line));
    }
    return graphOfRoads;
  };
  let usedStreets = "";
  const chunkM = manifest.chunk_size_m;
  const streamCache = createStreamCache();
  const streamQueues = createStreamQueues();
  const startStreaming = async () => {
    const p = await pyramidAsked;
    if (!p || disposed) {
      timeLapseReady(null);
      gate.open();
      return;
    }
    // Without a kept place the moment is the release's latest: a building born at or before it is live.
    let highWater = p.manifest.high_water_seq;
    sharedUniforms.seq.value = startSeq(resume, highWater);
    seqReady = true;
    // The time-lapse is built closed: it asks for nothing and touches nothing until someone opens it.
    const beats = beatsOf(p.manifest.world_events);
    timeLapse = new TimeLapse({
      beats,
      today: () => highWater,
      setSeq: (seq, wave = WAVE_FULL) => {
        sharedUniforms.seq.value = seq;
        sharedUniforms.wave.value = wave;
        invalidate();
      },
      readPast: (id, signal) => p.past(id, signal),
      pastSuperchunks: () => p.pastSuperchunks,
      frame: (cb) => {
        const h = requestAnimationFrame(cb);
        return () => cancelAnimationFrame(h);
      },
    });
    if (opts.year != null) timeLapse.open(opts.year);
    timeLapseReady(timeLapse);
    // One row for each colour a tile draws: a town of eighteen thousand buildings uses many thousands.
    const versions = new VersionTable(TIME_TEXTURE_WIDTH * STREAM_TIME_ROWS);
    const [width, height] = [TIME_TEXTURE_WIDTH, STREAM_TIME_ROWS];
    const data = {
      width,
      height,
      time: new Uint32Array(width * height * 4),
      color: new Uint8Array(width * height * 4),
    };
    const { time, color } = createTimeTextures(data);
    const uniforms = {
      time,
      color,
      facades: facadeTextures(undefined, lowPower).facades,
      shared: sharedUniforms,
    };
    let packedRevision = -1;
    const repack = () => {
      if (packedRevision === versions.revision) return;
      packedRevision = versions.revision;
      const packed = packVersions(versions.rows.slice(0, width * height), width);
      data.time.set(packed.time);
      data.color.set(packed.color);
      time.needsUpdate = color.needsUpdate = true;
    };
    const material = () => chunkMaterial(uniforms);
    // The land: the whole town's hills before any square of it has loaded. The flat sheet gives way to it.
    const townLand = new TownLand(landMaterial(), chunkM);
    land = townLand;
    scene.add(townLand.group);
    const flatSheets = [...groundMeshes];
    const landIn = loadLand(
      townLand,
      p.land,
      (url) => early.take(url) ?? fetch(url),
      () => invalidate(),
    ).then(() => {
      // Once all the land is in the flat sheet goes; a stretch whose file failed keeps it under the rest.
      // Without ground there is no land file and the flat sheet stays.
      if (!landIsWhole(townLand.count, p.land.size)) return;
      for (const m of flatSheets) {
        m.removeFromParent();
        const at = groundMeshes.indexOf(m);
        if (at >= 0) groundMeshes.splice(at, 1);
      }
      invalidate();
    });
    const originH = p.manifest.origin_enu_f64[2];
    const landAt = (e: number, n: number) => {
      const h = townLand.height(e, n);
      return h === null ? null : h + originH;
    };
    // The squares' street files and ground come from the area's own index, read when the first street is wanted.
    const releaseOf = (t: TownTiles) => t.release;
    // Each release's own index, read the first time one of its squares wants its street: never with the town.
    const viaEarly = early.through((url, init) => fetch(url, init));
    const filesOfRelease = new Map<string, Promise<StreetFiles>>();
    const filesOf = (q: NonNullable<Awaited<typeof pyramidAsked>>): Promise<StreetFiles> => {
      let made = filesOfRelease.get(q.release);
      if (!made) {
        made = (async (): Promise<StreetFiles> => {
          const index = await loadAreaIndex(
            q.base,
            q.release_manifest,
            pickArea(q.release_manifest, opts.area) ?? loaded.area,
            viaEarly as typeof fetch,
          );
          indexOfRelease.set(q.release, index);
          const pinned = new PinnedFetch(q.release, new Set(indexLinks(q.base, index)), viaEarly);
          return {
            manifest: q.release_manifest,
            frame: projector(q.release_manifest.frame.origin),
            base: q.base,
            index,
            json: async (url) => {
              const res = await pinned.fetch(url);
              if (!res.ok) throw new Error(`${res.status} loading ${url}`);
              return res.json();
            },
          };
        })();
        // A failed read is asked for again by the next square.
        made.catch(() => filesOfRelease.delete(q.release));
        filesOfRelease.set(q.release, made);
      }
      return made;
    };
    // The round map's outlines, read from the layer files of the squares it asks for, when it asks.
    readPondAt = async (at) => readPond(await filesOf(p), at);
    rough = new RoughOutlines({
      urls: p.manifest.superchunks.flatMap((s) => (s.lod2 ? [new URL(s.lod2.url, p.base).href] : [])),
      read: async (url) => {
        const res = await viaEarly(url);
        if (!res.ok) throw new Error(`${res.status} loading ${url}`);
        return decodeBinary(new Uint8Array(await res.arrayBuffer()));
      },
      changed: invalidate,
      onError: (e, url) => console.warn(`the round map could not read the rough file ${url}`, e),
    });
    outlines = new TownOutlines({
      files: () => filesOf(p),
      size: chunkM,
      toLocal: toLocalPt,
      changed: invalidate,
      onError: (e, cell) => console.warn(`the round map could not read the outlines of square ${cell}`, e),
    });
    // The index is read now, with the rough files, so the opening square's street files start as soon as it is in.
    void filesOf(p).then(
      (files) => {
        early.start(openingStreetFiles(files, startCamera.position), (url, init) => fetch(url, init));
      },
      () => {}, // a failed read is asked for again by the first square that wants its street
    );
    // The land is waited for, but never for long: a stalled file must not keep the whole town from showing.
    const landReady = Promise.race([landIn, new Promise((resolve) => setTimeout(resolve, LAND_WAIT_MS))]);
    const streetLook: StreetLook = {
      materials: mats,
      grass: groundMat,
      concrete,
      lowPower,
      dark,
      daylight: ctxR.daylight,
      yieldTurn: nextTurn,
      chunkWorker: () => chunkWorker,
      waters: streetWaters,
    };
    const pastNow = () =>
      !!timeLapse?.state.open &&
      (sharedUniforms.seq.value !== highWater || sharedUniforms.wave.value !== WAVE_FULL);
    pastOf = pastNow;
    const makeTiles = (q: NonNullable<Awaited<typeof pyramidAsked>>): TownTiles => {
      const t = createTownTiles({
        tilesetUrl: q.tilesetUrl,
        links: q.links,
        release: q.release,
        fetcher: early.through((url, init) => fetch(url, init)),
        material,
        versions,
        cache: streamCache,
        queues: streamQueues,
        originH: q.manifest.origin_enu_f64[2],
        landAt,
        landReady,
        yieldTurn: nextTurn,
      });
      if (manifest.chunk_size_m === CHUNK_M)
        nearOf.set(
          t,
          new NearStreets({
            sites: () => t.plugin.sites.values(),
            build: async (cell) => buildStreet(await filesOf(q), streetLook, cell),
            size: chunkM,
            empty: (cell) => {
              const index = indexOfRelease.get(q.release);
              // A square of only ground, or only of layers that get no street tile, has no street tile:
              // it is empty, as the outlines count it.
              return (
                !!index && !holdsStreet(index.get(`${cell[0]}_${cell[1]}`) ?? [], q.release_manifest.layers)
              );
            },
            reach: opts.streetReachM,
            originH: q.manifest.origin_enu_f64[2],
            shown: (site) => shownIn(site.root),
            // The full streets know only today's town: at any other moment the squares show their simple, dated form.
            past: pastNow,
            changed: () => {
              // The shadow map is drawn only when asked: a street that arrives or leaves casts a new shadow.
              renderer.shadowMap.needsUpdate = true;
              invalidate();
            },
            onError: (e, cell) =>
              console.warn(`the street of square ${cell.join("_")} could not be built`, e),
          }),
        );
      // A rider's reach is asked of each release's tiles too; a tile set made after the rider spoke is asked at once.
      const look = new RoadLookAhead(roadGraph(), AHEAD_SPHERE_M);
      t.renderer.registerPlugin(look.plugin);
      aheadOf.set(t, look);
      tilesOriginH = q.manifest.origin_enu_f64[2];
      tilesMade++;
      return t;
    };
    pyramidRelease = p.release;
    streetInOf = (e, n) => {
      const near = session?.current ? nearOf.get(session.current) : undefined;
      return near?.squareIn(e, n) ?? false;
    };
    lookAheadOf = (rider) => {
      // The outlines of the streets it runs along are read for the same reach, so the reach has roads to follow.
      if (rider)
        outlines?.need({
          e: rider.e,
          n: rider.n,
          radiusM: Math.max(Math.abs(rider.speedMps), MIN_REACH_MPS.drive) * LOOK_AHEAD_S,
        });
      // The same moment (to a few metres, a few degrees and a metre a second) asks for the same squares.
      const key = rider
        ? [
            outlines?.revision ?? 0,
            tilesMade,
            Math.round(rider.e / 8),
            Math.round(rider.n / 8),
            Math.round(rider.headingRad * 8),
            Math.round(rider.speedMps),
          ].join("|")
        : `off|${tilesMade}`;
      if (key === aheadKey) return;
      aheadKey = key;
      for (const [t, look] of aheadOf) {
        look.graph = roadGraph();
        const reach = rider
          ? look.update(
              "drive",
              [rider.e, rider.n],
              [Math.sin(rider.headingRad), Math.cos(rider.headingRad)],
              Math.abs(rider.speedMps),
              tilesOriginH + groundAt(rider.e, rider.n),
            )
          : look.update("walk", [0, 0], undefined, 0, 0);
        // The squares on the reach, the nearest the rider first.
        const from = rider ?? { e: 0, n: 0 };
        nearOf
          .get(t)
          ?.setAhead(
            [...reach].sort(
              (a, b) => Math.hypot(a[0] - from.e, a[1] - from.n) - Math.hypot(b[0] - from.e, b[1] - from.n),
            ),
          );
      }
      invalidate();
    };
    const first = makeTiles(p);
    session = new TileSession(
      first,
      (t) => {
        t.renderer.group.name = "town-tiles";
        scene.add(t.renderer.group);
        t.renderer.addEventListener("load-model", invalidate);
        t.renderer.addEventListener("tile-visibility-change", invalidate);
        invalidate();
      },
      (t) => {
        nearOf.get(t)?.dispose();
        nearOf.delete(t);
        aheadOf.delete(t);
        scene.remove(t.renderer.group);
        t.renderer.dispose();
        invalidate();
      },
    );
    /** The release is ready to replace the shown one: its tiles are at rest and the squares near the walker have their street. */
    const ready = (t: TownTiles) => {
      const near = nearOf.get(t);
      return isSettled(t) && (!near || near.ready(camera.position.x, -camera.position.z));
    };
    // The first view is drawn when the land is in (or given up on) and the rough houses and streets in view are shown.
    void landReady.then(() => gate.landIn());
    squaresNearIn = () => (session ? ready(session.current) : false);
    streamStep = () => {
      const s = session;
      if (!s) return;
      reseat();
      for (const t of [s.current, s.next]) {
        if (!t) continue;
        t.renderer.setCamera(camera);
        t.renderer.setResolutionFromRenderer(camera, renderer);
        t.renderer.update();
        nearOf.get(t)?.update(camera.position.x, -camera.position.z, headingOf(camera));
      }
      repack();
      if (s.step(ready)) invalidate();
      gate.offer(roughTownDrawn(s.current));
      // At rest: the shown release has everything and no newer one waits, for a few frames in a row.
      quietFrames = !s.next && !s.pending && ready(s.current) ? quietFrames + 1 : 0;
      if (quietFrames >= REST_FRAMES) {
        restResolve();
        for (const done of restWaiters.splice(0)) done();
        // Everything asked for is in: a view with no town tile in it (the sky, past the edge) has nothing more to wait for.
        gate.open();
      }
      // What walking uses follows the squares drawn as a full street now, and the land leaves them.
      const near = nearOf.get(s.current);
      const held = near?.held() ?? [];
      if (held.length !== obstacleStreets.length || held.some((h, k) => h !== obstacleStreets[k]))
        obstacleStreets = held;
      const now = near ? `${releaseOf(s.current)}:${near.covered().sort().join(",")}` : "";
      if (now !== usedStreets) {
        usedStreets = now;
        useStreets(near?.streets() ?? []);
        townLand.cover(near?.covered() ?? [], near?.streets() ?? []);
        renderer.shadowMap.needsUpdate = true;
        invalidate();
      }
    };
    // A newer release is only offered; it replaces this one at a safe point, never while two would draw together.
    const lookForNewer = async () => {
      if (document.visibilityState !== "visible" || disposed) return;
      const seen: { outOfDate?: PageOutOfDate } = {};
      const next = await loadPyramid(opts.dataBase, opts.town).catch((e) => {
        if (e instanceof PageOutOfDate) seen.outOfDate = e;
        return null;
      });
      // The release shown may hold a home hidden since: stop drawing it, never stay on it or go back to an older one.
      if (seen.outOfDate && !disposed) {
        opts.onOutOfDate?.(seen.outOfDate);
        return;
      }
      if (next && next.release !== pyramidRelease && !disposed) {
        pyramidRelease = next.release;
        // A walker at the latest moment follows the new release's; one who stepped back in time stays there.
        sharedUniforms.seq.value = followSeq(
          sharedUniforms.seq.value,
          highWater,
          next.manifest.high_water_seq,
        );
        highWater = next.manifest.high_water_seq;
        // The beats and the past files are the new release's: the controls close first, so nothing old stays on show.
        timeLapse?.replaceRelease({
          beats: beatsOf(next.manifest.world_events),
          readPast: (id, signal) => next.past(id, signal),
          pastSuperchunks: () => next.pastSuperchunks,
        });
        invalidate();
        session?.offer(() => makeTiles(next));
      }
    };
    document.addEventListener("visibilitychange", lookForNewer);
    // A proof render has no frame loop: the town is stepped on a timer until it is at rest, drawing as it changes.
    const timer = det
      ? setInterval(() => {
          streamStep?.();
          if (dirty) {
            dirty = false;
            // Streets built since the last draw may hold water: it takes their material before the picture is drawn.
            void settleWater().then(() => drawFrame());
          }
        }, 16)
      : null;
    void atRest.then(() => timer && clearInterval(timer));
    stopStreaming = () => {
      if (timer) clearInterval(timer);
      document.removeEventListener("visibilitychange", lookForNewer);
      for (const t of [session?.current, session?.next]) if (t) t.renderer.dispose();
      for (const near of nearOf.values()) near.dispose();
      nearOf.clear();
      aheadOf.clear();
      lookAheadOf = null;
      streetInOf = null;
      pastOf = () => false;
      townLand.dispose();
      session = null;
      time.dispose();
      color.dispose();
    };
  };
  // Frames in a row the shown town has been complete for; a jump starts the count again.
  let quietFrames = 0;
  let streamStep: (() => void) | null = null;
  let stopStreaming: (() => void) | null = null;
  // Resolves once the town has drawn everything it was asked for and nothing more is coming: a proof render waits on it.
  let restResolve: () => void = () => {};
  const atRest = new Promise<void>((resolve) => {
    restResolve = resolve;
  });
  if (!loaded.streamed) restResolve();
  const restWaiters: (() => void)[] = [];
  // Resolves once a streamed town's land and its rough houses and streets in view are drawn together: the page keeps
  // its loading picture until then. At once for an area opened whole.
  const gate = firstViewGate(FIRST_VIEW_WAIT_MS);
  const firstView = gate.opened;
  if (!loaded.streamed) gate.open();
  if (loaded.streamed)
    startStreaming().catch((e) => {
      // A town that fails to start is shown as it is: the page never stays on its loading picture for it.
      console.warn("the town's streaming could not start", e);
      timeLapseReady(null);
      gate.open();
    });
  if (!det) renderer.setAnimationLoop(frameOnce);
  // Panels (the round map) start after the first picture and the far detail, so neither comes later or larger for them.
  const startPanels = async () => {
    if (det || !opts.round) return;
    for (const id of enabled) {
      if (!PANEL_FEATURE_IDS.includes(id)) continue;
      const d = await opts.features[id]!();
      if (disposed) return;
      const panel = d.setup(ctx, settingsOf(d));
      panel.enter(startCamera);
      panels.push(panel);
      if (id === "minimap") opts.onRoundReady?.();
    }
  };
  // `?go=<mode>`: once the street is up, start in that mode if the town has it and the build does.
  if (opts.go && !det)
    void firstView
      .then(async () => {
        await pickMode(opts.go!, true);
        // A mode the town or the build lacks changes nothing; the page drops the `go` it could not follow.
        if (modeId === def.id) opts.onGoMissed?.();
      })
      .catch((e) => console.warn("go failed", e));
  void Promise.all([firstView, cellsBuilt])
    .then(() => new Promise((r) => setTimeout(r, 0)))
    .then(startPanels)
    .catch((e) => console.warn("a panel could not start", e));
  // The town past the area, after the page has had its turn to say the street is ready; it changes nothing else.
  const backdrop = attachBackdrop({
    scene,
    camera,
    dataBase: opts.dataBase,
    // A streamed town's pyramid already draws all of it: nothing is drawn twice.
    ref: loaded.streamed ? undefined : area.backdrop,
    // The far roads that lie on the area's own ground are part of that ground, as paving is: no grass can lie over them.
    onFile: (file) => {
      if (!terrain) return;
      const outlines = farRoadOutlines(file);
      if (!outlines.length) return;
      const group =
        pavingMats.push(new THREE.MeshLambertMaterial({ color: "#85827c", side: THREE.FrontSide })) - 1;
      groundModel.addPavings(
        outlines.map((polygon) => ({ polygon, rank: PAVING_RANK_OTHER + 1, group, tag: -1, keep: true })),
      );
      // A walking step still running would resume against the pieces dropped here.
      terrainRun.cancelAll();
      terrain.reset();
      terrain.update(camera.position.x, -camera.position.z, true);
    },
    // Standing on the town's own ground heights when it has them.
    ...(field ? { groundHeight: (e: number, n: number) => groundModel.baseHeight(e, n) } : {}),
    // After the sky settles too: the background bakes the fog color in, and the sky sets it.
    ready: sky.then(() => new Promise((r) => setTimeout(r, 0))),
    disposed: () => disposed,
    onLoaded: () => (det ? drawFrame() : invalidate()),
  });

  // The view report, built the first time anything asks for it: a page that never asks pays nothing,
  // and nothing here is called from the frame loop.
  const reporter = lazy(() =>
    createReporter({
      camera,
      size: () => ({
        w: opts.canvas.clientWidth || opts.canvas.width,
        h: opts.canvas.clientHeight || opts.canvas.height,
      }),
      pixelRatio: () => renderer.getPixelRatio(),
      frame,
      manifest,
      areaTitle: area.title,
      groundHeight: groundAt,
      groundMeshes: () =>
        loaded.streamed ? ([...groundMeshes, ...streetGround] as THREE.Mesh[]) : groundMeshes,
      groundKind: (m) =>
        m.material === concrete || pavingMats.includes(m.material as THREE.Material) ? "paving" : "lawn",
      pickables: () => (loaded.streamed ? streets.flatMap((s) => s.pickables) : pickables),
      mode: () => view,
      sun: () => {
        const v = light.position.clone().sub(light.target.position);
        return {
          azimuth_deg:
            (Math.round((((((Math.atan2(v.x, -v.z) * 180) / Math.PI) % 360) + 360) % 360) * 100) / 100) % 360,
          elevation_deg: Math.round(((Math.atan2(v.y, Math.hypot(v.x, v.z)) * 180) / Math.PI) * 100) / 100,
        };
      },
      lighting: dark ? "dark" : "light",
      year: timeLapse ? (timeLapse.state.open ? timeLapse.state.year : null) : (opts.year ?? null),
      href: () => location.href,
    }),
  );
  /** Where the walker stands to see a drawn building straight on, or null when it is not drawn. */
  const spotFor = (id: string): CameraSpec | null => {
    const box = reporter().boxOf(id);
    if (!box) return null;
    const road = ctx.query.nearestRoadPoint((box.min.x + box.max.x) / 2, -(box.min.z + box.max.z) / 2);
    return spotBefore(box, road, groundAt, camera.fov, {
      others: reporter().buildingBoxes(id),
      snap: (e, n) => ctx.query.nearestRoadPoint(e, n),
      aspect: camera.aspect,
    });
  };
  const tapListeners = new Set<(t: ViewTap) => void>();
  let stopTaps: (() => void) | null = null;
  /** Watches taps on the canvas, only while someone listens. A tap here is what the walk calls one. */
  const watchTaps = () => {
    const held = new Map<
      number,
      { x: number; y: number; sx: number; sy: number; t: number; moved: boolean }
    >();
    const down = (e: PointerEvent) => {
      if (e.target !== opts.canvas) return;
      for (const h of held.values()) h.moved = true;
      held.set(e.pointerId, {
        x: e.clientX,
        y: e.clientY,
        sx: e.clientX,
        sy: e.clientY,
        t: performance.now(),
        moved: held.size > (held.has(e.pointerId) ? 1 : 0),
      });
    };
    const move = (e: PointerEvent) => {
      const h = held.get(e.pointerId);
      if (h && Math.hypot(e.clientX - h.sx, e.clientY - h.sy) > TAP_PX) h.moved = true;
    };
    const up = (e: PointerEvent) => {
      const h = held.get(e.pointerId);
      held.delete(e.pointerId);
      if (!h || h.moved || performance.now() - h.t >= TAP_MS) return;
      const r = opts.canvas.getBoundingClientRect();
      const tap: ViewTap = {
        time: new Date().toISOString(),
        pick: reporter().pick(e.clientX - r.left, e.clientY - r.top),
      };
      for (const fn of [...tapListeners]) fn(tap);
    };
    const cancel = (e: PointerEvent) => void held.delete(e.pointerId);
    opts.canvas.addEventListener("pointerdown", down);
    opts.canvas.addEventListener("pointermove", move);
    // On the window, so a drag released over other page chrome still ends.
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    return () => {
      opts.canvas.removeEventListener("pointerdown", down);
      opts.canvas.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
  };
  let outline: THREE.Box3Helper | null = null;
  const clearOutline = () => {
    if (!outline) return;
    scene.remove(outline);
    outline.geometry.dispose();
    (outline.material as THREE.Material).dispose();
    outline = null;
  };

  return {
    manifest,
    area,
    stats,
    /** The time-lapse controls' logic once a streamed town's release is read; null before that and for an area opened whole. */
    get timeLapse() {
      return timeLapse;
    },
    /** Resolves with the time-lapse once a streamed town's release is read, or null when there is none to play. */
    timeLapseReady: timeLapseWhenReady,
    backdrop: backdrop.then(() => undefined),
    /** Resolves once all far detail is built, drawn and counted. */
    detailReady: cellsBuilt,
    /** Far detail not yet built, in jobs; zero once `detailReady` has resolved. */
    detailLeft: () => deferredLeft() + inFlight,
    /** Calls to the renderer so far; a browser test reads it each animation frame to show a walk draws once a frame. */
    drawPasses: () => drawPasses,
    /** The time panels took in frame updates so far, milliseconds, and the frames they ran in. */
    panelTime: () => ({ ...panelTime }),
    /** The far detail's slices on this thread: how many, the longest (ms), how many passed `budgetMs`. */
    sliceLog: () => ({ ...sliceLog, budgetMs: CELL_SLICE_MS }),
    /** Resolves when a streamed town shows its land with the rough houses and streets in view; at once for an area opened whole. */
    firstView,
    /** Resolves when a streamed town is at rest; at once for an area opened whole. */
    atRest,
    /** Resolves the next time a streamed town is at rest (after a jump, once the squares round the new spot are in); at once for an area opened whole. */
    nextRest: (): Promise<void> =>
      loaded.streamed ? new Promise<void>((resolve) => restWaiters.push(resolve)) : Promise.resolve(),
    ctx,
    /** Starts (or, for the person, returns to) a mode, as the switcher does; `force` is for an address. */
    pickMode,
    /** Resolves once the sky picture is drawn (with its credit), or null when the painted sky stays (or the sky is drawn in code, which has no credit). */
    sky,
    /** The direction toward the sun in the sky drawn in code (scene axes, a unit vector), or null while the sky is the photograph or the painted one. */
    drawnSunToward: (): [number, number, number] | null => drawnSunToward,
    /** Draws once and publishes the counts, so a test that moved the camera reads the new view's numbers. */
    async render() {
      if (det) await settleWater();
      drawFrame();
      publish();
    },
    /** For browser tests: puts the camera back, redraws the shadow box under it and the picture once, and publishes the counts. */
    settle(position: THREE.Vector3, quaternion: THREE.Quaternion) {
      camera.position.copy(position);
      camera.quaternion.copy(quaternion);
      camera.updateMatrixWorld(true);
      // No walking frame may run after this: stop the loop, and sort houses and trees afresh from the pose.
      renderer.setAnimationLoop(null);
      scene.traverse((o) => {
        if (o instanceof HouseLevels || o instanceof ShellLevels) o.reset();
      });
      for (const lv of treeLevels) {
        lv.reset();
        lv.refresh(camera);
      }
      pickTiers();
      // A walking step still running would swap the old pose's ground in after this.
      terrainRun.cancelAll();
      terrain?.update(camera.position.x, -camera.position.z, true);
      renderer.shadowMap.needsUpdate = true;
      shadowFollowDirty();
      shadowPending = false;
      followShadow();
      drawFrame();
      publish();
    },
    /** Street level or map; resolves to the one now showing. */
    setView,
    get view() {
      return view;
    },
    /** Everything about where the viewer stands and what is on screen, as plain JSON (see docs/view-report.md). */
    report: () => reporter().report(),
    /** What is at one screen point (CSS pixels from the canvas's top left). */
    pick: (x: number, y: number): ViewPick => reporter().pick(x, y),
    /** Told of every tap with its time and pick result; returns the way to stop. A tap does what it did. */
    onPick(listener: (t: ViewTap) => void): () => void {
      tapListeners.add(listener);
      stopTaps ??= watchTaps();
      return () => {
        tapListeners.delete(listener);
        if (!tapListeners.size) {
          stopTaps?.();
          stopTaps = null;
        }
      };
    },
    /** The current frame as a PNG, drawn and read in the same task so the drawing buffer is never blank. */
    snapshot(): Promise<Blob> {
      drawFrame();
      return new Promise((resolve, reject) =>
        opts.canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("the frame could not be read"))),
          "image/png",
        ),
      );
    },
    /**
     * Opens the card of one building by its id, as a link does. With `stand`, the walker first goes where it can be
     * seen (street level only). False, and nothing changes, for an id that is not loaded or is not a building.
     */
    openThing(id: string, stand: boolean): boolean {
      const info = ctx.query.inspect(id);
      if (!info?.layer || manifest.layers.find((l) => l.key === info.layer)?.render?.recipe !== "building")
        return false;
      // A spot picked before the squares round the house are built would use a part of the streets and houses.
      const spot = stand && view === "street" && (!loaded.streamed || squaresNearIn()) ? spotFor(id) : null;
      if (spot) {
        mode.enter(spot);
        invalidate();
      }
      opts.ui.showInspection(info);
      return true;
    },
    /**
     * Where a published building stands (east, north, local metres), for a link that names one the page has not
     * loaded. Reads one small file, and only when asked. Null for an id the release does not publish, hidden or never made.
     */
    async whereIs(id: string): Promise<[number, number] | null> {
      return (await pyramidAsked)?.spotOf(id) ?? null;
    },
    /**
     * Moves the walker to where a loaded building is seen straight on, once the squares round the walker are built, or
     * at once with `force`. Null while they are not in (nothing changes); false when there is no spot (map view, or the
     * building is not drawn); true when the walker moved.
     */
    standBefore(id: string, force = false): boolean | null {
      if (view !== "street") return false;
      if (loaded.streamed && !force && !squaresNearIn()) return null;
      const spot = spotFor(id);
      if (!spot) return false;
      mode.enter(spot);
      invalidate();
      return true;
    },
    /** Moves the walker to a spot, so the squares there load. False, and nothing changes, in the map view. */
    standAt(e: number, n: number): boolean {
      if (view !== "street") return false;
      mode.enter({
        position: { e, n, u: groundAt(e, n) + 1.6 },
        yaw_deg: 0,
        pitch_deg: 0,
        roll_deg: 0,
        vfov_deg: camera.fov,
      });
      invalidate();
      return true;
    },
    /** Where the walker stands to see a loaded building straight on, or null for an id that is not one. */
    standingSpot(id: string): CameraSpec | null {
      const info = ctx.query.inspect(id);
      if (!info?.layer || manifest.layers.find((l) => l.key === info.layer)?.render?.recipe !== "building")
        return null;
      return spotFor(id);
    },
    /**
     * Moves to exactly this camera, in street level or in the map view, as a link with `exact=1` opens. The view it
     * ends in is returned, or null when the move was refused (a boat is out, or the view switch is busy): nothing
     * has changed then.
     */
    async goTo(spec: CameraSpec, to: "street" | "map"): Promise<"street" | "map" | null> {
      if (modeId !== def.id) return null;
      if (view !== to) await setView(to);
      if (view !== to) return null;
      if (to === "map") {
        applyPose(camera, spec);
        (map as MapMode | null)?.sync();
      } else {
        // A walk toward a tapped spot must not carry on after the jump.
        mode.exit();
        mode.enter(spec);
        if (loaded.streamed) {
          // The far square's street has not loaded: the eye is seated on the coarse land now, and again on the street as it comes in.
          const stand = streamedStand(camera.position.x, -camera.position.z);
          seat = { x: camera.position.x, z: camera.position.z, stand, above: camera.position.y - stand };
          quietFrames = 0;
        }
      }
      shadowFollowDirty();
      invalidate();
      return view;
    },
    /** Outlines one thing by its id, or clears the outline with null; false for an id not drawn now. */
    highlight(id: string | null): boolean {
      clearOutline();
      const box = id === null ? null : reporter().boxOf(id);
      if (box) {
        outline = new THREE.Box3Helper(box.clone().expandByScalar(0.05), new THREE.Color("#ff2d95"));
        const m = outline.material as THREE.LineBasicMaterial;
        m.depthTest = false;
        m.toneMapped = false;
        outline.renderOrder = 999;
        // The map controls ray-cast the scene: an outline is not a surface.
        outline.raycast = () => {};
        scene.add(outline);
      }
      invalidate();
      return id === null || box !== null;
    },
    dispose() {
      disposed = true;
      timeLapse?.close();
      afterFrame?.();
      chunkWorker?.stop();
      stopTaps?.();
      clearOutline();
      renderer.setAnimationLoop(null);
      stopWatchingContext();
      stopStreaming?.();
      removeEventListener("pagehide", keepPlace);
      document.removeEventListener("visibilitychange", keepPlaceHidden);
      input.dispose();
      map?.dispose();
      for (const panel of panels) panel.exit();
      mode.exit();
      renderer.dispose();
    },
  };
}
