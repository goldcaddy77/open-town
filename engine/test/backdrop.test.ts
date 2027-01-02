// The town past the area's edge, drawn: what a view draws, that nothing in it is solid, and that it never
// holds the street back. Runs on the invented town, with no browser.
import { expect, test } from "bun:test";
import {
  BACKDROP_MAX_DRAWN,
  BACKDROP_SECTORS,
  type Backdrop,
  type BlobRef,
  sectorTriangles,
  treeTriangles,
  visibleSectors,
} from "@opentown/contracts";
import * as THREE from "three";
import { buildBackdrop } from "../../core/src/publish/backdrop";
import { AREA_HALF, AREA_RING, inventedTown } from "../../tests/support/backdrop-town";
import { confine, insideArea } from "../src/bounds";
import { CROWN_FORMS } from "../src/recipes/crown-sheet";
import { attachBackdrop, backdropGroup, LAND_DROP_M, landAt, sectorSoup } from "../src/render/backdrop";

const { file } = buildBackdrop(inventedTown(6000, 2500));
const haze: [number, number, number] = [0.8, 0.88, 0.92];
const REF: BlobRef = { url: "blobs/background.json", sha256: "0".repeat(64), bytes: 1 };

const camera = (e: number, n: number, bearing: number, aspect = 16 / 9) => {
  const c = new THREE.PerspectiveCamera(60, aspect, 0.1, 2000);
  c.rotation.order = "YXZ";
  c.position.set(e, 1.6, -n);
  c.rotation.set(0, (-bearing * Math.PI) / 180, 0);
  return c;
};

test("each wedge draws the triangles the publisher counted, and each tree is a 4-triangle picture of its crown", () => {
  for (let s = 0; s < BACKDROP_SECTORS; s++) {
    const soup = sectorSoup(file, s, haze);
    const w = file.sectors[s]!;
    const treesCounted = Array.from({ length: w.trees.length / 5 }, (_, k) =>
      treeTriangles(w.trees[k * 5 + 4] === 1),
    ).reduce((a, n) => a + n, 0);
    const counted = sectorTriangles(file, s) - treesCounted;
    const drawn = soup.positions.length / 9;
    // A roof the page cannot cut into the full count only ever draws fewer.
    expect(drawn).toBeLessThanOrEqual(counted);
    expect(drawn).toBeGreaterThan(counted * 0.97);
    // The trees are not in the soup: one card and a trunk strip each, 4 triangles, never more than the publisher counted.
    expect(soup.trees.length).toBe(w.trees.length / 5);
    expect(soup.trees.length * 4).toBeLessThanOrEqual(treesCounted);
  }
});

test("from any one view it draws under 25,000 triangles in 6 draw calls or fewer", () => {
  let most = 0;
  let calls = 0;
  for (let e = -AREA_HALF[0]; e <= AREA_HALF[0]; e += 55)
    for (let n = -AREA_HALF[1]; n <= AREA_HALF[1]; n += 70)
      for (let bearing = 0; bearing < 360; bearing += 15)
        for (const aspect of [9 / 16, 16 / 9, 21 / 9]) {
          const c = camera(e, n, bearing, aspect);
          const hfov = (2 * Math.atan(Math.tan(Math.PI / 6) * aspect) * 180) / Math.PI;
          const seen = visibleSectors(file, { e, n }, bearing, hfov);
          most = Math.max(
            most,
            seen.reduce((a, s) => a + sectorTriangles(file, s), 0),
          );
          calls = Math.max(calls, seen.length);
          expect(c.aspect).toBe(aspect);
        }
  expect(calls).toBeLessThanOrEqual(BACKDROP_MAX_DRAWN);
  expect(most).toBeLessThan(25_000);
});

test("what is behind the walker is skipped, and what is ahead is not", () => {
  const seen = visibleSectors(file, { e: 0, n: 0 }, 0, 91);
  // Facing north: the wedge due south is not drawn; the wedge due north is.
  expect(seen).not.toContain(6);
  expect(seen).not.toContain(5);
  expect(seen.some((s) => s === 0 || s === 11)).toBe(true);
  expect(seen.length).toBeLessThan(BACKDROP_SECTORS);
});

