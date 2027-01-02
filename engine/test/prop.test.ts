import { expect, test } from "bun:test";
import * as THREE from "three";
import { pole, prop, turnOf } from "../src/recipes/prop";

// The arm of a pole is drawn along local +x; after the turn it must point along the heading.
const armDirection = (heading: number) => {
  const v = new THREE.Vector3(1, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), turnOf(heading, 7));
  return { east: v.x, north: -v.z };
};

test("a heading turns the arm to that bearing, square to a road running across it", () => {
  const south = armDirection(180);
  expect(south.east).toBeCloseTo(0);
  expect(south.north).toBeCloseTo(-1);
  const east = armDirection(90);
  expect(east.east).toBeCloseTo(1);
  expect(east.north).toBeCloseTo(0);
  // A road along the east-west line: the arm's dot product with the road direction is zero.
  expect(south.east * 1 + south.north * 0).toBeCloseTo(0);
});

test("without a heading the turn is the old stable pick from the id", () => {
  expect(turnOf(null, 365)).toBeCloseTo((5 * Math.PI) / 180);
});

const ctx = {
  frame: { toLocal: (lon: number, lat: number) => [lon, lat, 0] },
  settings: {},
  materials: {},
  hash: () => 7,
  lowPower: false,
  groundHeight: () => 0,
} as unknown as import("../src/recipes/types").RecipeContext;
const pt = (props: Record<string, unknown>) =>
  ({
    id: "p",
    geometry: { type: "Point", coordinates: [0, 0] },
    properties: { _id: "p", ...props },
  }) as never;

// Bounding box of everything drawn, in local east/north metres.
const spread = (b: { object: THREE.Object3D }) => new THREE.Box3().setFromObject(b.object);

test("a pole layer on prop reads the standard pole keys: a stated heading turns the arm", () => {
  const spec = { recipe: "prop", model: "kit:pole" } as never;
  const south = spread(prop.build([pt({ "pole.heading_deg": 180, "pole.arms": 1 })], spec, ctx));
  const east = spread(prop.build([pt({ "pole.heading_deg": 90, "pole.arms": 1 })], spec, ctx));
  // Facing south, the 1.6 m arm lies along north-south (z); facing east, along east-west (x).
  expect(south.max.z - south.min.z).toBeCloseTo(1.6, 1);
  expect(east.max.x - east.min.x).toBeCloseTo(1.6, 1);
  expect(east.max.y).toBeCloseTo(9, 1);
});

test("the pole recipe reads height, and a taller pole is taller", () => {
  const b = spread(pole.build([pt({ "pole.height_m": 12 })], { recipe: "pole" } as never, ctx));
  expect(b.max.y).toBeCloseTo(12, 1);
});

test("a transformer sits below the lowest of three arms", () => {
  const withT = spread(
    pole.build([pt({ "pole.arms": 3, "pole.transformer": true })], { recipe: "pole" } as never, ctx),
  );
  // Lowest arm spans y 6.9..7.0 on a 9 m pole; the transformer ends at its underside and reaches down.
  expect(withT.min.y).toBeCloseTo(0, 1);
  const parts = pole.build(
    [pt({ "pole.arms": 3, "pole.transformer": true })],
    { recipe: "pole" } as never,
    ctx,
  );
  const mesh = parts.object.children[0] as THREE.Mesh;
  const pos = mesh.geometry.attributes.position!;
  let clip = 0;
  for (let k = 0; k < pos.count; k++) {
    const r = Math.hypot(pos.getX(k), pos.getZ(k));
    if (Math.abs(r - 0.3) < 0.01 && pos.getY(k) > 7.0 + 1e-3) clip++;
  }
  expect(clip).toBe(0);
});

test("a lamp has a bracket joining it to the post", () => {
  const b = spread(pole.build([pt({ "pole.lamp": true, "pole.arms": 0 })], { recipe: "pole" } as never, ctx));
  expect(b.max.x).toBeGreaterThan(1);
});

