// The view report: where the viewer stands, which way it looks, and what each thing on screen is, as plain
// numbers and words. Everything here runs only when a caller asks; nothing is wired into the frame loop.
// Local frame: x east, y up, z minus north (see the feature context).
import {
  type CameraSpec,
  type ChunkFeature,
  type Projector,
  type ReleaseLayer,
  type ReleaseManifest,
  VIEW_REPORT_SCHEMA,
  type ViewFact,
  type ViewPart,
  type ViewPick,
  type ViewReport,
  type ViewThing,
} from "@opentown/contracts";
import * as THREE from "three";
import type { PickedPart } from "./feature";
import { fillTemplate } from "./inspect";
import { type Footprint, frontPitch, standingPlace } from "./road-point";

/** The most things a report lists. */
export const MAX_THINGS = 40;
/** How many nearest-and-most-central candidates are tested for cover before the list is cut. */
const CANDIDATES = 80;
/** The most facts one thing lists. */
const MAX_FACTS = 8;
const DEG = 180 / Math.PI;

const round = (v: number, digits: number) => {
  const k = 10 ** digits;
  return Math.round(v * k) / k || 0;
};
const norm360 = (d: number) => ((d % 360) + 360) % 360;

/** Where a camera looks: compass heading, pitch (up positive) and roll (clockwise positive), in degrees. */
export function poseOf(camera: THREE.Camera): { heading_deg: number; pitch_deg: number; roll_deg: number } {
  const e = new THREE.Euler().setFromQuaternion(camera.quaternion, "YXZ");
  return { heading_deg: norm360(-e.y * DEG), pitch_deg: e.x * DEG, roll_deg: -e.z * DEG || 0 };
}