test("the meshes cast and take no shadow and cannot be tapped", () => {
  const c = camera(0, 0, 0);
  const scene = new THREE.Scene();
  const group = backdropGroup(file, c, new THREE.Color("#cfe0ea"));
  scene.add(group);
  scene.updateMatrixWorld();
  const meshes = group.sectors.filter((m): m is THREE.Mesh => !!m);
  expect(meshes.length).toBeGreaterThan(0);
  for (const m of meshes) {
    expect(m.castShadow).toBe(false);
    expect(m.receiveShadow).toBe(false);
  }
  // A ray straight down the middle of the file hits nothing.
  const ray = new THREE.Raycaster(new THREE.Vector3(300, 500, -300), new THREE.Vector3(0, -1, 0));
  expect(ray.intersectObject(group, true)).toEqual([]);
  // Only the wedges in view are visible, at most six.
  expect(meshes.filter((m) => m.visible).length).toBeLessThanOrEqual(BACKDROP_MAX_DRAWN);
  expect(meshes.filter((m) => m.visible).length).toBeGreaterThan(0);
});

test("the walker still stops at the area's edge", () => {
  const ring = AREA_RING;
  // Standing 1 m inside the east edge, walking east: held at the edge, and the town beyond changes nothing.
  const from: [number, number] = [AREA_HALF[0] - 1, 0];
  const to: [number, number] = [AREA_HALF[0] + 5, 0];
  expect(confine([ring], from, to)).toEqual(from);
  // Along the edge it may slide, never out.
  const slid = confine([ring], from, [AREA_HALF[0] + 5, 6]);
  expect(insideArea(slid, [ring])).toBe(true);
  expect(slid[1]).toBe(6);
  // Walking in the background's own land (buildings stand there) never opens a way out of the area.
  for (const b of inventedTown().buildings.slice(0, 40)) {
    const target: [number, number] = [b.ring[0]![0], b.ring[0]![1]];
    expect(insideArea(confine([ring], from, target), [ring])).toBe(true);
  }
});

