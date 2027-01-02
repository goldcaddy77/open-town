// The tiles adapter, driven by the real 3d-tiles-renderer library over an invented town held in memory.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { CHUNK_M, LIVE_SEQ, packNodes, superchunkIdOfChunkId } from "@opentown/contracts";
import * as THREE from "three";
import {
  compilePyramid,
  numericIds,
  type PyramidBlob,
  type PyramidFeature,
} from "../../core/src/publish/lod";
import { buildPyramidManifest, planPyramid } from "../../core/src/publish/manifest";
import { STREET_OVERHANG_M } from "../../core/src/publish/tileset";
import { Ground } from "../src/ground";
import { loadPyramid, roadLinesOf } from "../src/loader";
import { areaIndexFile, EarlyFiles, openingStreetFiles, roughFiles } from "../src/streaming/early";
import { landIsWhole, TownLand } from "../src/streaming/land";
import { NearStreets } from "../src/streaming/near";
import {
  collisionFootprints,
  LOOK_AHEAD_S,
  lookAheadFor,
  type MapPoint,
  RoadGraph,
  RoadLookAhead,
  reachAhead,
  STOP_DWELL_S,
} from "../src/streaming/road-prefetch";
import { quickShell } from "../src/streaming/tile-triangles";
import {
  createStreamCache,
  createStreamQueues,
  createTownTiles,
  firstViewGate,
  followSeq,
  hasWebGL2,
  isSettled,
  pixelRatioFor,
  readResume,
  roughTownDrawn,
  STREAM_DEFAULTS,
  saveResume,
  startSeq,
  TileSession,
  type TownTiles,
  tileMeshOf,
  VersionTable,
  watchContext,
  withRetries,
} from "../src/streaming/tiles";

const BASE = "https://town.test/data/";