test("a lamp bracket bridges post and head, clear of a transformer on a one-arm pole", () => {
  const built = pole.build(
    [pt({ "pole.lamp": true, "pole.transformer": true, "pole.heading_deg": 90 })],
    { recipe: "pole" } as never,
    ctx,
  );
  const pos = (built.object.children[0] as THREE.Mesh).geometry.attributes.position!;
  let bridge = 0;
  let rimTop = -Infinity;
  for (let k = 0; k < pos.count; k++) {
    const x = pos.getX(k);
    const y = pos.getY(k);
    if (y > 7.9 && y < 8.05 && x > 0.2 && x < 0.7) bridge++;
    if (Math.abs(Math.hypot(x, pos.getZ(k)) - 0.3) < 0.01) rimTop = Math.max(rimTop, y);
  }
  expect(bridge).toBeGreaterThan(0);
  expect(rimTop).toBeLessThan(7.94);
});

test("pole kind and material match regardless of case", () => {
  const b = pole.build([pt({ "pole.kind": "Street Light" })], { recipe: "pole" } as never, ctx);
  expect(b.object.children.length).toBe(1);
});

const KIT_SIZES: [string, number, number][] = [
  ["kit:hydrant", 0.75, 0.3],
  ["kit:mailbox", 1.2, 0.5],
  ["kit:street-sign", 2.8, 0.6],
  ["kit:stop-sign", 2.85, 0.75],
  ["kit:catch-basin", 0.15, 0.9],
];
const sizeOf = (model: string, props: Record<string, unknown> = {}) =>
  spread(prop.build([pt(props)], { recipe: "prop", model } as never, ctx)).getSize(new THREE.Vector3());

test("each street kit builds at its real height and footprint", () => {
  for (const [model, height, widest] of KIT_SIZES) {
    const s = sizeOf(model);
    expect(s.y).toBeCloseTo(height, 1);
    expect(Math.max(s.x, s.z)).toBeGreaterThanOrEqual(widest - 0.05);
    expect(Math.max(s.x, s.z)).toBeLessThan(1);
  }
});

// World-space vertices of everything a kit drew.
const vertices = (model: string, props: Record<string, unknown> = {}) => {
  const out: THREE.Vector3[] = [];
  const obj = prop.build([pt(props)], { recipe: "prop", model } as never, ctx).object;
  obj.updateMatrixWorld(true);
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const a = m.geometry.getAttribute("position");
    for (let i = 0; i < a.count; i++)
      out.push(new THREE.Vector3().fromBufferAttribute(a, i).applyMatrix4(m.matrixWorld));
  });
  return out;
};

test("a stop sign is 0.75 m across and its lower edge is 2.1 m up", () => {
  // Plate vertices only: the post is 0.03 m in radius, the plate sits beyond it on +x.
  const plate = vertices("kit:stop-sign", { "pole.heading_deg": 90 }).filter((v) => v.x > 0.035);
  expect(plate.length).toBeGreaterThan(0);
  expect(Math.min(...plate.map((v) => v.y))).toBeCloseTo(2.1, 2);
  expect(Math.max(...plate.map((v) => v.y))).toBeCloseTo(2.85, 2);
});

test("a stated height scales a kit from its default", () => {
  expect(sizeOf("kit:hydrant", { "pole.height_m": 1.5 }).y).toBeCloseTo(1.5, 1);
});

test("a heading turns each street kit's facing side to that bearing", () => {
  // The stop sign is thin along its facing axis: facing east it is thin in x, facing south thin in z.
  const east = sizeOf("kit:stop-sign", { "pole.heading_deg": 90 });
  const south = sizeOf("kit:stop-sign", { "pole.heading_deg": 180 });
  expect(east.x).toBeLessThan(0.2);
  expect(east.z).toBeGreaterThan(0.7);
  expect(south.z).toBeLessThan(0.2);
  expect(south.x).toBeGreaterThan(0.7);
});