/** Puts a camera exactly at a spec: the inverse of `poseOf` and of the place in a report. */
export function applyPose(camera: THREE.PerspectiveCamera, spec: CameraSpec): void {
  camera.rotation.order = "YXZ";
  camera.position.set(spec.position.e, spec.position.u, -spec.position.n);
  camera.rotation.set(
    (spec.pitch_deg * Math.PI) / 180,
    (-spec.yaw_deg * Math.PI) / 180,
    (-spec.roll_deg * Math.PI) / 180,
  );
  camera.fov = spec.vfov_deg;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

/** The camera's place as a share-link spec, to 0.1 mm and 0.0001 degree. */
export function cameraSpecOf(camera: THREE.PerspectiveCamera): CameraSpec {
  const p = poseOf(camera);
  return {
    position: {
      e: round(camera.position.x, 4),
      n: round(-camera.position.z, 4),
      u: round(camera.position.y, 4),
    },
    yaw_deg: norm360(round(p.heading_deg, 4)),
    pitch_deg: round(p.pitch_deg, 4),
    roll_deg: round(p.roll_deg, 4),
    vfov_deg: round(camera.fov, 4),
  };
}

/** The page's own address with this view in it: the camera, opened exactly, in street level or map mode. */
export function viewLink(href: string, spec: CameraSpec, mode: "street" | "map"): string {
  const u = new URL(href);
  u.searchParams.delete("render");
  u.searchParams.set("camera", JSON.stringify(spec));
  u.searchParams.set("exact", "1");
  if (mode === "map") u.searchParams.set("view", "map");
  else u.searchParams.delete("view");
  u.hash = "";
  return u.toString();
}

/** The screen's width over its height on an upright phone, when the page's own is not given. */
const UPRIGHT_ASPECT = 0.6;

/** What a walker's spot takes into account beyond the building itself. */
export interface SpotSurroundings {
  /** Every other building near it. */
  others?: THREE.Box3[];
  /** The nearest street point to a spot, so the walker can slide along the street. */
  snap?: (e: number, n: number) => { e: number; n: number } | null;
  /** The screen's width over its height; an upright phone when absent. */
  aspect?: number;
}

const footprintOf = (b: THREE.Box3): Footprint => ({
  minE: b.min.x,
  maxE: b.max.x,
  minN: -b.max.z,
  maxN: -b.min.z,
});

/**
 * Where a walker stands to see a box straight on: on the nearest street when one is near, else on the clearest side,
 * far enough that the whole front fits the screen above the card and outside every building by a metre; eye at
 * standing height, looking at the front so that it sits in the upper part of the screen. `road` is the nearest road
 * point to the box.
 */
export function spotBefore(
  box: THREE.Box3,
  road: { e: number; n: number } | null,
  groundAt: (e: number, n: number) => number,
  vfovDeg: number,
  around: SpotSurroundings = {},
): CameraSpec {
  const ce = (box.min.x + box.max.x) / 2;
  const cn = -(box.min.z + box.max.z) / 2;
  const at = standingPlace({
    target: footprintOf(box),
    heightM: box.max.y - box.min.y,
    others: (around.others ?? []).map(footprintOf),
    road,
    snap: around.snap,
    lens: { vfovDeg, aspect: around.aspect ?? UPRIGHT_ASPECT },
  });
  const u = groundAt(at.e, at.n) + 1.6;
  // Looking down a little puts the building in the upper part of the screen, clear of the card.
  const aim = frontPitch(footprintOf(box), box.max.y - u, box.min.y - u, at, vfovDeg);
  return {
    position: { e: round(at.e, 4), n: round(at.n, 4), u: round(u, 4) },
    yaw_deg: norm360(round((Math.atan2(ce - at.e, cn - at.n) * 180) / Math.PI, 4)),
    pitch_deg: round(Math.max(-30, Math.min(30, aim)), 4),
    roll_deg: 0,
    vfov_deg: vfovDeg,
  };
}

/** A short stable fingerprint of the packs a release was built from (name, version, precedence). */
export function packFingerprint(packs: ReleaseManifest["packs"]): string {
  const text = [...packs]
    .map((p) => `${p.name}@${p.version}:${p.precedence}`)
    .sort()
    .join("\n");
  let a = 2166136261;
  let b = 5381;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ text.charCodeAt(i);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

/**
 * A box's outline on the screen, in CSS pixels from the top left and clipped to the screen. Edges that
 * cross the camera's near plane are cut there first, so a box the viewer stands beside still has a shape.
 * Null when no part of the box is in front of the camera.
 */
export function projectBox(
  box: THREE.Box3,
  camera: THREE.PerspectiveCamera,
  width: number,
  height: number,
): { x: number; y: number; w: number; h: number } | null {
  const view = camera.matrixWorldInverse;
  const corners: THREE.Vector3[] = [];
  for (const x of [box.min.x, box.max.x])
    for (const y of [box.min.y, box.max.y])
      for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z).applyMatrix4(view));
  const near = -camera.near;
  const pts: THREE.Vector3[] = corners.filter((c) => c.z <= near);
  const EDGES = [
    [0, 1],
    [2, 3],
    [4, 5],
    [6, 7],
    [0, 2],
    [1, 3],
    [4, 6],
    [5, 7],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
  ] as const;
  for (const [i, j] of EDGES) {
    const a = corners[i]!;
    const b = corners[j]!;
    if (a.z <= near !== b.z <= near) pts.push(a.clone().lerp(b, (near - a.z) / (b.z - a.z)));
  }
  if (!pts.length) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    const s = p.applyMatrix4(camera.projectionMatrix);
    x0 = Math.min(x0, s.x);
    x1 = Math.max(x1, s.x);
    y0 = Math.min(y0, s.y);
    y1 = Math.max(y1, s.y);
  }
  const px = (nx: number) => Math.min(width, Math.max(0, ((nx + 1) / 2) * width));
  const py = (ny: number) => Math.min(height, Math.max(0, ((1 - ny) / 2) * height));
  const left = px(x0);
  const right = px(x1);
  const top = py(y1);
  const bottom = py(y0);
  if (right <= left || bottom <= top) return null;
  const x = round(left, 1);
  const y = round(top, 1);
  return { x, y, w: round(round(right, 1) - x, 1), h: round(round(bottom, 1) - y, 1) };
}

/** One drawn mesh and what it says about its triangles or instances. */
export interface ReportPickable {
  mesh: THREE.Mesh;
  owner(faceIndex: number): number;
  part?(faceIndex: number): PickedPart | null;
  surface?: string;
  layer: ReleaseLayer;
  features: ChunkFeature[];
}

export interface ReporterDeps {
  camera: THREE.PerspectiveCamera;
  /** The canvas's size in CSS pixels. */
  size(): { w: number; h: number };
  pixelRatio(): number;
  frame: Projector;
  manifest: ReleaseManifest;
  areaTitle: string;
  groundHeight(e: number, n: number): number;
  groundMeshes(): THREE.Mesh[];
  /** What bare ground a ground mesh is. */
  groundKind(mesh: THREE.Mesh): string;
  /** The things that can be picked: a list, or a function when they come and go (a streamed town's near squares). */
  pickables: ReportPickable[] | (() => ReportPickable[]);
  mode(): "street" | "map";
  /** The sun now lighting the scene. */
  sun(): { azimuth_deg: number; elevation_deg: number };
  lighting: "light" | "dark";
  year: number | null;
  href(): string;
}

