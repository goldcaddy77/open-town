import { expect, test } from "bun:test";
import type { House } from "@opentown/contracts";
import * as THREE from "three";
import { buildHouse } from "../src/house/build";
import type { V2 } from "../src/house/frame";
import type { Pane } from "../src/house/mesh";
import { skyGlass } from "../src/materials";
import { HouseLevels } from "../src/recipes/house-levels";
import {
  glassLook,
  NIGHT_LIT_SHARE,
  ROOM_REACH_M,
  ROOM_REACH_PHONE_M,
  ROOM_UNITS_PER_M,
  roomHit,
  roomOf,
  SKY_HEAD_ON,
  setWindowSky,
  skyShare,
  windowGlassMaterial,
  windowLitAtNight,
  windowSky,
  windowSkyFor,
} from "../src/render/window-glass";

const RING: V2[] = [
  [0, 0],
  [12, 0],
  [12, 8],
  [0, 8],
];
const p = ["seen", "high", null, "own"] as const;
const DOOR_PAINT = "#4a5a6a";
const house = {
  v: 1,
  homes: [{ home: "a", plan: null, mirror: false, fit: null, exposed: ["front", "back", "left", "right"] }],
  parts: [
    { part: { kind: "finish", id: "f1", side: "front", role: "door", color: DOOR_PAINT }, p },
    {
      part: {
        kind: "window",
        id: "w1",
        side: "front",
        u: 2,
        v: 0.9,
        w: 0.9,
        h: 1.5,
        type: "double_hung",
        units: 1,
        trim: true,
        sill: true,
        shutters: false,
        finish: "trim",
      },
      p,
    },
    {
      part: {
        kind: "door",
        id: "d1",
        side: "front",
        u: 6,
        v: 0,
        w: 1.6,
        h: 2.1,
        type: "panel",
        sidelights: "both",
        finish: "door",
      },
      p,
    },
  ],
  issues: [],
} as unknown as House;
const build = (firstFloorM: number, level: 0 | 1 | 2 = 0) =>
  buildHouse({
    ring: RING,
    bearing_deg: 0,
    house,
    frames: { a: { u0_m: 0, width_m: 12, first_floor_m: firstFloorM } },
    wall_height_m: 5,
    level,
  })!;