// Tiles are paced by the browser's frame callback; here a frame is a macrotask.
const saved = {
  requestAnimationFrame: (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame,
  cancelAnimationFrame: (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame,
};
beforeAll(() => {
  // The library resolves tile links against the page's address.
  (globalThis as { window?: unknown }).window = { location: { href: BASE } };
  (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = (cb: () => void) =>
    setTimeout(cb, 0) as unknown as number;
  (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = (h: number) =>
    clearTimeout(h as unknown as ReturnType<typeof setTimeout>);
});

afterAll(() => {
  delete (globalThis as { window?: unknown }).window;
  Object.assign(globalThis, saved);
  if (saved.requestAnimationFrame === undefined)
    delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  if (saved.cancelAnimationFrame === undefined)
    delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
});

const house = (id: string, e: number, n: number, floors = 2): PyramidFeature => ({
  id,
  cls: "building",
  p: JSON.stringify({ _geometry: ["invented survey"] }),
  facade: { floors },
  states: [
    {
      born_seq: 0,
      parts: [
        [
          [e, n],
          [e + 12, n],
          [e + 12, n + 10],
          [e, n + 10],
        ],
      ],
      z: 20,
      top: 20 + floors * 3,
    },
  ],
});

/** An invented town: a grid of houses 100 m apart over 1600 m by 1600 m, four superchunks, and one lost house. */
function inventedTown(): PyramidFeature[] {
  const out: PyramidFeature[] = [];
  for (let i = 0; i < 16; i++)
    for (let j = 0; j < 16; j++) out.push(house(`h-${i}-${j}`, i * 100 + 20, j * 100 + 20));
  return out;
}

interface Published {
  files: Map<string, Uint8Array | string>;
  manifestUrl: string;
  blobs: PyramidBlob[];
  pastUrls: string[];
  inspectUrls: string[];
  byUrl: Map<string, PyramidBlob>;
}

/** Compiles the town and lays out its files the way a release does, under BASE. */
function publish(release: string, features?: PyramidFeature[]): Published {
  // The plain invented town is compiled once per release and shared: tests only read it.
  if (!features) {
    const kept = plainTowns.get(release) ?? compileTown(release, inventedTown());
    plainTowns.set(release, kept);
    return kept;
  }
  return compileTown(release, features);
}
const plainTowns = new Map<string, Published>();

function compileTown(release: string, features: PyramidFeature[]): Published {
  const ids = numericIds([...features.map((f) => f.id), "gone"]);
  const blobs = compilePyramid({
    features,
    groundAt: () => 20,
    ids,
    epochStarts: [],
    past: [
      {
        id: "gone",
        superchunk_id: superchunkIdOfChunkId(0x7fff7fff),
        valid_from: [0, LIVE_SEQ],
        valid_to: [5, 5],
      },
    ],
    lineage: [],
  });
  const files = new Map<string, Uint8Array | string>();
  const refs = new Map(
    blobs.map((b, i) => {
      const sha = `${release}${String(i).padStart(8, "0")}`.padEnd(64, "0");
      return [b, { url: `blobs/${sha}.bin`, sha256: sha, bytes: b.bytes.length }] as const;
    }),
  );
  const pastUrls: string[] = [];
  const inspectUrls: string[] = [];
  const byUrl = new Map<string, PyramidBlob>();
  for (const [b, r] of refs) {
    byUrl.set(`${BASE}${r.url}`, b);
    files.set(`${BASE}${r.url}`, b.bytes);
    if (b.role === "past") pastUrls.push(`${BASE}${r.url}`);
    if (b.role === "inspect") inspectUrls.push(`${BASE}${r.url}`);
  }
  const plan = planPyramid(blobs, refs);
  const tilesetRef = { url: `blobs/${release}tileset.json`, sha256: `${release}t`.padEnd(64, "0"), bytes: 1 };
  files.set(`${BASE}${tilesetRef.url}`, JSON.stringify(plan.tileset));
  const pm = buildPyramidManifest({
    plan,
    tilesetRef,
    highWaterSeq: 1,
    originH: 0,
    worldEvents: [],
    startAt: [40, 40],
  });
  const pyramidRef = { url: `blobs/${release}pyramid.json`, sha256: `${release}p`.padEnd(64, "0"), bytes: 1 };
  files.set(`${BASE}${pyramidRef.url}`, JSON.stringify(pm));
  files.set(
    `${BASE}town/live.json`,
    JSON.stringify({
      town: "town",
      seq: 1,
      manifest: { url: `blobs/${release}release.json`, sha256: "0".repeat(64), bytes: 1 },
    }),
  );
  files.set(
    `${BASE}blobs/${release}release.json`,
    JSON.stringify({
      schema: 1,
      town: { id: "t", slug: "town", name: "T" },
      release: { id: release, seq: 1, created_at: "2026-01-01" },
      frame: { origin: { lon: 0, lat: 0, h_m: 0 }, working_srid: 3857, vertical_datum: "x" },
      chunk_size_m: 200,
      layers: [],
      attributes: {},
      areas: [],
      chunks: [],
      features: [],
      settings: {},
      attribution: [],
      packs: [],
      pyramid: pyramidRef,
    }),
  );
  return { files, manifestUrl: `${BASE}${pyramidRef.url}`, blobs, pastUrls, inspectUrls, byUrl };
}

/** A fetch over the in-memory files that remembers what was asked for, in order. */
function memoryFetch(...pubs: Published[]) {
  const asked: string[] = [];
  const all = new Map(pubs.flatMap((p) => [...p.files]));
  const fetcher = async (url: string | URL | Request) => {
    const u = String(url);
    asked.push(u);
    const body = all.get(u);
    if (body === undefined) return new Response("missing", { status: 404 });
    return new Response(body as BodyInit, {
      status: 200,
      headers: { "content-length": String(typeof body === "string" ? body.length : body.length) },
    });
  };
  return { fetcher: fetcher as typeof fetch, asked };
}

const settle = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** The one camera: the library counts every camera it is given, so a pose moves this one and never makes another. */
const cam = new THREE.PerspectiveCamera(60, 16 / 9, 1, 200000);
function camera(at: [number, number, number], look: [number, number, number]) {
  cam.position.set(...at);
  cam.lookAt(...look);
  cam.updateMatrixWorld(true);
  return cam;
}

const material = () => new THREE.MeshBasicMaterial();

async function open(
  pub: Published,
  release: string,
  extra: Partial<Parameters<typeof createTownTiles>[0]> = {},
) {
  const mem = memoryFetch(pub);
  const pyramid = await loadPyramid(BASE, "town", mem.fetcher);
  if (!pyramid) throw new Error("the invented town has no pyramid");
  const tiles = createTownTiles({
    tilesetUrl: pyramid.tilesetUrl,
    links: pyramid.links,
    release,
    fetcher: mem.fetcher as never,
    material,
    ...extra,
  });
  return { tiles, pyramid, mem };
}

/** The tile meshes now drawn, as the library shows them. */
const drawn = (t: TownTiles) =>
  [
    ...(t.renderer as unknown as { visibleTiles: Set<{ engineData: { scene?: THREE.Object3D } }> })
      .visibleTiles,
  ]
    .map((tile) => tile.engineData.scene?.children[0] ?? tile.engineData.scene)
    .filter((o): o is THREE.Mesh => !!o && (o as THREE.Mesh).isMesh);

/**
 * Runs up to `n` frames. With `quiet`, it stops early once the town has been settled (nothing queued, loading or
 * parsing, and something shown) for that many frames in a row.
 */
async function frames(
  t: TownTiles,
  cam: THREE.PerspectiveCamera,
  n: number,
  each?: () => void,
  quiet?: number,
) {
  t.renderer.setCamera(cam);
  t.renderer.setResolution(cam, 1280, 720);
  let still = 0;
  for (let i = 0; i < n; i++) {
    cam.updateMatrixWorld(true);
    t.renderer.update();
    each?.();
    if (quiet !== undefined) {
      still = isSettled(t) ? still + 1 : 0;
      if (still >= quiet) return;
    }
    await settle();
  }
}

describe("the adapter turns a tile into a mesh", () => {
  test("it has the right position, version index and part ids, and frees its geometry when the library drops the tile", async () => {
    const pub = publish("a");
    const street = pub.blobs.find((b) => b.role === "lod0" && b.entities.includes("h-0-0"))!;
    const versions = new VersionTable();
    const mesh = tileMeshOf(street.bytes, { material, versions, release: "a" });
    // Each tile owns its material, so the library freeing one never frees another tile's.
    expect(tileMeshOf(street.bytes, { material, versions }).material).not.toBe(mesh.material);
    const data = mesh.userData.town;
    // The mesh sits at the tile's origin, east-north-up, and its vertices stay near zero.
    expect(mesh.position.x).toBeCloseTo(data.origin[0]);
    expect(Math.abs(mesh.position.x - 100)).toBeLessThan(100.01);
    const pos = mesh.geometry.getAttribute("position");
    let far = 0;
    for (let i = 0; i < pos.count; i++) far = Math.max(far, Math.abs(pos.getX(i)), Math.abs(pos.getY(i)));
    expect(far).toBeLessThan(110);
    // Every triangle names a row of the shared version table; the table holds what the tile's feature was born with.
    const idx = mesh.geometry.getAttribute("aVersionIdx");
    for (let i = 0; i < idx.count; i++) expect(idx.getX(i)).toBeLessThan(versions.rows.length);
    expect(versions.rows[idx.getX(0)]).toMatchObject({ born: 0, died: LIVE_SEQ });
    // Part ids: each feature's entity and part, and the triangles that are its own, together covering the mesh.
    const parts = data.parts as { entity_id: number; part_idx: number; first: number; count: number }[];
    expect(parts.length).toBeGreaterThanOrEqual(1);
    expect(parts.every((p) => Number.isInteger(p.entity_id) && p.part_idx === 0)).toBe(true);
    expect(parts.reduce((n, p) => n + p.count, 0) * 3).toBe(pos.count);

    // The library drops the tile: the plugin frees the geometry and the mesh leaves the scene.
    const cache = createStreamCache();
    const { tiles } = await open(pub, "a", { cache });
    await frames(tiles, camera([800, 2400, -800], [800, 0, -800]), 60);
    expect(tiles.plugin.made).toBeGreaterThan(0);
    const held = drawn(tiles);
    expect(held.length).toBeGreaterThan(0);
    let freed = 0;
    for (const m of held) m.geometry.addEventListener("dispose", () => freed++);
    // Squeeze the cap to nothing and look away from the town: nothing is in use, so everything is dropped.
    cache.maxBytesSize = 1;
    cache.minBytesSize = 0;
    await frames(tiles, camera([90000, 10, 90000], [120000, 10, 90000]), 120);
    expect(tiles.plugin.dropped).toBeGreaterThanOrEqual(held.length);
    expect(freed).toBe(held.length);
    expect(held.every((m) => m.parent === null)).toBe(true);
    tiles.renderer.dispose();
  });
});

/** The most geometry bytes any one tile of the published town holds. */
function biggestTile(pub: Published): number {
  const versions = new VersionTable();
  return Math.max(
    ...pub.blobs
      .filter((b) => b.role === "lod0" || b.role === "lod1" || b.role === "lod2")
      .map((b) => {
        const g = tileMeshOf(b.bytes, { material, versions }).geometry;
        return Object.values(g.attributes).reduce((n, a) => n + a.array.byteLength, 0);
      }),
  );
}

describe("a town above sea level", () => {
  test("tiles hold heights above sea level and sit on the scene's ground, which starts at the town's datum", async () => {
    const pub = publish("a");
    const { tiles } = await open(pub, "a", { originH: 30 });
    expect(tiles.renderer.group.position.y).toBe(-30);
    // A building base at 35 m above sea level stands 5 m above the scene's ground.
    const street = pub.blobs.find((b) => b.role === "lod0" && b.entities.includes("h-0-0"))!;
    const mesh = tileMeshOf(street.bytes, { material, versions: new VersionTable() });
    tiles.renderer.group.add(mesh);
    mesh.position.set(0, 0, 35);
    mesh.updateMatrix();
    tiles.renderer.group.updateMatrixWorld(true);
    expect(
      new THREE.Vector3().setFromMatrixPosition(mesh.matrix).applyMatrix4(tiles.renderer.group.matrixWorld).y,
    ).toBeCloseTo(5);
    tiles.renderer.dispose();
  });

  test("a session starts at the release's latest moment, so buildings born at it are drawn, and keeps a kept one", () => {
    const kept = { camera: {} as never, seq: 4 };
    expect(startSeq(null, 10)).toBe(10);
    expect(startSeq(kept, 10)).toBe(4);
    // A kept moment of 0 is one nothing is born by, so the release's latest stands.
    expect(startSeq({ ...kept, seq: 0 }, 10)).toBe(10);
    expect(startSeq({ ...kept, seq: -1 }, 10)).toBe(10);
    // The exact threshold: a kept moment of 1 is real and is kept.
    expect(startSeq({ ...kept, seq: 1 }, 10)).toBe(1);
    // A newer release moves a walker at the latest moment, and leaves one who stepped back.
    expect(followSeq(10, 10, 12)).toBe(12);
    expect(followSeq(4, 10, 12)).toBe(4);
  });
});

describe("the byte cap", () => {
  test("is set from our config, and a walk and a zoom sweep stay under it", async () => {
    const pub = publish("a");
    const small = { maxBytes: 200_000, minBytes: 120_000 };
    const cache = createStreamCache({ ...STREAM_DEFAULTS, ...small });
    expect(cache.maxBytesSize).toBe(200_000);
    expect(createStreamCache().maxBytesSize).toBe(300 * 2 ** 20);
    const { tiles } = await open(pub, "a", { config: small, cache });
    expect(tiles.renderer.lruCache).toBe(cache);
    expect(tiles.renderer.errorTarget).toBe(STREAM_DEFAULTS.errorTargetPx);
    let peak = 0;
    const track = () => {
      peak = Math.max(peak, cache.cachedBytes);
    };
    // A walk across the town at eye height, then a dive from high above to the street and back up.
    for (let e = 50; e <= 1550; e += 100)
      await frames(tiles, camera([e, 2, -(e % 800) - 30], [e + 80, 2, -(e % 800) - 30]), 3, track);
    for (const h of [3000, 1200, 400, 120, 30, 120, 600, 3000])
      await frames(tiles, camera([700, h, -700], [700, 0, -690]), 4, track);
    expect(peak).toBeGreaterThan(0);
    // The library's own check is "used tiles may pass it"; settled, it holds at or under the cap plus what is in use.
    await frames(tiles, camera([700, 3000, -700], [700, 0, -690]), 20, track);
    // The cap holds but for the one tile that was being parsed when the library last checked.
    expect(peak).toBeLessThanOrEqual(small.maxBytes + biggestTile(pub));
    expect(tiles.plugin.dropped).toBeGreaterThan(0);
    tiles.renderer.dispose();
  });

  test("a screen's pixel ratio is its own, never above the cap", () => {
    expect(pixelRatioFor(3)).toBe(2);
    expect(pixelRatioFor(1.5)).toBe(1.5);
    expect(pixelRatioFor(0)).toBe(1);
  });
});

/** One frame's account of what is drawn: how many tiles at each level, and whether every house in view has a tile under it. */
function accountFor(t: TownTiles, houses: [number, number][], view: THREE.Camera) {
  const visible = [
    ...(
      t.renderer as unknown as {
        visibleTiles: Set<{
          engineData: { scene?: unknown };
          boundingVolume: { box: number[] };
          extras: { lod: number };
        }>;
      }
    ).visibleTiles,
  ].filter((tile) => tile.engineData.scene);
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse),
  );
  const holes = houses.filter(([e, n]) => {
    if (!frustum.containsPoint(new THREE.Vector3(e, 20, -n))) return false;
    return !visible.some(
      ({ boundingVolume: { box: b } }) => Math.abs(e - b[0]!) <= b[3]! && Math.abs(n - b[1]!) <= b[7]!,
    );
  });
  const levels = [0, 1, 2].map((l) => visible.filter((v) => v.extras.lod === l).length);
  return { levels, holes: holes.length, any: visible.length > 0 };
}

const houseSpots = (): [number, number][] =>
  inventedTown().map((f) => {
    const ring = f.states[0]!.parts[0]!;
    return [ring[0]![0] + 6, ring[0]![1] + 5];
  });

describe("the order tiles load and show in", () => {
  test("the rough town, then what is in view, then the nearest squares first, and never a hole", async () => {
    const pub = publish("a");
    // One fetch at a time makes the order the library chose plain to read.
    const queues = createStreamQueues(1);
    const { tiles, mem } = await open(pub, "a", { queues });
    const here: [number, number, number] = [350, 30, -350];
    const view = camera(here, [450, 5, -450]);
    const spots = houseSpots();
    const firstShown: number[] = [-1, -1, -1];
    let holes = 0;
    let started = false;
    await frames(
      tiles,
      view,
      400,
      () => {
        const f = accountFor(tiles, spots, view);
        if (f.any) started = true;
        // Once anything shows, every house in view always has a tile drawn under it.
        if (started) holes += f.holes;
        f.levels.forEach((n, l) => {
          if (n > 0 && firstShown[l] === -1)
            firstShown[l] = (tiles.renderer as unknown as { frameCount: number }).frameCount;
        });
      },
      10,
    );
    expect(started).toBe(true);
    expect(holes).toBe(0);
    // Rough first, in view second, nearest last.
    expect(firstShown.every((f) => f > 0)).toBe(true);
    expect(firstShown[2]!).toBeLessThan(firstShown[1]!);
    expect(firstShown[1]!).toBeLessThan(firstShown[0]!);
    // The files came in that order: every overview before every neighbourhood file before every street file.
    const levelOf = (u: string) =>
      pub.byUrl.get(u)?.role === "lod2"
        ? 2
        : pub.byUrl.get(u)?.role === "lod1"
          ? 1
          : pub.byUrl.get(u)?.role === "lod0"
            ? 0
            : -1;
    const tileAsked = mem.asked.filter((u) => levelOf(u) >= 0).map(levelOf);
    expect(tileAsked).toEqual([...tileAsked].sort((a, b) => b - a));
    // Among street files the nearest to the camera came first.
    const street = mem.asked
      .filter((u) => levelOf(u) === 0)
      .map((u) => {
        // The tile's box is the whole square and the street's overhang, not the houses in it.
        const [w, s, e, n] = pub.byUrl.get(u)!.bounds;
        const west = Math.floor((w + e) / 2 / CHUNK_M) * CHUNK_M - STREET_OVERHANG_M;
        const south = Math.floor((s + n) / 2 / CHUNK_M) * CHUNK_M - STREET_OVERHANG_M;
        const reach = CHUNK_M + 2 * STREET_OVERHANG_M;
        return Math.hypot(
          Math.max(west - here[0], 0, here[0] - (west + reach)),
          Math.max(south + here[2], 0, -here[2] - (south + reach)),
        );
      });
    expect(street.length).toBeGreaterThan(1);
    // Nearest first, to the metre the library measures to a box rather than a centre.
    for (let i = 0; i < street.length; i++)
      for (let j = i + 1; j < street.length; j++) expect(street[i]!).toBeLessThanOrEqual(street[j]! + 10);
    tiles.renderer.dispose();
  });

  test("the first view holds houses and streets, not only land: the rough town is drawn before the squares sharpen, and stays drawn", async () => {
    // The invented town with a street through the houses the view looks at.
    const street: PyramidFeature = {
      id: "street-1",
      cls: "road",
      facade: { uv_cm: 700 },
      states: [
        {
          born_seq: 0,
          parts: [
            [
              [300, 385],
              [600, 385],
            ],
          ],
          z: 20,
        },
      ],
    };
    const town = [...inventedTown(), street];
    const pub = publish("a", town);
    const streetId = numericIds([...town.map((f) => f.id), "gone"]).get("street-1")!;
    const { tiles } = await open(pub, "a");
    const view = camera([350, 30, -350], [450, 5, -450]);
    expect(roughTownDrawn(tiles)).toBe(false);
    let first: { meshes: THREE.Mesh[]; settled: boolean; frame: number } | null = null;
    let droppedAfter = 0;
    await frames(
      tiles,
      view,
      400,
      () => {
        const now = roughTownDrawn(tiles);
        if (now && !first)
          first = {
            meshes: drawn(tiles),
            settled: isSettled(tiles),
            frame: (tiles.renderer as unknown as { frameCount: number }).frameCount,
          };
        if (first && !now) droppedAfter++;
      },
      10,
    );
    expect(first).not.toBeNull();
    const seen = first!;
    // Houses are in the first frame: each drawn tile carries triangles and the parts (house ids) that own them.
    expect(seen.meshes.length).toBeGreaterThan(0);
    for (const m of seen.meshes) {
      const data = m.userData.town as { parts: { count: number }[]; lod: number };
      expect(data.parts.length).toBeGreaterThan(0);
      expect(m.geometry.getAttribute("position").count).toBeGreaterThan(0);
    }
    // It is the rough town: the finest squares are not yet in, and the view was not yet at rest.
    expect(seen.meshes.every((m) => (m.userData.town as { lod: number }).lod > 0)).toBe(true);
    // And a street is drawn with them, in that first frame: not houses only.
    const parts = seen.meshes.flatMap(
      (m) => (m.userData.town as { parts: { entity_id: number; count: number }[] }).parts,
    );
    expect(parts.some((p) => p.entity_id === streetId && p.count > 0)).toBe(true);
    expect(parts.some((p) => p.entity_id !== streetId && p.count > 0)).toBe(true);
    expect(seen.settled).toBe(false);
    expect(droppedAfter).toBe(0);
    tiles.renderer.dispose();
  });

  test("the page keeps its loading picture until the land is in and the rough town is drawn, however long it takes, and only a failure ends the wait", async () => {
    // Each way the gate ends, on a clock of its own: nothing waits in real time.
    const clock = () => {
      let fire: (() => void) | null = null;
      let cleared = 0;
      return {
        timers: {
          set: (fn: () => void) => {
            fire = fn;
            return 1;
          },
          clear: () => {
            cleared++;
          },
        },
        slow: () => fire?.(),
        cleared: () => cleared,
      };
    };
    const outcome = (g: { opened: Promise<void> }) => {
      let result = "waiting";
      g.opened.then(
        () => (result = "open"),
        (e: Error) => (result = e.name),
      );
      return async () => {
        await Promise.resolve();
        await Promise.resolve();
        return result;
      };
    };
    // The town drawn before the land is in: still waiting. The land in before the town is drawn: still waiting.
    const a = clock();
    const gateA = firstViewGate(1000, () => {}, a.timers);
    const stateA = outcome(gateA);
    gateA.offer(true);
    expect(await stateA()).toBe("waiting");
    gateA.landIn();
    gateA.offer(false);
    expect(await stateA()).toBe("waiting");
    gateA.offer(true);
    expect(await stateA()).toBe("open");
    expect(a.cleared()).toBe(1);
    // Neither arrives: the slow line is said once, and the gate keeps waiting. It never opens on bare grass.
    const b = clock();
    let said = 0;
    const gateB = firstViewGate(1000, () => said++, b.timers);
    const stateB = outcome(gateB);
    b.slow();
    expect(said).toBe(1);
    expect(await stateB()).toBe("waiting");
    // Files that cannot be read end the wait with a failure, once; a later open or failure changes nothing.
    gateB.fail("no");
    gateB.open();
    expect(await stateB()).toBe("FirstViewFailed");
    expect(b.cleared()).toBe(1);
    // Once the gate is open a failure changes nothing, and the slow line is never said.
    const d = clock();
    let saidD = 0;
    const gateD = firstViewGate(1000, () => saidD++, d.timers);
    const stateD = outcome(gateD);
    gateD.open();
    gateD.fail("late");
    d.slow();
    expect(await stateD()).toBe("open");
    expect(saidD).toBe(0);
    // A town with no tile in view once everything is in is opened by hand, and only once.
    const c = clock();
    const gateC = firstViewGate(1000, () => {}, c.timers);
    const stateC = outcome(gateC);
    gateC.open();
    gateC.open();
    expect(await stateC()).toBe("open");
    expect(c.cleared()).toBe(1);
  });

  test("a tile file is tried again after each wait, and given up on only when the tries are spent", async () => {
    const slept: number[] = [];
    const sleep = async (ms: number) => void slept.push(ms);
    const answer = (ok: boolean) => ({ ok, status: ok ? 200 : 503 }) as Response;
    // A file that comes on the third try is had, and nothing is given up on.
    let calls = 0;
    const gaveUp: string[] = [];
    const flaky = withRetries(
      async () => answer(++calls >= 3),
      [10, 20, 40],
      (u) => gaveUp.push(u),
      sleep,
    );
    expect((await flaky("u")).ok).toBe(true);
    expect([calls, slept, gaveUp]).toEqual([3, [10, 20], []]);
    // A file refused every time: tried once and once after each wait, then given up on once, with the last answer.
    slept.length = 0;
    calls = 0;
    const refused = withRetries(
      async () => {
        calls++;
        return answer(false);
      },
      [10, 20, 40],
      (u) => gaveUp.push(u),
      sleep,
    );
    expect((await refused("v")).status).toBe(503);
    expect([calls, slept, gaveUp]).toEqual([4, [10, 20, 40], ["v"]]);
    // A network error is tried again the same way, then thrown.
    calls = 0;
    const down = withRetries(
      async () => {
        calls++;
        throw new Error("offline");
      },
      [10],
      (u) => gaveUp.push(u),
      sleep,
    );
    await expect(down("w")).rejects.toThrow("offline");
    expect([calls, gaveUp]).toEqual([2, ["v", "w"]]);
    // A cancelled fetch is never tried again and never counts as a failure.
    const stop = new AbortController();
    stop.abort();
    calls = 0;
    const cancelled = withRetries(
      async () => {
        calls++;
        throw new Error("aborted");
      },
      [10],
      (u) => gaveUp.push(u),
      sleep,
    );
    await expect(cancelled("x", { signal: stop.signal })).rejects.toThrow("aborted");
    expect([calls, gaveUp]).toEqual([1, ["v", "w"]]);
    // No waits: asked once.
    calls = 0;
    await withRetries(
      async () => {
        calls++;
        return answer(false);
      },
      [],
      () => {},
      sleep,
    )("y");
    expect(calls).toBe(1);
  });

  test("a dive from above sharpens in steps without a hole, down to the street", async () => {
    const pub = publish("a");
    const { tiles } = await open(pub, "a");
    const spots = houseSpots();
    let holes = 0;
    let started = false;
    let finest = 0;
    for (const h of [4000, 1500, 600, 200, 60]) {
      const view = camera([700, h, -700 + h / 10], [700, 0, -700]);
      await frames(tiles, view, 40, () => {
        const f = accountFor(tiles, spots, view);
        started ||= f.any;
        if (started) holes += f.holes;
        finest = Math.max(finest, f.levels[0]!);
      });
    }
    expect(holes).toBe(0);
    expect(finest).toBeGreaterThan(0);
    tiles.renderer.dispose();
  });
});

describe("reading the town's pyramid", () => {
  const waits = [1, 1];
  const nap = async () => {};
  /** The invented town's files, with the first `refused` asks for its pyramid manifest answered 503. */
  const flaky = (refused: number) => {
    const mem = memoryFetch(publish("a"));
    let pyramidAsks = 0;
    const fetcher = (async (url: string | URL | Request) => {
      if (String(url).includes("pyramid") && pyramidAsks++ < refused)
        return new Response("", { status: 503 });
      return mem.fetcher(url);
    }) as typeof fetch;
    return { fetcher, asks: () => pyramidAsks };
  };

  test("a pyramid manifest refused once is asked for again and the town opens", async () => {
    const t = flaky(1);
    expect(await loadPyramid(BASE, "town", t.fetcher, waits, nap)).not.toBeNull();
    expect(t.asks()).toBe(2);
  });

  test("a pyramid manifest refused on every try fails after the last wait, and with no waits fails at once", async () => {
    const t = flaky(99);
    await expect(loadPyramid(BASE, "town", t.fetcher, waits, nap)).rejects.toThrow("503");
    expect(t.asks()).toBe(3);
    const once = flaky(99);
    await expect(loadPyramid(BASE, "town", once.fetcher)).rejects.toThrow("503");
    expect(once.asks()).toBe(1);
  });
});

describe("one release for a session", () => {
  test("a newer release waits for a safe point and two releases never draw together", async () => {
    const a = publish("a");
    const b = publish("b", [...inventedTown(), house("h-new", 640, 640)]);
    // Each release is read through its own live pointer; the tile files of both are served.
    const mem = memoryFetch(a, b);
    const pa = (await loadPyramid(BASE, "town", memoryFetch(a).fetcher))!;
    const pb = (await loadPyramid(BASE, "town", memoryFetch(b).fetcher))!;
    expect(pa.release).not.toBe(pb.release);
    const mount = new Set<TownTiles>();
    const queues = createStreamQueues();
    const cache = createStreamCache();
    const make = (p: typeof pa, release: string) => () =>
      createTownTiles({
        tilesetUrl: p.tilesetUrl,
        links: p.links,
        release,
        fetcher: mem.fetcher as never,
        material,
        cache,
        queues,
      });
    const first = make(pa, "a")();
    const session = new TileSession(
      first,
      (t) => mount.add(t),
      (t) => {
        mount.delete(t);
        t.renderer.dispose();
      },
    );
    const view = camera([700, 900, -700], [700, 0, -690]);
    const spots = houseSpots();
    let draw = 0;
    let holes = 0;
    const releasesDrawn = new Set<string>();
    const tick = async (n: number) => {
      for (let i = 0; i < n; i++) {
        view.updateMatrixWorld(true);
        for (const t of [session.current, session.next]) {
          if (!t) continue;
          t.renderer.setCamera(view);
          t.renderer.setResolution(view, 1280, 720);
          t.renderer.update();
        }
        session.step();
        // What the page draws now: only the mounted releases' tiles.
        const releases = new Set(
          [...mount].flatMap((t) => drawn(t).map((m) => m.userData.town.release as string)),
        );
        for (const r of releases) releasesDrawn.add(r);
        expect(releases.size).toBeLessThanOrEqual(1);
        const f = accountFor(session.current, spots, view);
        if (f.any) draw++;
        if (draw > 0) holes += f.holes;
        await settle();
      }
    };
    await tick(60);
    expect(session.shown).toEqual(["a"]);
    // The newer release is out mid-walk: nothing changes until the shown one is at rest.
    session.offer(make(pb, "b"));
    expect(session.current.release).toBe("a");
    expect(mem.asked.some((u) => b.byUrl.has(u))).toBe(false);
    await tick(120);
    // It took over once, whole, and every frame drew one release and had no hole.
    expect(session.shown).toEqual(["a", "b"]);
    expect([...releasesDrawn].sort()).toEqual(["a", "b"]);
    expect(holes).toBe(0);
    expect(mem.asked.some((u) => b.byUrl.has(u))).toBe(true);
    // A release refuses every file but its own index lists.
    const stranger = [...b.byUrl.keys()].find((u) => b.byUrl.get(u)!.role === "lod2")!;
    await expect(first.fetcher.fetch(stranger)).rejects.toThrow("is not a tile of release a");
    session.current.renderer.dispose();
  });
});

describe("a walk fetches no history and no provenance", () => {
  test("past and provenance files are never asked for, and provenance comes only when something is tapped", async () => {
    const pub = publish("a");
    expect(pub.pastUrls.length).toBeGreaterThan(0);
    expect(pub.inspectUrls.length).toBeGreaterThan(0);
    const { tiles, pyramid, mem } = await open(pub, "a");
    for (const u of [...pub.pastUrls, ...pub.inspectUrls]) expect(pyramid.links).not.toContain(u);
    for (let e = 50; e <= 1550; e += 150) await frames(tiles, camera([e, 3, -300], [e + 80, 3, -300]), 6);
    for (const h of [3000, 300, 40]) await frames(tiles, camera([700, h, -700], [700, 0, -690]), 8);
    expect(mem.asked.some((u) => pub.byUrl.get(u)?.role === "lod0")).toBe(true);
    expect(mem.asked.filter((u) => pub.pastUrls.includes(u) || pub.inspectUrls.includes(u))).toEqual([]);
    await expect(tiles.fetcher.fetch(pub.pastUrls[0]!)).rejects.toThrow("is not a tile");
    // A tap reads one superchunk's provenance, once.
    const sc = pyramid.manifest.superchunks.find((s) => s.inspect)!;
    const first = await pyramid.inspect(sc.id);
    await pyramid.inspect(sc.id);
    expect(first?.schema).toBe("inspect.v1");
    expect(mem.asked.filter((u) => pub.inspectUrls.includes(u))).toHaveLength(1);
    expect(await pyramid.inspect(123456789)).toBeNull();
    tiles.renderer.dispose();
  });

  test("a past sidecar is read only when asked for, once per call, and decodes its rows", async () => {
    const pub = publish("a");
    const { tiles, pyramid, mem } = await open(pub, "a");
    expect(pyramid.pastSuperchunks.length).toBeGreaterThan(0);
    expect(mem.asked.filter((u) => pub.pastUrls.includes(u))).toEqual([]);
    const blob = await pyramid.past(pyramid.pastSuperchunks[0]!);
    expect(blob?.past).toHaveLength(1);
    expect(blob?.past[0]).toMatchObject({ valid_to_min: 5, valid_to_max: 5 });
    expect(mem.asked.filter((u) => pub.pastUrls.includes(u))).toHaveLength(1);
    expect(await pyramid.past(123456789)).toBeNull();
    tiles.renderer.dispose();
  });
});

describe("a town with no pyramid", () => {
  test("opens as an area: no rough file, no streaming", async () => {
    const pub = publish("a");
    const rel = JSON.parse(String(pub.files.get(`${BASE}blobs/arelease.json`)));
    delete rel.pyramid;
    // A copy: the published town is shared by the tests in this file.
    const files = new Map(pub.files).set(`${BASE}blobs/arelease.json`, JSON.stringify(rel));
    expect(await loadPyramid(BASE, "town", memoryFetch({ ...pub, files }).fetcher)).toBeNull();
  });
});

describe("a reloaded tab and a lost context", () => {
  test("the camera and moment are kept and read back, and a bad record is ignored", () => {
    const at = {
      camera: { position: { e: 1, n: 2, u: 3 }, yaw_deg: 4, pitch_deg: -5, roll_deg: 0, vfov_deg: 60 },
      seq: 7,
    };
    const store = new Map<string, string>();
    const api = {
      setItem: (k: string, v: string) => void store.set(k, v),
      getItem: (k: string) => store.get(k) ?? null,
    };
    expect(readResume(api, "town")).toBeNull();
    saveResume(api, "town", at);
    expect(readResume(api, "town")).toEqual(at);
    expect(readResume(api, "other")).toBeNull();
    store.set("opentown:resume:town", '{"camera":{"e":"x"},"seq":1}');
    expect(readResume(api, "town")).toBeNull();
    store.set("opentown:resume:town", "not json");
    expect(readResume(api, "town")).toBeNull();
    // A store that refuses a write costs only the resume.
    expect(() =>
      saveResume(
        {
          setItem: () => {
            throw new Error("full");
          },
        },
        "town",
        at,
      ),
    ).not.toThrow();
  });

  test("the loss is held back from the browser so it can restore, drawing stops, and the restore rebuilds", () => {
    const canvas = new EventTarget();
    const log: string[] = [];
    const stop = watchContext(canvas, { lost: () => log.push("lost"), restored: () => log.push("restored") });
    const lost = new Event("webglcontextlost", { cancelable: true });
    canvas.dispatchEvent(lost);
    expect(lost.defaultPrevented).toBe(true);
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    expect(log).toEqual(["lost", "restored"]);
    stop();
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    expect(log).toHaveLength(2);
  });

  test("a canvas without WebGL2 is told so", () => {
    expect(hasWebGL2({ getContext: () => null })).toBe(false);
    expect(
      hasWebGL2({
        getContext: () => {
          throw new Error("blocked");
        },
      }),
    ).toBe(false);
    expect(hasWebGL2({ getContext: () => ({}) as never })).toBe(true);
    expect(isSettled).toBeFunction();
  });
});

describe("a near square's street rides in its tile", () => {
  test("the street is put in the tile the library holds, the simple form leaves with it, and dropping the tile takes the street with it", async () => {
    const pub = publish("a");
    const cache = createStreamCache();
    const { tiles } = await open(pub, "a", { cache });
    const here: [number, number, number] = [350, 30, -350];
    const view = camera(here, [450, 5, -450]);
    await frames(tiles, view, 400, undefined, 10);
    expect(tiles.plugin.sites.size).toBeGreaterThan(0);
    let disposed = 0;
    const near = new NearStreets({
      sites: () => tiles.plugin.sites.values(),
      build: async (cell) => {
        const group = new THREE.Group();
        return {
          cell: [cell[0], cell[1]] as [number, number],
          group,
          ground: new Ground({}),
          solids: [],
          walkways: [],
          pickables: [],
          groundMeshes: [],
          built: [],
          byId: new Map(),
          dispose: () => {
            disposed++;
            group.removeFromParent();
          },
        };
      },
      size: 200,
      originH: 0,
    });
    for (let i = 0; i < 30; i++) {
      near.update(350, 350);
      await settle();
    }
    const got = near.streets();
    expect(got.length).toBeGreaterThan(0);
    expect(got.length).toBeLessThanOrEqual(9);
    for (const site of tiles.plugin.sites.values()) {
      if (!site.street) continue;
      // The tile's own group holds both, and the library showing the tile shows the street.
      expect(site.root.children).toEqual([site.box, site.street.group]);
      expect(site.box.geometry.drawRange.count).toBe(0);
    }
    // The library drops the tiles: each street is freed with its tile, and none is left in the scene.
    cache.maxBytesSize = 1;
    cache.minBytesSize = 0;
    await frames(tiles, camera([90000, 10, 90000], [120000, 10, 90000]), 120);
    expect(tiles.plugin.sites.size).toBe(0);
    expect(disposed).toBe(got.length);
    tiles.renderer.dispose();
  });

  test("at a moment other than today's the full streets are hidden and every square shows its dated simple form, and today's brings them back", async () => {
    const pub = publish("a");
    const { tiles } = await open(pub, "a");
    const here: [number, number, number] = [350, 30, -350];
    await frames(tiles, camera(here, [450, 5, -450]), 400, undefined, 10);
    let past = false;
    const near = new NearStreets({
      sites: () => tiles.plugin.sites.values(),
      build: async (cell) => {
        const group = new THREE.Group();
        return {
          cell: [cell[0], cell[1]] as [number, number],
          group,
          ground: new Ground({}),
          solids: [],
          walkways: [],
          pickables: [],
          groundMeshes: [],
          built: [],
          byId: new Map(),
          dispose: () => group.removeFromParent(),
        };
      },
      size: 200,
      originH: 0,
      past: () => past,
    });
    for (let i = 0; i < 30; i++) {
      near.update(350, 350);
      await settle();
    }
    const built = [...tiles.plugin.sites.values()].filter((site) => site.street);
    expect(built.length).toBeGreaterThan(0);
    past = true;
    near.update(350, 350);
    expect(near.streets()).toEqual([]);
    // What a flyer keeps out of stays: a past moment hides the streets, not the houses in them.
    expect(near.held()).toEqual(built.flatMap((site) => (site.street ? [site.street] : [])));
    for (const site of built) {
      expect(site.street!.group.visible).toBe(false);
      expect(site.box.geometry.drawRange.count).toBe(Number.POSITIVE_INFINITY);
    }
    // A street that arrives while the past is shown is hidden as it comes.
    for (let i = 0; i < 30; i++) {
      near.update(350, 350);
      await settle();
    }
    for (const site of tiles.plugin.sites.values())
      if (site.street) expect(site.street.group.visible).toBe(false);
    past = false;
    near.update(350, 350);
    expect(near.streets().length).toBeGreaterThan(0);
    for (const site of built) {
      expect(site.street!.group.visible).toBe(true);
      expect(site.box.geometry.drawRange.count).toBe(0);
    }
    tiles.renderer.dispose();
  });
});

describe("the rough town's files are asked for before the page is ready, and the land is under it", () => {
  test("a file started early is handed to the library once, and a failed early try is the library's own to ask again", async () => {
    const pub = publish("a");
    const mem = memoryFetch(pub);
    const pyramid = (await loadPyramid(BASE, "town", mem.fetcher))!;
    const before = mem.asked.length;
    const early = new EarlyFiles();
    early.start(roughFiles(pyramid), mem.fetcher);
    const asked = mem.asked.length;
    expect(asked - before).toBe(early.started);
    // The tile index and every overview, in that order, and nothing finer.
    expect(mem.asked[before]).toBe(pyramid.tilesetUrl);
    expect(mem.asked.slice(before + 1).every((u) => pub.byUrl.get(u)?.role === "lod2")).toBe(true);
    // Starting them again asks for nothing more.
    early.start(roughFiles(pyramid), mem.fetcher);
    expect(mem.asked.length).toBe(asked);
    const through = early.through(mem.fetcher);
    const res = await through(pyramid.tilesetUrl);
    expect(res.ok).toBe(true);
    expect(mem.asked.length).toBe(asked);
    // A second ask is a fresh one.
    await through(pyramid.tilesetUrl);
    expect(mem.asked.length).toBe(asked + 1);
    // A try that failed leaves no memory of itself.
    const failing = new EarlyFiles();
    failing.start(["https://town.test/x"], (() => Promise.reject(new Error("offline"))) as never);
    await settle();
    expect(failing.take("https://town.test/x")).toBeUndefined();
  });

  test("the opening square's street files are named with the rough files: the nine squares' ground and layers, and the area's index file", () => {
    const own = (i: number, j: number) => ({
      id: `${i}_${j}`,
      bounds: [0, 0, 0, 0] as [number, number, number, number],
      layers:
        i === 5 && j === 5
          ? { buildings: { url: "blobs/b.json", sha256: "0".repeat(64), bytes: 1, count: 1 } }
          : {},
      ground: { url: `blobs/g${i}_${j}.json`, sha256: "0".repeat(64), bytes: 1, count: 1 },
    });
    const index = new Map<string, ReturnType<typeof own>[]>();
    for (let i = 3; i <= 7; i++) for (let j = 3; j <= 7; j++) index.set(`${i}_${j}`, [own(i, j)]);
    const manifest = { chunk_size_m: 200, layers: [] } as never;
    // Standing in square 5_5: its own layer file and the nine ground files round it, and none of the squares further off.
    const files = openingStreetFiles({ base: BASE, index: index as never, manifest }, { e: 1100, n: 1100 });
    expect(files).toHaveLength(10);
    expect(files).toContain(`${BASE}blobs/b.json`);
    expect(files.filter((u) => u.includes("/g"))).toHaveLength(9);
    expect(files).not.toContain(`${BASE}blobs/g3_3.json`);
    // Nothing listed for the square: nothing is asked for early, and the street asks for its files later as before.
    expect(openingStreetFiles({ base: BASE, index: new Map(), manifest }, { e: 0, n: 0 })).toEqual([]);
    expect(
      areaIndexFile({ base: BASE }, { index: { url: "blobs/i.json", sha256: "0", bytes: 1 } } as never),
    ).toEqual([`${BASE}blobs/i.json`]);
    expect(areaIndexFile({ base: BASE }, {} as never)).toEqual([]);
  });

  test("the land of each superchunk is read from its file, answers its height, and leaves the squares whose street is drawn", () => {
    const land = new TownLand(new THREE.MeshBasicMaterial(), 200);
    expect(land.height(10, 10)).toBeNull();
    const cols = 41;
    const v = new Int16Array(cols * cols).map((_, k) => (k % cols) * 20);
    const file = {
      v: 1,
      id: "land_0",
      e0: 0,
      n0: 0,
      cell_m: 20,
      cols,
      rows: cols,
      unit_m: 0.05,
      data: packNodes(v, cols, cols),
    };
    land.add(7, file);
    expect(land.count).toBe(1);
    // Heights fall as the file says: one metre for each 20 m east.
    expect(land.height(200, 300)).toBeCloseTo(10, 5);
    expect(land.height(900, 10)).toBeNull();
    const mesh = land.group.children[0] as THREE.Mesh;
    const all = mesh.geometry.index!.count;
    expect(all).toBe(40 * 40 * 6);
    // A 200 m square is 10 by 10 cells of the land; with its street drawn they have no triangles.
    land.cover(["0_0"]);
    expect(mesh.geometry.index!.count).toBe(all - 100 * 6);
    land.cover([]);
    expect(mesh.geometry.index!.count).toBe(all);
    // A file that arrives after a street is drawn leaves it too.
    land.cover(["1_1"]);
    land.add(7, file);
    // The replaced mesh is gone, not left in the scene with its geometry freed.
    expect(land.group.children.length).toBe(1);
    expect(land.group.children[0]).not.toBe(mesh);
    expect((land.group.children[0] as THREE.Mesh).geometry.index!.count).toBe(all - 100 * 6);
  });

  test("the flat sheet gives way only when land was expected and all of it is in: a town with no ground keeps its sheet", () => {
    expect(landIsWhole(0, 0)).toBe(false);
    expect(landIsWhole(0, 3)).toBe(false);
    expect(landIsWhole(2, 3)).toBe(false);
    expect(landIsWhole(3, 3)).toBe(true);
  });

  test("a square's street covers the land only while its tile is shown", () => {
    let shown = true;
    const site = { chunkId: 1, cell: [0, 0], street: { cell: [0, 0] }, box: {}, root: {} } as never;
    const near = new NearStreets({
      sites: () => [site],
      build: async () => ({}) as never,
      size: 200,
      originH: 0,
      shown: () => shown,
    });
    expect(near.covered()).toEqual(["0_0"]);
    shown = false;
    expect(near.covered()).toEqual([]);
    expect(near.streets()).toEqual([]);
  });

  describe("the rough shell of a convex outline", () => {
    const ring: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 6],
      [0, 6],
    ];
    const zs = (list: ReturnType<typeof quickShell>) => list.flatMap((p) => [p.a[2]!, p.b[2]!, p.c[2]!]);
    const roofZs = (list: ReturnType<typeof quickShell>) => zs(list.filter((p) => !p.wall));
    test("a flat roof is one level at the top, with a wall all round", () => {
      const out = quickShell(ring, 0, 3, 3, "flat", 0);
      expect(new Set(roofZs(out))).toEqual(new Set([3]));
      expect(out.filter((p) => p.wall).length).toBe(8);
    });
    test("a gable rises from the eave to a ridge at the top, and a hip is drawn as one", () => {
      for (const form of ["gable", "hip"] as const) {
        const out = quickShell(ring, 0, 3, 5, form, 90);
        expect(Math.min(...roofZs(out))).toBeCloseTo(3, 6);
        expect(Math.max(...roofZs(out))).toBeCloseTo(5, 6);
      }
    });
    test("a shed slopes from the eave on one side to the top on the other", () => {
      const out = quickShell(ring, 0, 3, 5, "shed", 90);
      expect(Math.min(...roofZs(out))).toBeCloseTo(3, 6);
      expect(Math.max(...roofZs(out))).toBeCloseTo(5, 6);
    });
    test("an eave under the foot of the walls is lifted, so no wall is turned inside out", () => {
      const out = quickShell(ring, 0, -1.2, 0.2, "gable", 90);
      expect(Math.min(...zs(out))).toBeGreaterThanOrEqual(0);
      expect(Math.min(...roofZs(out))).toBeCloseTo(0.5, 6);
    });
    test("no triangle ever goes under the foot of its walls", () => {
      for (const form of ["flat", "gable", "hip", "shed"] as const)
        expect(Math.min(...zs(quickShell(ring, 0, 3, 5, form, 0)))).toBeGreaterThanOrEqual(0);
    });
  });
});