test("each asymmetric kit keeps its facing feature on local +x, and heading turns it", () => {
  const xs = (model: string, props: Record<string, unknown> = {}) => vertices(model, props).map((v) => v.x);
  const zs = (model: string, props: Record<string, unknown> = {}) => vertices(model, props).map((v) => v.z);
  const east = { "pole.heading_deg": 90 };
  // Facing east, local +x is world +x; facing west it is -x; facing south it is +z.
  for (const model of ["kit:hydrant", "kit:mailbox"]) {
    expect(Math.max(...xs(model, east))).toBeGreaterThan(-Math.min(...xs(model, east)) + 0.01);
    expect(-Math.min(...xs(model, { "pole.heading_deg": 270 }))).toBeGreaterThan(
      Math.max(...xs(model, { "pole.heading_deg": 270 })) + 0.01,
    );
    expect(Math.max(...zs(model, { "pole.heading_deg": 180 }))).toBeGreaterThan(
      -Math.min(...zs(model, { "pole.heading_deg": 180 })) + 0.01,
    );
  }
  // The street sign's two blades turn with it.
  expect(Math.max(...xs("kit:street-sign", east))).toBeGreaterThan(0.25);
  // The catch basin's curb face sits on the -x edge; turned to face west the curb is on the east side.
  const curbFace = (props: Record<string, unknown>) =>
    vertices("kit:catch-basin", props).filter((v) => v.y > 0.1);
  expect(Math.max(...curbFace(east).map((v) => v.x))).toBeLessThan(-0.29);
  expect(Math.min(...curbFace({ "pole.heading_deg": 270 }).map((v) => v.x))).toBeGreaterThan(0.29);
  // A custom heading attribute key named by the layer turns a kit the same way.
  const custom = prop.build(
    [pt({ facing: 270 })],
    { recipe: "prop", model: "kit:hydrant", heading: "facing" } as never,
    ctx,
  );
  const cb = spread(custom);
  expect(-cb.min.x).toBeGreaterThan(cb.max.x + 0.05);
});

import type { ChunkFeature, ReleaseManifest } from "@opentown/contracts";
import { inspectFeature, wireNote } from "../src/inspect";
import { spanHeight, wirePart, wireTriangles } from "../src/recipes/prop";

test("a wire is eight segments of a three-sided tube, lowest in the middle by its sag", () => {
  const span = { from_h_m: 8, to_h_m: 8, sag_m: 0.8 };
  const tris = wireTriangles([0, 0], [40, 0], span, () => 0);
  expect(tris.length / 9).toBe(8 * 3 * 2);
  expect(spanHeight(8, 8, 0.8, 0.5)).toBeCloseTo(7.2, 9);
  const ys: number[] = [];
  for (let i = 1; i < tris.length; i += 3) ys.push(tris[i]!);
  expect(Math.min(...ys)).toBeCloseTo(7.2 - 0.02 / 1.5 / 2, 3);
});

test("a span follows each pole's own ground and stands square to its direction", () => {
  const span = { from_h_m: 8, to_h_m: 8, sag_m: 0 };
  const ground = (e: number) => (e > 0 ? -2 : 0);
  const ys: number[] = [];
  const tris = wireTriangles([0, 0], [40, 0], span, ground);
  for (let i = 1; i < tris.length; i += 3) ys.push(tris[i]!);
  expect(Math.min(...ys)).toBeGreaterThan(5.9);
  expect(Math.max(...ys)).toBeLessThan(8.1);
  for (const b of [
    [40, 0],
    [0, -40],
    [0, 40],
    [-40, 0],
  ] as [number, number][]) {
    const t = wireTriangles([0, 0], b, span, () => 0);
    for (let f = 0; f < t.length / 9; f++) {
      const p = (k: number) =>
        new THREE.Vector3(t[f * 9 + k * 3], t[f * 9 + k * 3 + 1], t[f * 9 + k * 3 + 2]);
      const n = p(1)
        .sub(p(0))
        .cross(p(2).sub(p(0)));
      const mid = p(0).add(p(1)).add(p(2)).divideScalar(3);
      const y0 = 8;
      const axis = new THREE.Vector3(mid.x, mid.y, mid.z);
      // Axis point nearest the triangle: along the span direction at the same distance, height from the parabola is flat here (sag 0).
      const d = new THREE.Vector3(b[0], 0, -b[1]).normalize();
      const along = axis.dot(d);
      const out = axis.sub(d.multiplyScalar(along)).setY(mid.y - y0);
      expect(n.dot(out)).toBeGreaterThan(0);
    }
  }
});

