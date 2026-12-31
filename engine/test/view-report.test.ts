// The view report in the invented town: the camera comes back as it was put, a screen point names the
// one thing or bare ground under it, cover and the viewer's back are honoured, and nothing is built
// until it is asked for. Pure three.js, so no browser or database is needed.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CameraSpec,
  type ChunkFeature,
  projector,
  type ReleaseLayer,
  type ReleaseManifest,
  ViewPick,
  ViewReport,
} from "@opentown/contracts";
import * as THREE from "three";
import {
  applyPose,
  cameraSpecOf,
  createReporter,
  lazy,
  MAX_THINGS,
  packFingerprint,
  poseOf,
  projectBox,
  type ReportPickable,
  viewLink,
} from "../src/view-report";

const ORIGIN = { lon: 12.5, lat: 44.25, h_m: 100 };
const frame = projector(ORIGIN);
const W = 800;
const H = 600;

const layer = (key: string, kind: string, recipe: string): ReleaseLayer =>
  ({
    key,
    title: key,
    entity_kind: kind,
    geometry: "Polygon",
    render: { recipe },
    inspect: { title: "{label}", rows: ["height_m"] },
  }) as unknown as ReleaseLayer;

const feature = (id: string, kind: string, label: string): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [ORIGIN.lon, ORIGIN.lat] },
    properties: { _id: id, _kind: kind, _p: { height_m: ["measured", "ok", "survey"] }, label, height_m: 5 },
  }) as unknown as ChunkFeature;

const manifest = {
  town: { id: "xx-yy-testville", slug: "testville", name: "Testville" },
  release: { id: "abc1234", seq: 7, created_at: "2026-01-01T00:00:00Z" },
  frame: { origin: ORIGIN, working_srid: 4326, vertical_datum: "msl" },
  attributes: { height_m: { label: "Height", type: "number", unit: "m" } },
  attribution: [{ key: "survey", title: "Town survey" }],
  packs: [
    { name: "core", version: "1", precedence: 0 },
    { name: "extra", version: "2", precedence: 1 },
  ],
} as unknown as ReleaseManifest;

/** A house 6 m wide, 5 m tall, 10 m north of the origin; trees in a row; open lawn. */
function town(
  extraTrees: { id: string; e: number; n: number; w?: number }[] = [],
  /** Boxes standing on the lawn, each one thing of a recipe, by id: a pole, a fence. */
  boxes: { id: string; recipe: string; e: number; n: number; size: [number, number, number] }[] = [],
) {
  const scene = new THREE.Scene();
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(600, 600).rotateX(-Math.PI / 2), undefined);
  scene.add(ground);
  const house = new THREE.Mesh(new THREE.BoxGeometry(6, 5, 6));
  house.position.set(0, 2.5, -10);
  scene.add(house);
  // The box's faces in order: +x, -x, +y, -y, +z, -z, two triangles each. The +z face faces the viewer.
  const window_ = { id: "window-front", title: "Window, front", how: "Seen on site", estimated: false };
  const wall = { id: "wall", title: "Wall", how: "Estimated", estimated: true };
  const houseFeature = feature("house-1", "building", "Test House");
  const trees = [{ id: "tree-near", e: -6, n: 10 }, { id: "tree-back", e: 0, n: -10 }, ...extraTrees];
  const crowns = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 6, 1), undefined, trees.length);
  trees.forEach((t, i) => {
    const s = new THREE.Matrix4().makeScale(t.w ?? 1, 1, t.w ?? 1);
    crowns.setMatrixAt(i, new THREE.Matrix4().makeTranslation(t.e, 3, -t.n).multiply(s));
  });
  scene.add(crowns);
  const standing = boxes.map((b) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...b.size));
    mesh.position.set(b.e, b.size[1] / 2, -b.n);
    scene.add(mesh);
    return {
      mesh,
      owner: () => 0,
      layer: layer(`${b.recipe}s`, b.recipe, b.recipe),
      features: [feature(b.id, b.recipe, b.id)],
    } satisfies ReportPickable;
  });
  scene.updateMatrixWorld(true);
  const pickables: ReportPickable[] = [
    ...standing,
    {
      mesh: house,
      owner: () => 0,
      part: (f) => (f >= 8 && f < 10 ? window_ : wall),
      layer: layer("buildings", "building", "building"),
      features: [houseFeature],
    },
    {
      mesh: crowns,
      owner: (i) => i,
      layer: layer("trees", "tree", "tree"),
      features: trees.map((t) => feature(t.id, "tree", t.id)),
    },
  ];
  const camera = new THREE.PerspectiveCamera(60, W / H, 0.1, 2000);
  const reporter = createReporter({
    camera,
    size: () => ({ w: W, h: H }),
    pixelRatio: () => 2,
    frame,
    manifest,
    areaTitle: "Test Area",
    groundHeight: () => 0,
    groundMeshes: () => [ground],
    groundKind: () => "lawn",
    pickables,
    mode: () => "street",
    sun: () => ({ azimuth_deg: 200, elevation_deg: 35 }),
    lighting: "light",
    year: null,
    href: () => "http://localhost/testville/area?light=dark&render=1",
  });
  return { camera, reporter, scene, pickables };
}