function host(over: Partial<Parameters<typeof attachBackdrop>[0]> & { fetcher: typeof fetch }) {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog("#cfe0ea", 180, 1800);
  const c = camera(0, 0, 0);
  let loaded = 0;
  return {
    scene,
    args: {
      scene,
      camera: c,
      dataBase: "https://example.test/data",
      ref: REF,
      ready: Promise.resolve(),
      onLoaded: () => loaded++,
      ...over,
    },
    loaded: () => loaded,
  };
}
const ok = (body: Backdrop): typeof fetch =>
  (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;

test("the page is ready before the background file is asked for", async () => {
  const events: string[] = [];
  let ready!: () => void;
  const gate = new Promise<void>((r) => {
    ready = r;
  });
  const h = host({
    ready: gate.then(() => {
      events.push("ready");
    }),
    fetcher: (async (url: string) => {
      events.push(`fetch ${url}`);
      return new Response(JSON.stringify(file), { status: 200 });
    }) as unknown as typeof fetch,
  });
  const pending = attachBackdrop({ ...h.args, fetcher: h.args.fetcher });
  await new Promise((r) => setTimeout(r, 20));
  // Nothing asked for while the street is not ready.
  expect(events).toEqual([]);
  expect(h.scene.children.length).toBe(0);
  ready();
  const group = await pending;
  expect(events[0]).toBe("ready");
  expect(events[1]).toBe("fetch https://example.test/data/blobs/background.json");
  expect(group).not.toBeNull();
  expect(h.scene.children).toEqual([group as THREE.Group]);
  expect(h.loaded()).toBe(1);
});

test("with the file missing, unreadable or not listed, the scene is left as it was", async () => {
  const bad: [string, typeof fetch | undefined][] = [
    ["404", (async () => new Response("no", { status: 404 })) as unknown as typeof fetch],
    [
      "network",
      (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
    ],
    ["garbage", (async () => new Response("{not json", { status: 200 })) as unknown as typeof fetch],
    ["wrong shape", (async () => new Response('{"schema":9}', { status: 200 })) as unknown as typeof fetch],
  ];
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (const [, fetcher] of bad) {
      const h = host({ fetcher: fetcher! });
      expect(await attachBackdrop(h.args)).toBeNull();
      expect(h.scene.children.length).toBe(0);
      expect(h.loaded()).toBe(0);
    }
  } finally {
    console.warn = warn;
  }
  let asked = 0;
  const none = host({
    ref: undefined,
    fetcher: (async () => {
      asked++;
      return new Response("");
    }) as unknown as typeof fetch,
  });
  expect(await attachBackdrop(none.args)).toBeNull();
  expect(asked).toBe(0);
  const good = host({ fetcher: ok(file) });
  expect(await attachBackdrop(good.args)).not.toBeNull();
});

test("the same file draws the same triangles", () => {
  const a = sectorSoup(file, 3, haze);
  const b = sectorSoup(file, 3, haze);
  expect(a.positions).toEqual(b.positions);
  expect(a.colors).toEqual(b.colors);
});

test("the far end of the land is all haze, so the file has no hard edge", () => {
  // The farthest block of any wedge takes the haze colour whole (within rounding of its softening).
  let worst = 0;
  for (let s = 0; s < BACKDROP_SECTORS; s++) {
    const soup = sectorSoup(file, s, haze);
    for (let i = 0; i < soup.positions.length; i += 3) {
      const e = soup.positions[i]! - file.at[0];
      const n = -soup.positions[i + 2]! - file.at[1];
      const d = Math.hypot(e, n) - file.radius_m;
      if (d < 1400) continue;
      const diff = Math.abs(soup.colors[i]! - haze[0]) + Math.abs(soup.colors[i + 1]! - haze[1]);
      worst = Math.max(worst, diff);
    }
  }
  expect(worst).toBeLessThan(0.45);
});

test("walls face out of their building and roofs face up", () => {
  // One far block, flat then gabled, alone in a file.
  for (const gabled of [0, 1]) {
    const f = structuredClone(file);
    for (let s = 0; s < BACKDROP_SECTORS; s++) {
      f.sectors[s] = { near: [], far: [], trees: [], wood: [], roads: [] };
      f.land.cells[s] = [];
    }
    f.land.h = f.land.h.map(() => 0);
    f.sectors[0]!.far = [7, 0, 5000, 80, 40, 30, 60, gabled ? 100 : 60, gabled];
    const soup = sectorSoup(f, 0, haze);
    const centre = [f.at[0] + 0, f.at[1] + 500];
    let out = 0;
    let up = 0;
    for (let i = 0; i < soup.positions.length; i += 9) {
      const p = soup.positions.slice(i, i + 9);
      const a = [p[3]! - p[0]!, p[4]! - p[1]!, p[5]! - p[2]!];
      const b = [p[6]! - p[0]!, p[7]! - p[1]!, p[8]! - p[2]!];
      const n = [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
      const len = Math.hypot(n[0]!, n[1]!, n[2]!);
      // The scene's axes: x east, y up, z south.
      const mx = (p[0]! + p[3]! + p[6]!) / 3 - centre[0]!;
      const mz = (p[2]! + p[5]! + p[8]!) / 3 + centre[1]!;
      expect(n[1]! / len).toBeGreaterThan(-0.01);
      if (Math.abs(n[1]! / len) < 0.01) {
        expect(n[0]! * mx + n[2]! * mz).toBeGreaterThan(0);
        out++;
      } else up++;
    }
    expect(out).toBe(gabled ? 10 : 8);
    expect(up).toBe(gabled ? 4 : 2);
  }
});

test("a wedge whose things are all behind the walker never takes a place from one in view", () => {
  // Beside the east edge facing west, and inside the area facing south: only wedges with something ahead are drawn.
  const cases: [number, number, number][] = [
    [215, 0, 270],
    [150, 135, 180],
  ];
  for (const [e, n, yaw] of cases) {
    const seen = visibleSectors(file, { e, n }, yaw, 91);
    const yawR = (yaw * Math.PI) / 180;
    for (const s of seen) {
      const w = file.sectors[s]!;
      const pts: [number, number][] = [];
      for (let i = 0; i < w.far.length; i += 9) pts.push([w.far[i + 1]!, w.far[i + 2]!]);
      for (let i = 0; i < w.trees.length; i += 5) pts.push([w.trees[i]!, w.trees[i + 1]!]);
      for (let i = 0; i < w.wood.length; i += 3) pts.push([w.wood[i]! * 600, w.wood[i + 1]! * 600]);
      if (!pts.length) continue;
      const ahead = pts.some(
        ([px, py]) =>
          (px - (e - file.at[0]) * 10) * Math.sin(yawR) + (py - (n - file.at[1]) * 10) * Math.cos(yawR) >
          -400,
      );
      expect(ahead).toBe(true);
    }
    expect(seen.length).toBeGreaterThan(0);
  }
});

test("on a sloped town the background stands on the area's ground and meets it at the edge", () => {
  const slope = (e: number, n: number) => 18 + 12 * Math.min(1, Math.max(0, (e + n + 800) / 1600));
  const sloped = buildBackdrop({ ...inventedTown(600, 2500), originH: 0 }).file;
  const half = sloped.flat_half_m;
  expect(half).toBeGreaterThan(0);
  let near = 0;
  for (let s = 0; s < BACKDROP_SECTORS; s++) {
    const { positions } = sectorSoup(sloped, s, haze, slope);
    for (let i = 0; i < positions.length; i += 3) {
      const e = positions[i]! - sloped.at[0];
      const n = -positions[i + 2]! - sloped.at[1];
      if (Math.max(Math.abs(e), Math.abs(n)) > half + 30) continue;
      near++;
      // Within a short way of the area's ground, never down at the datum under the opaque terrain.
      expect(positions[i + 1]!).toBeGreaterThan(slope(positions[i]!, -positions[i + 2]!) - 4);
    }
  }
  expect(near).toBeGreaterThan(0);
});

test("on curved, cross-sloped ground a far road strip cut at the ground's square stands 5 mm above the ground along the cut", () => {
  const ground = (e: number, n: number) =>
    20 + 0.03 * e - 0.02 * n + 3 * Math.sin(e / 40) + 2 * Math.cos(n / 25);
  // The ground's square cut in to 400 m, so the invented roads, which reach farther, cross its edge. What lies inside the
  // square is part of the ground (far-road-ground.test.ts); what is past it stays a strip that meets the ground's edge.
  const bumpy = { ...buildBackdrop({ ...inventedTown(), originH: 0 }).file, flat_half_m: 400 };
  const [ax, ay] = bumpy.at;
  let onEdge = 0;
  for (let s = 0; s < BACKDROP_SECTORS; s++) {
    const { positions } = sectorSoup(only(bumpy, "roads"), s, haze, ground);
    for (let i = 0; i < positions.length; i += 9) {
      for (const o of [0, 3, 6]) {
        const [e, n, y] = [positions[i + o]!, -positions[i + o + 2]!, positions[i + o + 1]!];
        const reach = Math.max(Math.abs(e - ax), Math.abs(n - ay));
        // No corner of a strip lies inside the square, and one on its edge stands on the ground there.
        expect(reach).toBeGreaterThan(400 - 1e-6);
        if (reach < 400 + 1e-6) {
          expect(Math.abs(y - (ground(e, n) + 0.005))).toBeLessThan(0.001);
          onEdge++;
        }
      }
    }
  }
  expect(onEdge).toBeGreaterThan(8);
});

test("a far tree's colour does not change when the area's centre is rounded a decimetre differently", () => {
  let checked = 0;
  for (let k = 0; k < BACKDROP_SECTORS; k++) {
    const w = file.sectors[k]!;
    const only = (trees: number[]): Backdrop => ({
      ...file,
      sectors: file.sectors.map((x, j) =>
        j === k ? { ...x, near: [], far: [], wood: [], roads: [], trees } : x,
      ),
    });
    // Every tree one decimetre east and north: what a centre rounded the other way would give.
    const a = sectorSoup(only(w.trees), k, haze).colors;
    const b = sectorSoup(only(w.trees.map((v, i) => (i % 5 < 2 ? v + 1 : v))), k, haze).colors;
    expect(b.length).toBe(a.length);
    // The haze moves with distance by far less than the gap between two palette shades.
    for (let i = 0; i < a.length; i++) expect(Math.abs(a[i]! - b[i]!)).toBeLessThan(0.002);
    checked += a.length > 0 ? 1 : 0;
  }
  expect(checked).toBeGreaterThan(3);
});

test("every far tree stands on the land: its trunk starts at or below the land under it and its crown is as tall as the file says", () => {
  const CONIFER = CROWN_FORMS.indexOf("Conifer");
  let checked = 0;
  let conifers = 0;
  for (let s = 0; s < BACKDROP_SECTORS; s++) {
    const w = file.sectors[s]!;
    const { trees } = sectorSoup(file, s, haze);
    for (let k = 0; k < trees.length; k++) {
      const t = trees[k]!;
      const i = k * 5;
      const land = landAt(file, w.trees[i]!, w.trees[i + 1]!);
      expect(t.at[1]).toBeLessThanOrEqual(land - LAND_DROP_M);
      expect(t.at[1] + t.heightM).toBeCloseTo(land + w.trees[i + 2]! / 10, 5);
      expect(t.spreadM).toBeCloseTo(w.trees[i + 3]! / 5, 5);
      // The file's own flag is the only thing that makes a conifer.
      expect(t.form === CONIFER).toBe(w.trees[i + 4] === 1);
      checked++;
      if (w.trees[i + 4] === 1) conifers++;
    }
  }
  expect(checked).toBeGreaterThan(100);
  expect(conifers).toBeGreaterThan(0);
});

/** The file with flat land at the datum and nothing drawn but what a test keeps. */
const flatLand = { ...file, land: { ...file.land, h: file.land.h.map(() => 0) } };
const only = (
  f: Backdrop,
  keep: "land" | "roads" | "trees",
  trees?: { s: number; at: number[] },
): Backdrop => ({
  ...f,
  land: keep === "land" ? f.land : { ...f.land, cells: f.land.cells.map(() => [] as number[]) },
  sectors: f.sectors.map((x, k) => ({
    ...x,
    near: [],
    far: [],
    wood: [],
    roads: keep === "roads" ? x.roads : [],
    trees: keep === "trees" && trees?.s === k ? trees.at : [],
  })),
});
const heightsOf = (
  f: Backdrop,
  groundHeight?: (e: number, n: number) => number,
  only1?: number,
): number[] => {
  const ys: number[] = [];
  for (let s = only1 ?? 0; s < (only1 === undefined ? BACKDROP_SECTORS : only1 + 1); s++) {
    const { positions } = sectorSoup(f, s, haze, groundHeight);
    for (let p = 1; p < positions.length; p += 3) ys.push(positions[p]!);
  }
  return ys;
};

test("on flat ground, far land is under the area's ground, which is under a far road, which is under the area's street", () => {
  const AREA_GROUND_M = 0;
  const AREA_STREET_MIN_M = 0.01;
  const roads = heightsOf(only(flatLand, "roads"));
  const land = heightsOf(only(flatLand, "land"));
  expect(roads.length).toBeGreaterThan(0);
  expect(land.length).toBeGreaterThan(0);
  // Each corner of a far road is 5 mm up, whatever its distance: above the ground, under the street.
  for (const y of roads) {
    expect(y).toBeGreaterThan(AREA_GROUND_M);
    expect(y).toBeLessThan(AREA_STREET_MIN_M);
  }
  // Far land is the drop under the ground, at every distance.
  for (const y of land) expect(y).toBeCloseTo(AREA_GROUND_M - LAND_DROP_M, 9);
  // The gaps hold at several distances from the area's edge, not only at its edge.
  const reach = flatLand.sectors.flatMap((x) =>
    Array.from(
      { length: x.roads.length / 5 },
      (_, k) => Math.hypot(x.roads[k * 5 + 2]! / 10, x.roads[k * 5 + 3]! / 10) - flatLand.radius_m,
    ),
  );
  expect(Math.max(...reach)).toBeGreaterThan(250);
  expect(Math.min(...reach)).toBeLessThan(Math.max(...reach) - 150);
});

test("with the area's ground at a height, a far tree's trunk starts under the land there too", () => {
  // A level well off the datum, so a soup that ignored the ground's height would not pass by luck.
  const level = 25;
  const raised = { ...flatLand, ref_m: level };
  let checked = 0;
  for (let s = 0; s < BACKDROP_SECTORS && checked < 150; s++) {
    for (const t of sectorSoup(raised, s, haze, () => level).trees) {
      expect(t.at[1]).toBeLessThanOrEqual(level - LAND_DROP_M);
      expect(t.at[1]).toBeGreaterThan(0);
      checked++;
    }
  }
  expect(checked).toBeGreaterThan(0);
});

const blank = (k: number, patch: Partial<Backdrop["sectors"][number]>): Backdrop => ({
  ...file,
  land: { ...file.land, h: file.land.h.map(() => 0) },
  sectors: file.sectors.map((x, j) =>
    j === k ? { ...x, near: [], far: [], wood: [], roads: [], trees: [], ...patch } : x,
  ),
});

test("background trees are cards of the crown sheet at every distance: no cone, no six-sided crown, 4 triangles each", () => {
  const group = backdropGroup(file, camera(0, 0, 0), new THREE.Color(...haze));
  let trees = 0;
  for (const sector of group.sectors) {
    if (!sector) continue;
    for (const card of sector.children as THREE.InstancedMesh[]) {
      const g = card.geometry;
      const per = (g.index?.count ?? 0) / 3;
      // The card and its trunk strip, or the strip alone for a bare tree.
      expect(per === 4 || per === 2).toBe(true);
      trees += card.count;
      // A tap goes through them, as it does every piece of the background.
      const hits: THREE.Intersection[] = [];
      const m = new THREE.Matrix4();
      card.getMatrixAt(0, m);
      const centre = new THREE.Vector3().setFromMatrixPosition(m);
      card.raycast(
        new THREE.Raycaster(centre.clone().setY(centre.y + 500), new THREE.Vector3(0, -1, 0)),
        hits,
      );
      expect(hits.length).toBe(0);
    }
  }
  expect(trees).toBe(file.sectors.reduce((n, w) => n + w.trees.length / 5, 0));
});

test("a background tree within 35 m of the walker is the grown near tree, inside the cap of 12 (6 on a phone); the rest stay cards", () => {
  // Twenty trees in a knot, 3 m apart: more than any cap, all within 35 m of the walker.
  const knot = blank(0, {
    trees: Array.from({ length: 20 }, (_, i) => [1000 + i * 30, 1000, 100, 30, i % 5 === 0 ? 1 : 0]).flat(),
  });
  const placed = sectorSoup(knot, 0, haze).trees;
  expect(placed.length).toBe(20);
  const centre = placed[10]!;
  const stand = (lowPower: boolean) => {
    const group = backdropGroup(
      knot,
      camera(centre.at[0] + 5, -centre.at[2], 0),
      new THREE.Color(...haze),
      undefined,
      lowPower,
    );
    group.updateMatrixWorld(true);
    return group;
  };
  const drawn = (group: ReturnType<typeof stand>) =>
    (group.near.children as THREE.InstancedMesh[]).filter((m) => m.visible);
  const wide = stand(false);
  expect(wide.near.nearCount).toBe(12);
  // Branches and leaf sprays are drawn, with the bole: the tree is not a card.
  const meshes = drawn(wide);
  expect(meshes.length).toBeGreaterThanOrEqual(3);
  for (const m of meshes) expect(m.count).toBeGreaterThan(0);
  expect(meshes.filter((m) => m.geometry.getAttribute("position").count > 40).length).toBeGreaterThanOrEqual(
    2,
  );
  // Each near tree's card is folded away: 12 of the cards are scaled to nothing, the others are not.
  const folded = (group: ReturnType<typeof stand>) => {
    let n = 0;
    const m = new THREE.Matrix4();
    for (const sector of group.sectors)
      for (const card of (sector?.children ?? []) as THREE.InstancedMesh[])
        for (let i = 0; i < card.count; i++) {
          card.getMatrixAt(i, m);
          if (m.determinant() === 0) n++;
        }
    return n;
  };
  expect(folded(wide)).toBe(12);
  expect(stand(true).near.nearCount).toBe(6);
  expect(folded(stand(true))).toBe(6);
  // Walking off (far from every tree) gives the cards back.
  const away = camera(1e6, 1e6, 0);
  const back = backdropGroup(knot, away, new THREE.Color(...haze));
  back.updateMatrixWorld(true);
  expect(back.near.nearCount).toBe(0);
  expect(folded(back)).toBe(0);
});

test("wood tops are uneven within a fifth of the height, and neighbouring blocks agree where they meet", () => {
  // Two blocks side by side, each 10 m tall on flat ground: [column, row, height dm] twice.
  const f = blank(0, { wood: [0, 0, 100, 1, 0, 100] });
  const bare = { ...f, land: { ...f.land, cells: f.land.cells.map(() => [] as number[]) } };
  const { positions } = sectorSoup(bare, 0, haze);
  const vertices = Array.from({ length: positions.length / 3 }, (_, i) => positions.slice(3 * i, 3 * i + 3));
  // Corners standing in the air (the side faces also reach down to the ground).
  const tops = vertices.filter((p) => p[1]! > 5);
  expect(tops.length).toBeGreaterThan(0);
  const ups = tops.map((p) => p[1]!);
  expect(Math.max(...ups) - Math.min(...ups)).toBeGreaterThan(0.5);
  for (const u of ups) {
    expect(u).toBeGreaterThanOrEqual(10 * 0.8 - 1e-6);
    expect(u).toBeLessThanOrEqual(10 * 1.2 + 1e-6);
  }
  // The edge the two blocks share (30 m east of the first block's middle): one height per corner along it.
  const seam = tops.filter((p) => Math.abs(p[0]! - (file.at[0] + 30)) < 1e-6);
  const byNorth = new Map<string, Set<string>>();
  for (const p of seam)
    byNorth.set(p[2]!.toFixed(4), (byNorth.get(p[2]!.toFixed(4)) ?? new Set()).add(p[1]!.toFixed(4)));
  expect(byNorth.size).toBe(2);
  for (const heights of byNorth.values()) expect(heights.size).toBe(1);
});