test("a wire says it is estimated, or seen", () => {
  expect(wireNote({})).toBeNull();
  expect(wireNote({ "wire.spans": ["estimated", "low"] })).toBe("Wires are estimated.");
  expect(wireNote({ "wire.spans": ["seen", "high"] })).toBe("Wires seen in a photo.");
  const e = ["estimated", "low"];
  expect(wireNote({ "wire.spans": ["seen", "high"] }, { a: e, b: e })).toBe("Wires are estimated.");
  expect(wireNote({ "wire.spans": ["seen", "high"] }, { a: e, b: ["seen", "high"] })).toBe(
    "Some wires are estimated, some seen in a photo.",
  );
});

import { WIRE_HIDE_M, wireDrawnWidthM, wireStrength } from "../src/recipes/prop";
import { WIRE_COLOR, WIRE_WIDTH_M, wireMaterial, wireWidthM } from "../src/render/wire";

const W = WIRE_WIDTH_M.power;

test("a wire is never drawn under one canvas pixel, and keeps its real size up close", () => {
  const px = (d: number) => (2 * d * Math.tan(Math.PI / 6)) / 1170;
  for (const d of [10, 60, 100, 150]) {
    expect(wireDrawnWidthM(W, d, 1170, 60)).toBeGreaterThanOrEqual(px(d) - 1e-12);
  }
  expect(wireDrawnWidthM(W, 10, 1170, 60)).toBeCloseTo(W, 10);
  expect(wireStrength(W, 10, 1170, 60)).toBe(1);
});

test("a wire thinner than a pixel fades steadily with distance and never gets stronger", () => {
  let last = 1;
  let fell = false;
  for (let d = 1; d <= WIRE_HIDE_M; d += 1) {
    const s = wireStrength(W, d, 1170, 60);
    expect(s).toBeLessThanOrEqual(last);
    if (s < 1) {
      expect(s).toBeLessThan(last);
      fell = true;
    }
    last = s;
  }
  expect(fell).toBe(true);
  expect(wireStrength(W, 150, 1170, 60)).toBeLessThan(0.5);
});

test("each wire vertex carries a radial of its wire's radius, matching its position", () => {
  const span = { from_h_m: 8, to_h_m: 8, sag_m: 0 };
  const edges: number[] = [];
  const tris = wireTriangles([0, 0], [40, 0], span, () => 0, 0, edges);
  expect(edges.length).toBe(tris.length);
  for (let i = 0; i < tris.length; i += 3) {
    expect(Math.hypot(edges[i]!, edges[i + 1]!, edges[i + 2]!)).toBeCloseTo(W / 1.5, 9);
    // Stepping back along the radial lands on the centreline height.
    expect(tris[i + 1]! - edges[i + 1]!).toBeCloseTo(8, 6);
  }
});

test("each kind of wire is drawn at its own width, in dark gray", () => {
  const kinds = [
    ["primary", 0.02],
    ["secondary", 0.02],
    ["neutral", 0.02],
    ["guy", 0.02],
    ["service_drop", 0.02],
    ["communication", 0.04],
    [undefined, 0.02],
  ] as const;
  for (const [kind, width] of kinds) expect(wireWidthM(kind)).toBe(width);
  // The tube built for each kind is as thick as stated, in the mesh's own vertices: a level wire's lowest point is
  // its radius (half the thinnest view) below the centreline.
  for (const [kind, width] of kinds) {
    if (!kind) continue;
    const edges: number[] = [];
    const tris = wireTriangles(
      [0, 0],
      [40, 0],
      { from_h_m: 8, to_h_m: 8, sag_m: 0, kind },
      () => 0,
      0,
      edges,
    );
    expect(Math.hypot(edges[0]!, edges[1]!, edges[2]!) * 1.5).toBeCloseTo(width, 9);
    const ys = tris.filter((_, i) => i % 3 === 1);
    expect(Math.min(...ys)).toBeCloseTo(8 - width / 1.5 / 2, 9);
  }
  // The material's own colour is a dark gray, not black.
  const c = wireMaterial().color;
  expect(c.getHex()).toBe(new THREE.Color(WIRE_COLOR).getHex());
  expect(Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)).toBeLessThan(0.05);
  expect(c.r).toBeGreaterThan(0.05);
  expect(c.r).toBeLessThan(0.3);
});