describe("the street ahead of a bike or a car is asked for along the roads", () => {
  // The invented town's roads: a long east-west road, and a cross road every 200 m that runs 400 m each way.
  const crossAt = [0, 200, 400, 600, 800];
  const lines = (): MapPoint[][] => [
    [[0, 0], ...crossAt.slice(1).map((e): MapPoint => [e, 0])],
    ...crossAt.map((e): [number, number][] => [
      [e, -400],
      [e, 0],
      [e, 400],
    ]),
  ];
  const near = (reach: MapPoint[], p: MapPoint, m = 15) =>
    reach.some((r) => Math.hypot(r[0] - p[0], r[1] - p[1]) <= m);
  const heading: MapPoint = [1, 0];

  test("the reach follows both branches of a turn, and is the same length in time", () => {
    const graph = new RoadGraph(lines());
    // 10 m/s for 20 s reaches 200 m: from 110 m along, the cross road at 200 m is 90 m on, with 110 m left to use on it.
    const reach = reachAhead(graph, [110, 0], heading, 10);
    expect(near(reach, [200, 100])).toBe(true); // north branch of the turn
    expect(near(reach, [200, -100])).toBe(true); // south branch
    expect(near(reach, [300, 0])).toBe(true); // straight on
    expect(near(reach, [20, 0])).toBe(false); // nothing behind
    expect(reach.every((p) => Math.hypot(p[0] - 110, p[1]) <= 10 * LOOK_AHEAD_S + 1)).toBe(true);
  });

  test("a stop costs the reach its dwell time", () => {
    const free = reachAhead(new RoadGraph(lines()), [110, 0], heading, 10);
    const stopped = reachAhead(new RoadGraph(lines(), [[200, 0]]), [110, 0], heading, 10);
    // 90 m to the stop takes 9 s, the dwell takes STOP_DWELL_S, so past it the rider has less road left.
    const farthest = (r: MapPoint[]) =>
      Math.max(...r.filter((p) => p[0] >= 200).map((p) => Math.hypot(p[0] - 200, p[1])));
    expect(farthest(free)).toBeCloseTo(110, 0);
    expect(farthest(stopped)).toBeCloseTo(110 - STOP_DWELL_S * 10, 0);
  });

  test("a street turned away from is let go, and its tiles stop being asked for", () => {
    const look = new RoadLookAhead(new RoadGraph(lines()), 60);
    const east = look.update("bike", [110, 0], heading, 5, 20);
    expect(near(east, [205, 0])).toBe(true);
    const askedEast = look.regions.length;
    expect(askedEast).toBe(east.length);
    // The rider turns round and takes the cross road north.
    const north = look.update("bike", [200, 40], [0, 1], 5, 20);
    expect(near(north, [200, 100])).toBe(true);
    expect(near(north, [300, 0], 40)).toBe(false);
    expect(near(north, [20, 0], 40)).toBe(false);
    expect(look.regions.length).toBe(north.length);
  });

  test("just after a turn the street taken is in the reach, and a close pile of samples is thinned", () => {
    const graph = new RoadGraph(lines());
    // 2 m east and 1 m north of a junction, heading north: the cross road north is on the reach.
    const turned = reachAhead(graph, [202, 1], [0.05, 1], 6);
    expect(near(turned, [200, 60], 20)).toBe(true);
    // A grid with a junction every 25 m: no two samples share one 10 m grid cell.
    const grid: MapPoint[][] = [];
    for (let k = 0; k <= 400; k += 25) {
      grid.push([
        [0, k],
        [400, k],
      ]);
      grid.push([
        [k, 0],
        [k, 400],
      ]);
    }
    const reach = reachAhead(new RoadGraph(grid), [200, 200], undefined, 15);
    const cells = new Set(reach.map((p) => `${Math.round(p[0] / 10)}_${Math.round(p[1] / 10)}`));
    expect(cells.size).toBe(reach.length);
  });

  test("when walking nothing is asked for", () => {
    expect(lookAheadFor("walk")).toBe(0);
    const look = new RoadLookAhead(new RoadGraph(lines()), 60);
    look.update("bike", [110, 0], heading, 5, 20);
    expect(look.update("walk", [110, 0], heading, 1.4, 20)).toEqual([]);
    expect(look.regions).toEqual([]);
  });

  test("a dead end ends the reach, a standing rider looks both ways and a point off the roads asks for nothing", () => {
    const graph = new RoadGraph([
      [
        [0, 0],
        [50, 0],
      ],
    ]);
    const reach = reachAhead(graph, [10, 0], [1, 0], 10);
    expect(Math.max(...reach.map((p) => p[0]))).toBe(50);
    const roads = new RoadGraph(lines());
    expect(reachAhead(roads, [110, 0], heading, 0)).toEqual([]); // no pace at all: no reach
    // A rider stopped at a light still has a street ahead of them, at the slowest pace of the way of moving.
    const stopped = new RoadLookAhead(roads, 60).update("bike", [110, 0], heading, 0, 20);
    expect(near(stopped, [60, 0])).toBe(true);
    expect(near(stopped, [160, 0])).toBe(true);
    const both = reachAhead(roads, [110, 0], undefined, 5);
    expect(near(both, [60, 0])).toBe(true);
    expect(near(both, [160, 0])).toBe(true);
    expect(reachAhead(new RoadGraph([]), [0, 0], heading, 10)).toEqual([]);
  });

  describe("through the tile library", () => {
    // Roads through the invented town away from north = 0: one east-west at 350 m, one cross road at 800 m.
    const roads = () =>
      new RoadGraph([
        [
          [0, 350],
          [800, 350],
          [1600, 350],
        ],
        [
          [800, 0],
          [800, 350],
          [800, 1400],
        ],
      ]);
    const lod0Of = (pub: Published, entity: string) =>
      [...pub.byUrl].find(([, b]) => b.role === "lod0" && b.entities.includes(entity))![0];
    const asksFor = (mem: { asked: string[] }, pub: Published, entity: string) =>
      mem.asked.includes(lod0Of(pub, entity));
    /** Whether the library holds a full-detail tile within `withinM` of this spot. */
    const holdsLod0At = (t: TownTiles, e: number, n: number, withinM = 0) =>
      [
        ...(
          t.renderer.lruCache as unknown as {
            itemSet: Map<
              { extras: { lod: number }; boundingVolume: { box: number[] }; engineData: { scene?: unknown } },
              unknown
            >;
          }
        ).itemSet.keys(),
      ].some(
        (x) =>
          x.extras?.lod === 0 &&
          !!x.engineData.scene &&
          Math.abs(e - x.boundingVolume.box[0]!) <= x.boundingVolume.box[3]! + withinM &&
          Math.abs(n - x.boundingVolume.box[1]!) <= x.boundingVolume.box[7]! + withinM,
      );
    const far = () => camera([90000, 10, 90000], [120000, 10, 90000]);

    test("the squares on the reach are asked for at full detail, in the tile set's own frame, and nothing else", async () => {
      const pub = publish("a");
      const look = new RoadLookAhead(roads(), 60);
      const { tiles, mem } = await open(pub, "a");
      tiles.renderer.registerPlugin(look.plugin);
      look.update("drive", [300, 350], [1, 0], 15, 20);
      await frames(tiles, far(), 40);
      // 15 m/s for 20 s from 300 m reaches 600 m along the road at 350 m north.
      for (const e of ["h-3-3", "h-5-3", "h-6-3"]) expect(asksFor(mem, pub, e)).toBe(true);
      // Nothing on the far side of town is asked for.
      for (const e of ["h-12-12", "h-3-14"]) expect(asksFor(mem, pub, e)).toBe(false);
      tiles.renderer.dispose();
    });

    test("spheres centred at the wrong height ask for nothing, and at the town's height ask for its squares", async () => {
      const pub = publish("a");
      const look = new RoadLookAhead(roads(), 60);
      const { tiles, mem } = await open(pub, "a");
      tiles.renderer.registerPlugin(look.plugin);
      // The invented houses stand 20 m above sea level; a sphere of 60 m at 400 m misses them.
      look.update("drive", [300, 350], [1, 0], 15, 400);
      await frames(tiles, far(), 40);
      expect(asksFor(mem, pub, "h-3-3")).toBe(false);
      look.update("drive", [300, 350], [1, 0], 15, 20);
      await frames(tiles, far(), 40);
      expect(asksFor(mem, pub, "h-3-3")).toBe(true);
      tiles.renderer.dispose();
    });

    test("a street turned away from is no longer asked for, and the library lets its tiles go", async () => {
      const pub = publish("a");
      const look = new RoadLookAhead(roads(), 60);
      const small = { maxBytes: 400_000, minBytes: 390_000 };
      const cache = createStreamCache({ ...STREAM_DEFAULTS, ...small });
      const { tiles } = await open(pub, "a", { config: small, cache });
      tiles.renderer.registerPlugin(look.plugin);
      const shownAt = (e: number, n: number) => holdsLod0At(tiles, e, n);
      look.update("drive", [300, 350], [1, 0], 15, 20);
      await frames(tiles, far(), 80, undefined, 5);
      expect(shownAt(520, 300)).toBe(true);
      // Turns round and goes west: the east squares are let go, the west ones are held.
      look.update("drive", [300, 350], [-1, 0], 15, 20);
      await frames(tiles, far(), 80, undefined, 5);
      expect(shownAt(520, 300)).toBe(false);
      expect(shownAt(120, 300)).toBe(true);
      tiles.renderer.dispose();
    });

    test("a ride and a drive stay under the byte cap, and no street within 50 m of the rider is rough", async () => {
      const pub = publish("a");
      for (const [mode, speed] of [
        ["bike", 6],
        ["drive", 15],
      ] as const) {
        const look = new RoadLookAhead(roads(), 60);
        // Roomy enough for the ride's working set: a square's four full-detail siblings are swapped in together.
        const small = { maxBytes: 750_000, minBytes: 600_000 };
        const cache = createStreamCache({ ...STREAM_DEFAULTS, ...small });
        const { tiles } = await open(pub, "a", { config: small, cache });
        tiles.renderer.registerPlugin(look.plugin);
        let peak = 0;
        let rough = 0;
        let bare = 0;
        // The start: the first squares are asked for and given time to arrive, before the ride is judged.
        look.update(mode, [40, 350], [1, 0], speed, 20);
        await frames(tiles, camera([40, 2, -350], [120, 2, -350]), 120, () => {}, 3);
        // One step a second along the east-west road; the camera is the rider's own, at eye height, looking ahead.
        for (let e = 40; e <= 760; e += speed) {
          look.update(mode, [e, 350], [1, 0], speed, 20);
          // A second of riding is long enough for what was asked for to arrive.
          await frames(
            tiles,
            camera([e, 2, -350], [e + 80, 2, -350]),
            30,
            () => {
              peak = Math.max(peak, cache.cachedBytes);
            },
            3,
          );
          // What is drawn, not merely held: a coarser tile within 50 m of the rider is a rough street (the boxes reach past their squares by the street's overhang).
          const drawn = [
            ...(
              tiles.renderer as unknown as {
                visibleTiles: Set<{ extras: { lod: number }; boundingVolume: { box: number[] } }>;
              }
            ).visibleTiles,
          ].filter(
            (x) =>
              Math.abs(e - x.boundingVolume.box[0]!) <=
                x.boundingVolume.box[3]! + 50 - STREET_OVERHANG_M - 1 &&
              Math.abs(350 - x.boundingVolume.box[1]!) <=
                x.boundingVolume.box[7]! + 50 - STREET_OVERHANG_M - 1,
          );
          if (drawn.some((x) => x.extras?.lod !== 0)) rough++;
          if (!drawn.some((x) => x.extras?.lod === 0)) bare++;
        }
        expect({ mode, rough, bare }).toEqual({ mode, rough: 0, bare: 0 });
        expect(peak).toBeGreaterThan(0);
        expect(peak).toBeLessThanOrEqual(small.maxBytes + biggestTile(pub));
        tiles.renderer.dispose();
      }
    });
  });

  test("a square's building list for collision is its full one, or its outline while the full one is not there", () => {
    expect(collisionFootprints([{ lod0: ["a"], lod1: ["x"] }, { lod1: ["b"] }, {}])).toEqual(["a", "b"]);
  });

  test("a road layer's lines come out of its features, and other shapes are skipped", () => {
    const f = (geometry: unknown) => ({ type: "Feature", geometry, properties: {} }) as never;
    const got = roadLinesOf([
      f({
        type: "LineString",
        coordinates: [
          [0, 0, 5],
          [1, 1],
        ],
      }),
      f({
        type: "MultiLineString",
        coordinates: [
          [
            [2, 2],
            [3, 3],
          ],
          [
            [4, 4],
            [5, 5],
          ],
        ],
      }),
      f({ type: "Point", coordinates: [9, 9] }),
    ]);
    expect(got).toEqual([
      [
        [0, 0],
        [1, 1],
      ],
      [
        [2, 2],
        [3, 3],
      ],
      [
        [4, 4],
        [5, 5],
      ],
    ]);
  });
});