const compile = (lowPower: boolean) => {
  const lib = THREE.ShaderLib.lambert;
  const sh = { uniforms: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
  const m = windowGlassMaterial(new THREE.MeshLambertMaterial({ vertexColors: true }), lowPower);
  m.onBeforeCompile(sh as never, undefined as never);
  return { sh, m };
};

/** The distinct panes of a built house, in the order they were drawn. */
const panesOf = (b: ReturnType<typeof build>) => [...new Set(b.mesh.panes.filter((x): x is Pane => !!x))];

/** What a camera at `eye` (world, metres) sees of a point `pane.mid + (s, y)` on the glass of a front-facing pane: the room's hit. */
const lookAt = (pane: Pane, lift: number, eye: [number, number, number], s: number, y: number) => {
  // The front wall faces north in the stored frame (-z); `s` runs along +x. The pane's middle sits `lift` higher in the world.
  const at = [pane.mid[0] + s, pane.mid[1] + lift + y, pane.mid[2]] as const;
  const ray = { s: at[0] - eye[0], y: at[1] - eye[1], z: Math.abs(at[2] - eye[2]) };
  return roomHit(pane, { s, y }, ray);
};

test("a pane carries its own room, and only glass carries one: a door painted like glass keeps its paint", () => {
  const b = build(0.5);
  const panes = panesOf(b);
  // The window's one pane, and the door's two sidelights and its leaf's glass (if any).
  expect(panes.length).toBeGreaterThanOrEqual(3);
  const win = panes.find((x) => Math.abs(x.halfW - 0.4) < 0.05)!;
  expect(win.halfH).toBeGreaterThan(0.6);
  expect(win.halfH).toBeLessThan(0.75);
  expect(win.sill).toBeCloseTo(0.9, 6);
  // Every triangle with a pane is glass, and no triangle of the painted door leaf has one.
  const paint = new THREE.Color(DOOR_PAINT);
  let leaves = 0;
  for (let t = 0; t < b.mesh.size; t++) {
    const r = b.mesh.col[t * 9]!;
    const isLeaf = Math.abs(r - paint.r) < 1e-4 && Math.abs(b.mesh.col[t * 9 + 2]! - paint.b) < 1e-4;
    if (isLeaf) {
      leaves++;
      expect(b.mesh.panes[t]).toBeNull();
    }
  }
  expect(leaves).toBeGreaterThan(0);
  expect(b.mesh.panes.some((x) => x === null)).toBe(true);
  // Nothing is added to the geometry: one pane entry per triangle, as for the tags.
  expect(b.mesh.panes.length).toBe(b.mesh.size);
  expect(b.mesh.tags.length).toBe(b.mesh.size);
  // A tagged triangle is sky glass: its colour is on the ramp.
  for (let t = 0; t < b.mesh.size; t++)
    if (b.mesh.panes[t]) {
      const [r, g] = [b.mesh.col[t * 9]!, b.mesh.col[t * 9 + 1]!];
      expect(g / r).toBeGreaterThan(1.38);
      expect(g / r).toBeLessThan(1.62);
    }
});

test("panes reach the mesh as per-vertex attributes, lifted with the house, and a pattern without glass gets none", () => {
  const built = [build(0.5), build(0.5, 1), build(0.5, 2)] as const;
  const parts = built.map((x) =>
    x.drawn.map(() => ({ id: "w1", title: "window", how: "", estimated: false })),
  );
  const seen: boolean[] = [];
  const l = new HouseLevels(
    [{ owner: 1, lift: 1.5, built: [...built], parts: parts as never }],
    (_pattern, glass) => {
      seen.push(glass);
      return new THREE.MeshBasicMaterial();
    },
    false,
  );
  expect(seen).toContain(true);
  const geo = l.pickables().find((x) => x.mesh.geometry.getAttribute("aPaneRel"))!.mesh.geometry;
  const rel = geo.getAttribute("aPaneRel");
  const size = geo.getAttribute("aPaneSize");
  const pos = geo.getAttribute("position");
  expect(rel.count).toBe(size.count);
  const first = panesOf(built[0])[0]!;
  const i = [...Array(size.count).keys()].find((k) => size.getX(k) > 0)!;
  expect(size.getX(i)).toBeGreaterThan(0);
  // The pane's middle, found from the vertex and its offset, is lifted with the house floor: the room follows the pane.
  const lifts = [...Array(size.count).keys()]
    .filter((k) => size.getX(k) > 0)
    .map((k) => pos.getY(k) + rel.getY(k) - first.mid[1]);
  expect(lifts.some((y) => Math.abs(y - 1.5) < 0.01)).toBe(true);
  // Vertices with no pane are zeros, which the shader reads as "not glass".
  const none = [...Array(size.count).keys()].find((k) => size.getX(k) === 0)!;
  expect(none).toBeDefined();
  expect(size.getW(none)).toBe(0);
});

test("moving the camera along the wall shifts what is seen behind the glass", () => {
  const pane = panesOf(build(0.5))[0]!;
  // The same glass point, seen from two places 3 m apart on the street, 6 m from the wall.
  const a = lookAt(pane, 0, [pane.mid[0] - 1.5, 1.6, pane.mid[2] - 6], 0, 0);
  const b = lookAt(pane, 0, [pane.mid[0] + 1.5, 1.6, pane.mid[2] - 6], 0, 0);
  expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(0.5);
  // Stepping back from the wall (the eye stays as high) moves the hit down the back wall.
  const near = lookAt(pane, 0, [pane.mid[0], 1.6, pane.mid[2] - 3], 0, 0);
  const far = lookAt(pane, 0, [pane.mid[0], 1.6, pane.mid[2] - 12], 0, 0);
  expect(Math.abs(near.y - far.y)).toBeGreaterThan(0.2);
  // It stays inside the room.
  const room = roomOf(pane);
  for (const h of [a, b, near, far]) {
    expect(h.z).toBeGreaterThan(0);
    expect(Math.abs(h.x)).toBeLessThanOrEqual(room.widthUnits / 2 + 1e-6);
    expect(h.y).toBeGreaterThanOrEqual(-1e-6);
    expect(h.y).toBeLessThanOrEqual(room.heightUnits + 1e-6);
  }
});

test("the room sits on its pane: the same view of a pane gives the same room at any floor height", () => {
  // A window 0.9 m above its floor, with the floor at 0, 0.3, 1.5 and 4.2 m: the camera moves with the house.
  const pane = panesOf(build(0.5))[0]!;
  const views = [0, 0.3, 1.5, 4.2].map((lift) => {
    const hits = [-0.3, 0, 0.3].flatMap((s) =>
      [-0.6, 0, 0.6].map((y) => lookAt(pane, lift, [pane.mid[0] + 2, 1.6 + lift, pane.mid[2] - 5], s, y)),
    );
    return hits;
  });
  for (const v of views)
    v.forEach((h, i) => {
      for (const k of ["x", "y", "z"] as const) expect(h[k]).toBeCloseTo(views[0]![i]![k], 6);
    });
  // Across the whole pane the view never jumps: neighbouring samples land near each other (no storey edge cuts the glass).
  const hs = views[2]!;
  for (let i = 1; i < hs.length; i++)
    expect(Math.hypot(hs[i]!.x - hs[i - 1]!.x, hs[i]!.y - hs[i - 1]!.y)).toBeLessThan(6);
  // The room is bigger than the pane and stands its floor below the pane's lower edge.
  const r = roomOf(pane);
  expect(r.widthUnits).toBeGreaterThan(r.rect[2]);
  expect(r.rect[1] - r.rect[3] / 2).toBeCloseTo(pane.sill * ROOM_UNITS_PER_M, 6);
  expect(r.heightUnits).toBeGreaterThan(r.rect[1] + r.rect[3] / 2);
});

test("the glass reflects the sky more as the view turns along the wall, and the shader looks the sky up", () => {
  expect(skyShare(1)).toBeCloseTo(SKY_HEAD_ON, 6);
  expect(skyShare(0.2)).toBeGreaterThan(0.15);
  expect(skyShare(0)).toBeGreaterThan(skyShare(0.2));
  const { sh } = compile(false);
  expect(sh.fragmentShader).toContain("reflect(-eye,n)");
  expect(sh.fragmentShader).toContain("wgSky(ray,sun,high,low)");
  // The share the shader mixes in is the one `skyShare` gives.
  expect(sh.fragmentShader).toContain(`mix(inside,low*.3,${SKY_HEAD_ON.toFixed(5)})`);
});

test("the sky the glass reflects and the light in the rooms follow day and night", () => {
  const dir: [number, number, number] = [3, 4, 0];
  const day = windowSkyFor(false, dir);
  const night = windowSkyFor(true, dir, "#18233d");
  const bg = new THREE.Color("#18233d");
  // Night: no daylight in the rooms, lamps lit, a sky as dark as the scene's night background, not a daytime blue.
  expect(night.day).toBe(0);
  expect(night.glow).toBe(1);
  expect(night.low).toEqual([bg.r, bg.g, bg.b]);
  expect(Math.max(...night.high)).toBeLessThan(0.1);
  expect(Math.max(...day.low)).toBeGreaterThan(0.5);
  expect(day.day).toBe(1);
  expect(day.glow).toBe(0);
  // The sun's direction is unit length.
  for (const l of [day, night]) expect(Math.hypot(...l.towardSun)).toBeCloseTo(1, 9);
  expect(day.towardSun[0]).toBeCloseTo(0.6, 9);
  // Writing it reaches the uniforms the shader reads, every pane sharing them.
  setWindowSky(night);
  expect(windowSky.day.value).toBe(0);
  expect(windowSky.glow.value).toBe(1);
  expect(windowSky.low.value.toArray()).toEqual([bg.r, bg.g, bg.b]);
  setWindowSky(day);
  expect(windowSky.day.value).toBe(1);
  expect(windowSky.glow.value).toBe(0);
  const { sh } = compile(false);
  expect((sh.uniforms as Record<string, unknown>).uWgDay).toBe(windowSky.day);
  expect((sh.uniforms as Record<string, unknown>).uWgLow).toBe(windowSky.low);
});

test("the room is drawn per pixel from per-pane values: uniforms and shader code, no new geometry", () => {
  const { sh } = compile(false);
  expect(sh.fragmentShader).toContain("wgRoom(");
  // The pane's values are flat across its triangles, and a triangle with no pane (zero size) is never treated as glass.
  expect(sh.fragmentShader).toContain("flat varying vec4 vWgSize");
  expect(sh.fragmentShader).toContain("if (vWgSize.x > 0.0)");
  expect(sh.vertexShader).toContain("attribute vec4 aPaneSize");
  // Glass is no longer found by its colour.
  expect(sh.fragmentShader).not.toContain("wgIsGlass");
  expect(Object.keys(sh.uniforms)).toContain("uWgHigh");
  expect(sh.vertexShader).not.toMatch(/gl_VertexID/);
});

test("far windows on a phone keep today's glass; near ones and desktop ones get the room", () => {
  expect(ROOM_REACH_PHONE_M).toBeLessThan(ROOM_REACH_M);
  expect(glassLook(ROOM_REACH_PHONE_M + 1, true)).toBe("flat");
  expect(glassLook(ROOM_REACH_PHONE_M + 1, false)).toBe("room");
  expect(glassLook(5, true)).toBe("room");
  expect(glassLook(ROOM_REACH_M + 1, false)).toBe("flat");
  // The shader carries the same reach, and a phone has no furniture.
  const phone = compile(true).sh.fragmentShader;
  const full = compile(false).sh.fragmentShader;
  expect(phone).toContain(
    `smoothstep(${(ROOM_REACH_PHONE_M * 0.75).toFixed(1)}, ${ROOM_REACH_PHONE_M.toFixed(1)}`,
  );
  expect(full).toContain(`smoothstep(${(ROOM_REACH_M * 0.75).toFixed(1)}, ${ROOM_REACH_M.toFixed(1)}`);
  expect(phone).toContain("uWgDay, uWgGlow, vWgNight, true");
  expect(full).toContain("uWgDay, uWgGlow, vWgNight, false");
});

test("the glass ramp is still the one skyGlass draws, for the panes' vertex colours", () => {
  for (const t of [0, 0.5, 1]) {
    const [r, g, b] = skyGlass(t);
    expect(g / r).toBeGreaterThan(1.38);
    expect(b / r).toBeGreaterThan(1.9);
  }
});

test("some of a house's windows are lit at night, chosen by its key and the same on every visit", () => {
  const seeds = Array.from({ length: 62 }, (_, i) => i);
  const keys = Array.from({ length: 200 }, (_, i) => `house-${i}`);
  const share = (k: string) => seeds.filter((s) => windowLitAtNight(k, s)).length / seeds.length;
  // Across the town about the stated share is lit: some, never most, never none.
  const all = keys.reduce((n, k) => n + share(k), 0) / keys.length;
  expect(all).toBeGreaterThan(NIGHT_LIT_SHARE - 0.08);
  expect(all).toBeLessThan(NIGHT_LIT_SHARE + 0.08);
  // The key matters: two houses do not light the same windows, and one house asked twice answers alike.
  const pick = (k: string) => seeds.map((s) => windowLitAtNight(k, s)).join();
  expect(pick("house-1")).not.toBe(pick("house-2"));
  expect(pick("house-1")).toBe(pick("house-1"));
  // An empty key still answers (an undescribed key never throws).
  expect(typeof windowLitAtNight("", 3)).toBe("boolean");
});

test("each vertex says whether its pane is lit at night, by the house key, and a vertex with no pane says no", () => {
  const built = [build(0.5), build(0.5, 1), build(0.5, 2)] as const;
  const parts = built.map((x) =>
    x.drawn.map(() => ({ id: "w1", title: "window", how: "", estimated: false })),
  );
  const night = (key: string) => {
    const l = new HouseLevels(
      [{ owner: 1, key, built: [...built], parts: parts as never }],
      () => new THREE.MeshBasicMaterial(),
      false,
    );
    const geo = l.pickables().find((x) => x.mesh.geometry.getAttribute("aPaneNight"))!.mesh.geometry;
    const size = geo.getAttribute("aPaneSize");
    const lit = geo.getAttribute("aPaneNight");
    expect(lit.count).toBe(size.count);
    const out: number[] = [];
    for (let k = 0; k < size.count; k++) {
      if (size.getX(k) === 0) expect(lit.getX(k)).toBe(0);
      else {
        expect([0, 1]).toContain(lit.getX(k));
        out.push(lit.getX(k));
      }
    }
    return out;
  };
  // Some key lights this window and another does not: the attribute follows the key.
  const keys = Array.from({ length: 40 }, (_, i) => `k${i}`);
  const states = new Set(keys.map((k) => night(k).join()));
  expect(states.size).toBeGreaterThan(1);
});