// Which kit a pole is drawn with, and what its hardware says (CAD-3354).
const drawn = (props: Record<string, unknown>) => {
  const b = pole.build([pt(props)], { recipe: "pole" } as never, ctx);
  const tris = b.object.children.reduce(
    (n, c) => n + (c as THREE.Mesh).geometry.attributes.position!.count / 3,
    0,
  );
  return { box: spread(b), tris };
};

test("a utility pole with a street light is the wooden utility kit with a lamp, and hardware follows what is stated", () => {
  const kind = "Utility Pole with Street Light";
  const plain = drawn({ "pole.kind": kind, "pole.arms": 1 });
  // The utility kit is 9 m with a crossarm on both sides of the post; the lamp post is 8 m with its arm on one side.
  expect(plain.box.max.y).toBeCloseTo(9, 1);
  expect(plain.box.min.x).toBeLessThan(-0.7);
  // A lamp reaches out past the arm (0.8 m) with no `pole.lamp` stated.
  expect(plain.box.max.x).toBeGreaterThan(1);
  expect(drawn({ "pole.kind": kind, "pole.arms": 1, "pole.lamp": false }).box.max.x).toBeLessThan(0.9);
  // A stated transformer and stated arms are drawn.
  expect(drawn({ "pole.kind": kind, "pole.arms": 1, "pole.transformer": true }).tris).toBeGreaterThan(
    plain.tris,
  );
  expect(drawn({ "pole.kind": kind, "pole.arms": 3 }).tris).toBeGreaterThan(plain.tris);
  // A stated `pole.utility` wins over the kind in both directions.
  expect(drawn({ "pole.kind": "Street Light", "pole.utility": true, "pole.arms": 1 }).box.max.y).toBeCloseTo(
    9,
    1,
  );
  expect(drawn({ "pole.kind": kind, "pole.utility": false }).box.max.y).toBeCloseTo(8, 1);
});

test("a light pole and a street light stay lamp posts", () => {
  for (const kind of ["Light Pole", "Street Light"]) {
    const b = drawn({ "pole.kind": kind });
    expect(b.box.max.y).toBeCloseTo(8, 1);
    expect(b.box.min.x).toBeGreaterThan(-0.2);
  }
});

test("a tap on each wire answers for that wire: one seen, one estimated", () => {
  const span = { to: [30, 0], from_h_m: 8, to_h_m: 8, sag_m: 0.5, n: 1 };
  const seenKey = "pole:b:communication";
  const guessKey = "pole:b:primary";
  const built = pole.build(
    [
      pt({
        "wire.spans": {
          [guessKey]: { ...span, kind: "primary" },
          [seenKey]: { ...span, kind: "communication" },
        },
        _p: { "wire.spans": ["estimated", "low", null] },
        _pe: {
          "wire.spans": {
            [guessKey]: ["estimated", "low", null],
            [seenKey]: ["seen", "high", "v", "2026-01-01"],
          },
        },
      }),
    ],
    { recipe: "pole" } as never,
    ctx,
  );
  const wires = built.pickables[0]!;
  const last = wires.mesh.geometry.attributes.position!.count / 3 - 1;
  const first = wires.part!(0)!;
  const second = wires.part!(last)!;
  expect(first).toEqual({ id: guessKey, title: "High-voltage line", how: "Estimated", estimated: true });
  expect(second).toEqual({
    id: seenKey,
    title: "Cable or phone line",
    how: "Seen in a photo",
    estimated: false,
  });
  // A span with no entry of its own follows the key's lead.
  expect(wirePart("x", "guy", ["seen", "high"]).how).toBe("Seen in a photo");
  expect(wirePart("x", "guy", ["estimated", "low"]).how).toBe("Estimated");
});