const SPEC: CameraSpec = {
  position: { e: 0.4321, n: -0.1234, u: 1.6 },
  yaw_deg: 0,
  pitch_deg: 0,
  roll_deg: 0,
  vfov_deg: 60,
};

const screenOf = (camera: THREE.Camera, p: THREE.Vector3) => {
  const v = p.clone().project(camera);
  return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H };
};

test("the report gives the camera back within 1 cm and 0.1 degree, and the link opens the same view", () => {
  const { camera, reporter } = town();
  const put: CameraSpec = { ...SPEC, yaw_deg: 37.25, pitch_deg: -4.5, roll_deg: 2 };
  applyPose(camera, put);
  const r = reporter.report();
  expect(ViewReport.safeParse(r).success).toBe(true);
  expect(Math.abs(r.place.east_m - put.position.e)).toBeLessThan(0.01);
  expect(Math.abs(r.place.north_m - put.position.n)).toBeLessThan(0.01);
  expect(Math.abs(r.place.eye_above_ground_m - 1.6)).toBeLessThan(0.01);
  expect(Math.abs(r.place.eye_above_sea_m - 101.6)).toBeLessThan(0.01);
  expect(Math.abs(r.place.heading_deg - 37.25)).toBeLessThan(0.1);
  expect(Math.abs(r.place.pitch_deg + 4.5)).toBeLessThan(0.1);
  expect(Math.abs(r.place.roll_deg - 2)).toBeLessThan(0.1);
  // Latitude and longitude, at 7 decimals, are the same place to a centimetre.
  const [lon, lat] = frame.toLonLat(put.position.e, put.position.n, 0);
  expect(Math.abs(r.place.lat - lat)).toBeLessThan(1e-7);
  expect(Math.abs(r.place.lon - lon)).toBeLessThan(1e-7);
  expect(r.screen.orientation).toBe("landscape");
  expect(r.loaded.release_commit).toBe("abc1234");

  const url = new URL(r.link);
  expect(url.pathname).toBe("/testville/area");
  expect(url.searchParams.get("light")).toBe("dark");
  expect(url.searchParams.get("render")).toBeNull();
  const opened = CameraSpec.parse(JSON.parse(url.searchParams.get("camera")!));
  const other = town();
  applyPose(other.camera, opened);
  const again = other.reporter.report();
  expect(Math.abs(again.place.east_m - r.place.east_m)).toBeLessThan(0.01);
  expect(Math.abs(again.place.north_m - r.place.north_m)).toBeLessThan(0.01);
  expect(Math.abs(again.place.eye_above_ground_m - r.place.eye_above_ground_m)).toBeLessThan(0.01);
  expect(Math.abs(again.place.heading_deg - r.place.heading_deg)).toBeLessThan(0.1);
  expect(Math.abs(again.place.pitch_deg - r.place.pitch_deg)).toBeLessThan(0.1);
  expect(Math.abs(again.place.roll_deg - r.place.roll_deg)).toBeLessThan(0.1);
});