interface Found {
  id: string;
  box: THREE.Box3;
  pk: ReportPickable;
  feature: ChunkFeature;
}

const toPart = (p: PickedPart | null | undefined): ViewPart | null =>
  p ? { id: p.id, title: p.title, how: p.how, estimated: p.estimated } : null;

export function createReporter(d: ReporterDeps) {
  const ray = new THREE.Raycaster();
  const picks = (): ReportPickable[] => (typeof d.pickables === "function" ? d.pickables() : d.pickables);
  // The list grows after the viewer opens (cells built later), so the lookup follows it.
  let byMesh = new Map<THREE.Mesh, ReportPickable>();
  const pickOf = (mesh: THREE.Mesh) => {
    // A streamed list changes as streets come and go, with no telling by length alone: look it up directly.
    if (typeof d.pickables === "function") return d.pickables().find((x) => x.mesh === mesh);
    const list = d.pickables;
    if (byMesh.size !== list.length) byMesh = new Map(list.map((p) => [p.mesh, p]));
    return byMesh.get(mesh);
  };
  const sources = new Map(d.manifest.attribution.map((a) => [a.key, a.title]));
  const originH = d.manifest.frame.origin.h_m;
  // Boxes of triangle meshes do not change; each is kept in the mesh's own space.
  const local = new WeakMap<THREE.Mesh, { key: string; boxes: Map<number, THREE.Box3> }>();

  const shown = (o: THREE.Object3D | null): boolean => {
    for (let n = o; n; n = n.parent) if (!n.visible) return false;
    return true;
  };

  const ll = (e: number, n: number) => {
    const [lon, lat] = d.frame.toLonLat(e, n, 0);
    return { lat: round(lat, 7), lon: round(lon, 7) };
  };

  /** Each thing now drawn, with its box in the world and the pickable that draws it. */
  const gather = (): Map<string, Found> => {
    const out = new Map<string, Found>();
    const add = (pk: ReportPickable, idx: number, box: THREE.Box3) => {
      const feature = pk.features[idx];
      if (!feature) return;
      const id = feature.properties._id;
      const had = out.get(id);
      if (had) had.box.union(box);
      else out.set(id, { id, box: box.clone(), pk, feature });
    };
    for (const pk of picks()) {
      const mesh = pk.mesh;
      if (!shown(mesh)) continue;
      mesh.updateWorldMatrix(true, false);
      const geo = mesh.geometry;
      if (mesh instanceof THREE.InstancedMesh) {
        if (!geo.boundingBox) geo.computeBoundingBox();
        const m = new THREE.Matrix4();
        for (let i = 0; i < mesh.count; i++) {
          const idx = pk.owner(i);
          if (idx < 0) continue;
          mesh.getMatrixAt(i, m);
          add(pk, idx, geo.boundingBox!.clone().applyMatrix4(m.premultiply(mesh.matrixWorld)));
        }
        continue;
      }
      const pos = geo.attributes.position;
      if (!pos) continue;
      const index = geo.index;
      const total = (index ? index.count : pos.count) / 3;
      const first = Math.min(total, Math.max(0, Math.floor(geo.drawRange.start / 3)));
      const last = Math.min(total, first + Math.floor(Math.max(0, geo.drawRange.count) / 3));
      const key = `${total}:${index?.version ?? 0}:${first}:${last}`;
      let cached = local.get(mesh);
      if (!cached || cached.key !== key) {
        const boxes = new Map<number, THREE.Box3>();
        const v = new THREE.Vector3();
        for (let f = first; f < last; f++) {
          const idx = pk.owner(f);
          if (idx < 0) continue;
          let b = boxes.get(idx);
          if (!b) boxes.set(idx, (b = new THREE.Box3()));
          for (let k = 0; k < 3; k++)
            b.expandByPoint(v.fromBufferAttribute(pos, index ? index.getX(f * 3 + k) : f * 3 + k));
        }
        cached = { key, boxes };
        local.set(mesh, cached);
      }
      for (const [idx, b] of cached.boxes) add(pk, idx, b.clone().applyMatrix4(mesh.matrixWorld));
    }
    return out;
  };

  const targets = () => [
    ...picks()
      .map((p) => p.mesh)
      .filter(shown),
    ...d.groundMeshes().filter(shown),
  ];
  const prepare = () => {
    d.camera.updateMatrixWorld(true);
    d.camera.updateProjectionMatrix();
  };
  const screenRay = (x: number, y: number) => {
    const { w, h } = d.size();
    ray.setFromCamera(new THREE.Vector2((x / w) * 2 - 1, -(y / h) * 2 + 1), d.camera);
  };
  const identify = (h: THREE.Intersection) => {
    const pk = pickOf(h.object as THREE.Mesh);
    if (!pk) return null;
    const at = h.instanceId ?? h.faceIndex;
    const idx = at != null ? pk.owner(at) : -1;
    const feature = idx >= 0 ? pk.features[idx] : undefined;
    return feature ? { pk, feature, part: at != null ? (pk.part?.(at) ?? null) : null } : null;
  };

  const groundAt = (x: number, y: number) => {
    screenRay(x, y);
    const h = ray.intersectObjects(d.groundMeshes(), false)[0];
    return h ? { ...ll(h.point.x, -h.point.z), distance_m: round(h.distance, 3) } : null;
  };

  /** How much of a thing the eye sees: samples inside its box, each either seen, blocked or unknown. */
  const cover = (f: Found): { seen: number; blocked: number } => {
    const eye = d.camera.position;
    const c = f.box.getCenter(new THREE.Vector3());
    const s = f.box.getSize(new THREE.Vector3());
    const samples = [
      c,
      c.clone().add(new THREE.Vector3(0, s.y * 0.35, 0)),
      c.clone().add(new THREE.Vector3(s.x * 0.35, 0, 0)),
      c.clone().add(new THREE.Vector3(-s.x * 0.35, 0, 0)),
      c.clone().add(new THREE.Vector3(0, 0, s.z * 0.35)),
      c.clone().add(new THREE.Vector3(0, 0, -s.z * 0.35)),
    ];
    const all = targets();
    let seen = 0;
    let blocked = 0;
    for (const p of samples) {
      const dir = p.clone().sub(eye);
      const dist = dir.length();
      if (dist < 1e-6) continue;
      ray.set(eye, dir.divideScalar(dist));
      ray.near = 0;
      ray.far = dist + 1;
      const hit = ray.intersectObjects(all, false)[0];
      ray.far = Infinity;
      if (!hit) continue;
      const who = identify(hit);
      if (who?.feature.properties._id === f.id) {
        seen++;
        continue;
      }
      // Something else first, and in front of the box: it covers the sample. Behind the box is no cover.
      const enter = ray.ray.intersectBox(f.box, new THREE.Vector3());
      const t = enter ? enter.distanceTo(eye) : 0;
      if (hit.distance < t - 0.05) blocked++;
    }
    return { seen, blocked };
  };

  const factsOf = (f: Found): ViewFact[] => {
    const p = f.feature.properties;
    const out: ViewFact[] = [];
    for (const key of f.pk.layer.inspect?.rows ?? []) {
      if (out.length >= MAX_FACTS) break;
      if (p[key] === undefined) continue;
      const prov = p._p[key];
      const def = d.manifest.attributes[key];
      out.push({
        key,
        label: def?.label ?? key,
        value: p[key],
        unit: def?.unit ?? null,
        how: prov?.[0] ?? "recorded",
        source: prov?.[2] ? (sources.get(prov[2]) ?? prov[2]) : null,
      });
    }
    return out;
  };

  const thing = (f: Found, partlyHidden: boolean): ViewThing | null => {
    const { w, h } = d.size();
    const box = projectBox(f.box, d.camera, w, h);
    if (!box) return null;
    const c = f.box.getCenter(new THREE.Vector3());
    const eye = d.camera.position;
    const e = c.x;
    const n = -c.z;
    // The part under the middle of the box, when the middle of the box is what the eye sees there.
    screenRay(box.x + box.w / 2, box.y + box.h / 2);
    const first = ray.intersectObjects(targets(), false)[0];
    const who = first ? identify(first) : null;
    const p = f.feature.properties;
    return {
      id: f.id,
      layer: f.pk.layer.key,
      kind: p._kind,
      title: fillTemplate(f.pk.layer.inspect?.title ?? f.pk.layer.title, p).trim() || f.pk.layer.title,
      ...ll(e, n),
      distance_m: round(c.distanceTo(eye), 3),
      bearing_deg: round(norm360(Math.atan2(e - eye.x, n - -eye.z) * DEG), 3),
      height_m: round(f.box.max.y - f.box.min.y, 3),
      box,
      centre_part: who?.feature.properties._id === f.id ? toPart(who.part) : null,
      partly_hidden: partlyHidden,
      facts: factsOf(f),
    };
  };

  /** Up to 40 things in view, nearest and most central first; a thing wholly behind another is left out. */
  const inView = (): ViewThing[] => {
    prepare();
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(d.camera.projectionMatrix, d.camera.matrixWorldInverse),
    );
    const eye = d.camera.position;
    const scored = [...gather().values()]
      .filter((f) => frustum.intersectsBox(f.box))
      .map((f) => {
        const c = f.box.getCenter(new THREE.Vector3());
        const ndc = c.clone().project(d.camera);
        const behind = c.clone().applyMatrix4(d.camera.matrixWorldInverse).z > 0;
        const off = behind ? 2 : Math.min(2, Math.hypot(ndc.x, ndc.y));
        return { f, score: c.distanceTo(eye) * (1 + off) };
      })
      .sort((a, b) => a.score - b.score || (a.f.id < b.f.id ? -1 : 1))
      .slice(0, CANDIDATES);
    const out: ViewThing[] = [];
    for (const { f } of scored) {
      if (out.length >= MAX_THINGS) break;
      const c = cover(f);
      if (c.seen === 0 && c.blocked > 0) continue;
      const t = thing(f, c.blocked > 0);
      if (t) out.push(t);
    }
    return out;
  };

  const pick = (x: number, y: number): ViewPick => {
    prepare();
    const screen = { x: round(x, 1), y: round(y, 1) };
    screenRay(x, y);
    const hit = ray.intersectObjects(targets(), false)[0];
    if (!hit) return { screen, hit: null, thing: null, part: null, ground: null };
    const p = hit.point;
    const e = p.x;
    const n = -p.z;
    const point = {
      ...ll(e, n),
      east_m: round(e, 4),
      north_m: round(n, 4),
      height_m: round(p.y - d.groundHeight(e, n), 4),
      elevation_m: round(originH + p.y, 4),
      distance_m: round(hit.distance, 4),
    };
    const who = identify(hit);
    if (!who) {
      const mesh = hit.object as THREE.Mesh;
      return { screen, hit: point, thing: null, part: null, ground: d.groundKind(mesh) };
    }
    const found = gather().get(who.feature.properties._id);
    const cov = found ? cover(found) : { seen: 1, blocked: 0 };
    return {
      screen,
      hit: point,
      thing: found ? thing(found, cov.blocked > 0) : null,
      part: toPart(who.part),
      ground: who.pk.surface ?? null,
    };
  };

  const report = (): ViewReport => {
    prepare();
    const cam = d.camera;
    const { w, h } = d.size();
    const e = cam.position.x;
    const n = -cam.position.z;
    const pose = poseOf(cam);
    const centre = groundAt(w / 2, h / 2);
    const spec = cameraSpecOf(cam);
    const mode = d.mode();
    return {
      schema: VIEW_REPORT_SCHEMA,
      place: {
        town: d.manifest.town.slug,
        area: d.areaTitle,
        ...ll(e, n),
        east_m: round(e, 4),
        north_m: round(n, 4),
        eye_above_ground_m: round(cam.position.y - d.groundHeight(e, n), 4),
        eye_above_sea_m: round(originH + cam.position.y, 4),
        heading_deg: norm360(round(pose.heading_deg, 4)),
        pitch_deg: round(pose.pitch_deg, 4),
        roll_deg: round(pose.roll_deg, 4),
      },
      lens: {
        fov_deg: round(cam.fov, 4),
        zoom: round(cam.zoom, 4),
        mode,
        centre,
      },
      screen: {
        width_px: w,
        height_px: h,
        pixel_ratio: d.pixelRatio(),
        orientation: w >= h ? "landscape" : "portrait",
        corners: {
          top_left: groundAt(0, 0),
          top_right: groundAt(w, 0),
          bottom_right: groundAt(w, h),
          bottom_left: groundAt(0, h),
        },
      },
      loaded: {
        release_commit: d.manifest.release.id,
        release_seq: d.manifest.release.seq,
        pack_fingerprint: packFingerprint(d.manifest.packs),
        sun: d.sun(),
        light: d.lighting,
        year: d.year,
      },
      things: inView(),
      link: viewLink(d.href(), spec, mode),
    };
  };

  return {
    report,
    pick,
    /** The box a thing occupies in the world, or null when it is not drawn now. */
    boxOf(id: string): THREE.Box3 | null {
      return gather().get(id)?.box ?? null;
    },
    /** The boxes of the buildings drawn now, except one: what a walker must not stand in or look through. */
    buildingBoxes(exceptId: string): THREE.Box3[] {
      return [...gather().values()]
        .filter((f) => f.id !== exceptId && f.pk.layer.render?.recipe === "building")
        .map((f) => f.box);
    },
  };
}

export type Reporter = ReturnType<typeof createReporter>;

/** Builds the reporter on first use, so a page that never asks does no work for it. */
export function lazy<T>(make: () => T): () => T {
  let value: T | undefined;
  return () => {
    value ??= make();
    return value;
  };
}