test("the panel says a pole's crossarm and lamp are estimated when not stated, and a stated one names its source", () => {
  const manifest = {
    attribution: [],
    attributes: {
      "pole.arms": { label: "Pole arms" },
      "pole.lamp": { label: "Pole lamp" },
      "pole.transformer": { label: "Pole transformer" },
    },
    settings: {},
    frame: { origin: { lon: 0, lat: 0, h_m: 0 } },
  } as unknown as ReleaseManifest;
  const layer = {
    key: "poles",
    title: "Poles",
    render: { recipe: "pole", model: "kit:pole" },
    inspect: { title: "{pole.kind}", rows: ["pole.arms", "pole.lamp", "pole.transformer"] },
  };
  const feature = (extra: object, prov: object = {}) =>
    ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [0, 0] },
      properties: {
        _id: "p1",
        _kind: "pole",
        "pole.kind": "Utility Pole with Street Light",
        _p: prov,
        ...extra,
      },
    }) as unknown as ChunkFeature;
  const bare = inspectFeature(manifest, layer as never, feature({}));
  expect(bare.rows).toEqual([]);
  expect(bare.notes).toContain("Crossarm is estimated: one is drawn.");
  expect(bare.notes).toContain("Lamp is estimated from the pole's kind.");
  const stated = inspectFeature(
    manifest,
    layer as never,
    feature(
      { "pole.arms": 2, "pole.lamp": true, "pole.transformer": true },
      {
        "pole.arms": ["seen", "high", null, "2026-01-01"],
        "pole.lamp": ["seen", "high", null, "2026-01-01"],
        "pole.transformer": ["seen", "high", null, "2026-01-01"],
      },
    ),
  );
  expect(stated.rows.map((r) => [r.key, r.provenance, r.estimated])).toEqual([
    ["pole.arms", "Seen on site, 1 Jan 2026", false],
    ["pole.lamp", "Seen on site, 1 Jan 2026", false],
    ["pole.transformer", "Seen on site, 1 Jan 2026", false],
  ]);
  expect(stated.notes.some((n) => n.includes("estimated"))).toBe(false);
  // A lamp post has no crossarm to estimate.
  const lamp = inspectFeature(manifest, layer as never, feature({ "pole.kind": "Street Light" }));
  expect(lamp.notes.some((n) => n.startsWith("Crossarm"))).toBe(false);
});

// The night view lights a lamp only where the records have a lamp post: the group lists the heads it drew.
const headsOf = (props: Record<string, unknown>, model = "kit:pole") =>
  (
    pole.build([pt(props)], { recipe: "pole", model } as never, ctx).object.userData
      .lampHeads as THREE.Vector3[]
  ).map((v) => v.toArray().map((n) => Math.round(n * 100) / 100));

test("a stated lamp lists one head under the lamp it draws, turned with the arm", () => {
  // Heading 90 turns the arm east; the head hangs 0.9 m along it and 1.1 m under the 9 m top.
  expect(headsOf({ "pole.lamp": true, "pole.heading_deg": 90, "pole.height_m": 9 })).toEqual([[0.9, 7.9, 0]]);
  expect(headsOf({ "pole.lamp": true, "pole.heading_deg": 180, "pole.height_m": 9 })).toEqual([
    [0, 7.9, 0.9],
  ]);
});

test("no lamp is listed for a pole the records give no lamp, or whose lamp is stated off", () => {
  expect(headsOf({ "pole.arms": 1 })).toEqual([]);
  expect(headsOf({ "pole.lamp": false, "pole.utility": true })).toEqual([]);
  expect(headsOf({})).toEqual([]);
  expect(headsOf({ "pole.kind": "street light", "pole.lamp": false })).toEqual([]);
});

test("a light pole lists its head, and a prop that is no pole lists none even when it says lamp", () => {
  // The 8 m light pole's head hangs 1.3 m along its arm and 0.42 m under the top.
  expect(headsOf({ "pole.kind": "street light", "pole.heading_deg": 90 })).toEqual([[1.3, 7.58, 0]]);
  expect(headsOf({ "pole.lamp": true }, "kit:bench")).toEqual([]);
});