test("a map-mode link says so, and heading wraps into 0 to 360", () => {
  const { camera } = town();
  applyPose(camera, { ...SPEC, yaw_deg: -90 });
  expect(poseOf(camera).heading_deg).toBeCloseTo(270, 6);
  const link = viewLink("http://localhost/t/a", cameraSpecOf(camera), "map");
  expect(new URL(link).searchParams.get("view")).toBe("map");
  expect(new URL(link).searchParams.get("exact")).toBe("1");
});

test("a building added to the pick list after the reporter was first used is still identified", () => {
  const { camera, reporter, scene, pickables } = town();
  applyPose(camera, SPEC);
  // The reporter has been used: it has read the list once.
  reporter.pick(W / 2, H / 2);
  const later = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
  later.position.set(1.5, 1, -4);
  scene.add(later);
  scene.updateMatrixWorld(true);
  pickables.push({
    mesh: later,
    owner: () => 0,
    layer: layer("buildings", "building", "building"),
    features: [feature("built-later", "building", "Built later")],
  });
  const on = new THREE.Vector3(1.5, 1, -3);
  const p = reporter.pick(screenOf(camera, on).x, screenOf(camera, on).y);
  expect(p.thing?.id).toBe("built-later");
  expect(p.ground).toBeNull();
});

test("a pick names the one thing, its part and the exact point, or the bare ground", () => {
  const { camera, reporter } = town();
  applyPose(camera, SPEC);
  // A point on the house's front face, in the window part.
  const onWindow = new THREE.Vector3(1, 2, -7);
  const w = reporter.pick(screenOf(camera, onWindow).x, screenOf(camera, onWindow).y);
  expect(ViewPick.safeParse(w).success).toBe(true);
  expect(w.thing?.id).toBe("house-1");
  expect(w.part?.id).toBe("window-front");
  expect(Math.abs(w.hit!.east_m - 1)).toBeLessThan(0.1);
  expect(Math.abs(w.hit!.north_m - 7)).toBeLessThan(0.1);
  expect(Math.abs(w.hit!.height_m - 2)).toBeLessThan(0.1);
  expect(w.thing?.facts[0]).toMatchObject({
    key: "height_m",
    unit: "m",
    how: "measured",
    source: "Town survey",
  });

  const onTree = new THREE.Vector3(-6, 3, -9.5);
  const t = reporter.pick(screenOf(camera, onTree).x, screenOf(camera, onTree).y);
  expect(t.thing?.id).toBe("tree-near");
  expect(Math.abs(t.hit!.east_m + 6)).toBeLessThan(0.1);
  expect(Math.abs(t.hit!.north_m - 9.5)).toBeLessThan(0.1);

  // Bare lawn, five metres ahead of the feet.
  const lawn = new THREE.Vector3(2, 0, -5);
  const g = reporter.pick(screenOf(camera, lawn).x, screenOf(camera, lawn).y);
  expect(g.thing).toBeNull();
  expect(g.ground).toBe("lawn");
  expect(Math.abs(g.hit!.east_m - 2)).toBeLessThan(0.1);
  expect(Math.abs(g.hit!.north_m - 5)).toBeLessThan(0.1);
  expect(Math.abs(g.hit!.height_m)).toBeLessThan(0.1);

  // Sky answers with no point at all.
  applyPose(camera, { ...SPEC, pitch_deg: 60 });
  expect(reporter.pick(W / 2, 10).hit).toBeNull();
});

test("a pick of a pole and of a fence names the id the feature was published with, as a tree's does", () => {
  const { camera, reporter } = town(
    [],
    [
      { id: "pole-id", recipe: "pole", e: 3, n: 4, size: [0.3, 9, 0.3] },
      { id: "fence-id", recipe: "barrier", e: -3, n: 3, size: [2, 1.2, 0.1] },
    ],
  );
  applyPose(camera, SPEC);
  const at = (e: number, h: number, n: number) => {
    const s = screenOf(camera, new THREE.Vector3(e, h, -n));
    return reporter.pick(s.x, s.y).thing?.id;
  };
  expect(at(3, 4, 4)).toBe("pole-id");
  expect(at(-3, 0.6, 3)).toBe("fence-id");
  expect(at(-6, 3, 9.5)).toBe("tree-near");
});

test("a tree behind a house is left out, a half-covered one is marked, and one behind the viewer never appears", () => {
  const { camera, reporter } = town([
    { id: "tree-covered", e: 0, n: 20 },
    { id: "tree-half", e: 7.7, n: 20, w: 2 },
  ]);
  applyPose(camera, SPEC);
  const ids = reporter.report().things.map((x) => x.id);
  expect(ids).toContain("house-1");
  expect(ids).toContain("tree-near");
  expect(ids).not.toContain("tree-covered");
  expect(ids).not.toContain("tree-back");
  const half = reporter.report().things.find((x) => x.id === "tree-half");
  expect(half?.partly_hidden).toBe(true);
  expect(reporter.report().things.find((x) => x.id === "tree-near")?.partly_hidden).toBe(false);

  // Turn round: the tree that was behind is now ahead, and the house is behind.
  applyPose(camera, { ...SPEC, yaw_deg: 180 });
  const turned = reporter.report().things.map((x) => x.id);
  expect(turned).toContain("tree-back");
  expect(turned).not.toContain("house-1");
});

test("things come nearest first, at most 40, each with its box on the screen", () => {
  const trees = Array.from({ length: 60 }, (_, i) => ({ id: `row-${i}`, e: -20 + (i % 10) * 4, n: 30 + i }));
  const { camera, reporter } = town(trees);
  applyPose(camera, SPEC);
  const things = reporter.report().things;
  expect(things.length).toBeLessThanOrEqual(MAX_THINGS);
  expect(things[0]!.distance_m).toBeLessThan(things.at(-1)!.distance_m);
  for (const t of things) {
    expect(t.box.x).toBeGreaterThanOrEqual(0);
    expect(t.box.x + t.box.w).toBeLessThanOrEqual(W);
  }
});

test("a box the viewer stands beside still has an outline, and one wholly behind has none", () => {
  const camera = new THREE.PerspectiveCamera(60, W / H, 0.1, 2000);
  applyPose(camera, SPEC);
  const across = new THREE.Box3(new THREE.Vector3(-1, 0, -5), new THREE.Vector3(1, 3, 5));
  expect(projectBox(across, camera, W, H)).not.toBeNull();
  const behind = new THREE.Box3(new THREE.Vector3(-1, 0, 4), new THREE.Vector3(1, 3, 6));
  expect(projectBox(behind, camera, W, H)).toBeNull();
});

test("the pack fingerprint is stable and changes with the packs", () => {
  const a = packFingerprint(manifest.packs);
  expect(a).toMatch(/^[0-9a-f]{16}$/);
  expect(packFingerprint([...manifest.packs].reverse())).toBe(a);
  expect(packFingerprint([{ name: "core", version: "2", precedence: 0 }])).not.toBe(a);
});

test("nothing is built until the report is asked for, and the frame loop never mentions it", () => {
  let made = 0;
  const get = lazy(() => {
    made++;
    return {};
  });
  expect(made).toBe(0);
  get();
  get();
  expect(made).toBe(1);

  const src = readFileSync(join(import.meta.dir, "../src/viewer.ts"), "utf8");
  const body = (name: string) => {
    const at = src.search(new RegExp(`const ${name} = \\(.*\\) => \\{`));
    expect(at).toBeGreaterThan(0);
    return src.slice(at, src.indexOf("\n  };\n", at));
  };
  for (const fn of ["frameOnce", "drawFrame"])
    expect(body(fn)).not.toMatch(/reporter|report|snapshot|outline|tap/i);
});
