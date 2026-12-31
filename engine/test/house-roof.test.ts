import { expect, test } from "bun:test";
import type { House } from "@opentown/contracts";
import { buildHouse } from "../src/house/build";
import type { V2 } from "../src/house/frame";
import { roofModel, roofOverride } from "../src/house/roof";
import { buildingSolid } from "../src/recipes/building-form";

// A detached house in an invented town: 12 by 8 m, front on the north (bearing 0), eave 5 m, top 8 m,
// ridge along the front (east to west, bearing 90). First floor 0.5 m.
const RING: V2[] = [
  [0, 0],
  [12, 0],
  [12, 8],
  [0, 8],
];
const L_RING: V2[] = [
  [0, 0],
  [10, 0],
  [10, 5],
  [5, 5],
  [5, 8],
  [0, 8],
];
const p = ["seen", "high", null, "own"] as const;
const frames = { a: { u0_m: 0, width_m: 12, first_floor_m: 0.5 } };
const house = (parts: unknown[]): House =>
  ({
    v: 1,
    homes: [{ home: "a", plan: null, mirror: false, fit: null, exposed: ["front", "right", "back", "left"] }],
    parts: parts.map((part) => ({ part, p, home: "a" })),
    issues: [],
  }) as unknown as House;
const build = (
  parts: unknown[],
  over: { ring?: V2[]; form?: "gable" | "hip" | "flat"; ridge_bearing_deg?: number } = {},
) =>
  buildHouse({
    ring: over.ring ?? RING,
    bearing_deg: 0,
    frames,
    wall_height_m: 5,
    top_m: 8,
    roof: { form: over.form ?? "gable", ridge_bearing_deg: over.ridge_bearing_deg ?? 90 },
    house: house(parts),
  })!;
const verts = (b: { mesh: { pos: number[] } }) => {
  const out: [number, number, number][] = [];
  for (let i = 0; i < b.mesh.pos.length; i += 3)
    out.push([b.mesh.pos[i]!, b.mesh.pos[i + 1]!, -b.mesh.pos[i + 2]!]);
  return out;
};
const maxY = (b: { mesh: { pos: number[] } }) => Math.max(...verts(b).map((v) => v[1]));

const crossGable = (h: number) => ({
  kind: "cross_gable",
  id: "front.cg",
  side: "front",
  u: 4,
  v: 4.5,
  w: 4,
  h,
  depth_m: 1,
  ridge: "across",
});

test("a cross gable's ridge ends on the main roof, with no gap", () => {
  const built = build([crossGable(2)]);
  expect(built.issues).toEqual([]);
  // face 2 + gable end 1 + two cheeks of 2 + two roof planes of 2.
  expect(built.mesh.size).toBe(11);
  const model = roofModel(RING, "gable", 5, 8, 90);
  const ridge = verts(built).filter((v) => Math.abs(v[1] - 7) < 1e-9);
  expect(ridge.length).toBeGreaterThan(0);
  // The innermost ridge point lies on the main roof surface: 7 m is reached 2.667 m in from the eave.
  const inner = ridge.reduce((a, b) => (b[2] < a[2] ? b : a));
  expect(inner[2]).toBeCloseTo(8 - 2 / 0.75, 3);
  expect(model.height([inner[0], inner[2]])).toBeCloseTo(7, 3);
  // Its eave line ends on the roof too (eave height is the roof's at the wall).
  for (const v of verts(built)) {
    if (Math.abs(v[1] - 5) < 1e-9 && v[2] < 8 - 1e-6) expect(model.height([v[0], v[2]])).toBeCloseTo(5, 3);
  }
});

test("a cross gable taller than the measured top is held to it and meets the main ridge", () => {
  const built = build([crossGable(10)]);
  expect(maxY(built)).toBeLessThanOrEqual(8 + 1e-9);
  const inner = verts(built)
    .filter((v) => Math.abs(v[1] - 8) < 1e-9)
    .reduce((a, b) => (b[2] < a[2] ? b : a));
  expect(inner[2]).toBeCloseTo(4, 3);
});

test("a cross gable on a flat roof is refused and listed", () => {
  const built = build([crossGable(2)], { form: "flat" });
  expect(built.issues.map((i) => i.code)).toEqual(["cross_gable_flat_roof"]);
  expect(built.mesh.size).toBe(0);
});

test("a dormer stands where the roof reaches its sill and runs back into the roof", () => {
  const dormer = { kind: "dormer", id: "front.d", side: "front", u: 5, v: 5.5, w: 2, h: 1, form: "gable" };
  const built = build([dormer]);
  expect(built.issues).toEqual([]);
  // face 2 + gable end 1 + a notch beside each cheek + two roof planes of 2.
  expect(built.mesh.size).toBe(9);
  expect(maxY(built)).toBeLessThanOrEqual(8 + 1e-9);
  const model = roofModel(RING, "gable", 5, 8, 90);
  const face = verts(built).filter((v) => Math.abs(v[1] - 6) < 1e-9);
  for (const v of face) expect(model.height([v[0], v[2]])).toBeCloseTo(6, 3);
  const shed = build([{ ...dormer, id: "front.s", form: "shed" }]);
  expect(shed.issues).toEqual([]);
  expect(shed.mesh.size).toBe(6);
  expect(maxY(shed)).toBeLessThanOrEqual(8 + 1e-9);
});

test("a chimney rises its stated height above the ridge", () => {
  const chimney = {
    kind: "chimney",
    id: "left.c",
    side: "left",
    u: 3,
    v: 0,
    w: 0.6,
    h: 1.2,
    material: "brick",
  };
  const built = build([chimney]);
  expect(built.issues).toEqual([]);
  expect(built.mesh.size).toBe(10);
  expect(maxY(built)).toBeCloseTo(8 + 1.2, 9);
});

test("corner boards follow every outside corner of the footprint", () => {
  const boards = (["front", "right", "back", "left"] as const).map((side) => ({
    kind: "trim",
    id: `${side}.corners`,
    side,
    element: "corner_boards",
  }));
  const built = build(boards, { ring: L_RING });
  expect(built.issues).toEqual([]);
  // Five outside corners, a board on each of the two walls that meet there; the sixth corner is inside.
  expect(built.mesh.size).toBe(5 * 2 * 2);
  const corners: V2[] = [
    [0, 0],
    [10, 0],
    [10, 5],
    [5, 8],
    [0, 8],
  ];
  const v = verts(built);
  for (const c of corners) {
    const near = new Set<number>();
    for (let q = 0; q + 5 < v.length; q += 6) {
      const quad = v.slice(q, q + 6);
      const cx = quad.reduce((s, x) => s + x[0], 0) / 6;
      const cz = quad.reduce((s, x) => s + x[2], 0) / 6;
      if (Math.hypot(cx - c[0], cz - c[1]) < 0.1) near.add(q);
    }
    expect(near.size).toBe(2);
  }
  expect(Math.max(...v.map((x) => x[1]))).toBeCloseTo(5, 9);
});

test("an overhang carries the roof planes past the walls and stays under the top", () => {
  const roof = { kind: "roof", id: "roof", form: "gable", ridge: "along", overhang_m: 0.5 };
  const built = build([roof]);
  expect(built.issues).toEqual([]);
  // Two eave edges of one piece, two rake edges of two pieces (split at the ridge), and a mitered quad at each of the four corners.
  expect(built.mesh.size).toBe((2 + 4) * 2 + 4 * 2);
  expect(maxY(built)).toBeLessThanOrEqual(8 + 1e-9);
  // Eaves drop along the slope: 0.5 m out at 0.75 per metre.
  expect(Math.min(...verts(built).map((x) => x[1]))).toBeCloseTo(5 - 0.5 * 0.75, 9);
});

test("gable boards, vents and edge boards stay under the top", () => {
  const parts = [
    { kind: "gable", id: "left.g", side: "left", u: 2, v: 4.5, w: 4, h: 9, returns: true, vent: true },
    { kind: "vent", id: "left.v", side: "left", u: 1, v: 1, w: 0.4, h: 0.4 },
    { kind: "trim", id: "left.rake", side: "left", element: "rake" },
    { kind: "trim", id: "front.fascia", side: "front", element: "fascia" },
  ];
  const built = build(parts);
  expect(built.issues).toEqual([]);
  expect(maxY(built)).toBeLessThanOrEqual(8 + 1e-9);
  expect(built.mesh.size).toBeGreaterThan(0);
});

test("a house with no roof part builds as before", () => {
  const win = {
    kind: "window",
    id: "w",
    side: "front",
    u: 1,
    v: 0.9,
    w: 1,
    h: 1.3,
    type: "double_hung",
    units: 1,
    trim: true,
    sill: true,
    shutters: false,
    finish: "trim",
  };
  const bare = buildHouse({ ring: RING, bearing_deg: 0, frames, wall_height_m: 5, house: house([win]) })!;
  const withRoof = build([win]);
  expect(withRoof.mesh.pos).toEqual(bare.mesh.pos);
  expect(withRoof.mesh.size).toBe(56);
  expect(roofOverride(house([win]), 0)).toBeNull();
});

test("a roof part sets the form and the ridge, along or across the front", () => {
  const roof = (ridge: "along" | "across") =>
    house([{ kind: "roof", id: "roof", form: "hip", ridge, overhang_m: 0.3 }]);
  expect(roofOverride(roof("along"), 0)).toMatchObject({ form: "hip", ridge_bearing_deg: 90 });
  expect(roofOverride(roof("across"), 0)).toMatchObject({ form: "hip", ridge_bearing_deg: 0 });
  expect(roofOverride(roof("across"), 180)).toMatchObject({ ridge_bearing_deg: 0 });
  expect(roofOverride(house([{ kind: "roof", id: "r", form: "mansard" }]), 0)).toBeNull();
  const odd = build([{ kind: "roof", id: "r", form: "mansard" }]);
  expect(odd.issues.map((i) => i.code)).toEqual(["roof_form"]);
});

test("the same house builds the same twice", () => {
  const parts = [
    crossGable(2),
    { kind: "chimney", id: "left.c", side: "left", u: 3, v: 0, w: 0.6, h: 1.2 },
    { kind: "roof", id: "roof", form: "gable", ridge: "along", overhang_m: 0.4 },
    { kind: "trim", id: "front.cb", side: "front", element: "corner_boards" },
  ];
  const [one, two] = [build(parts), build(parts)];
  expect(one.mesh.pos).toEqual(two.mesh.pos);
  expect(one.mesh.col).toEqual(two.mesh.col);
  expect(one.mesh.size).toBe(11 + 10 + 12 + 2 * 2 + 4 * 2);
});

test("a cross gable meets the main ridge when the half-width is not a multiple of the search step", () => {
  const ring: V2[] = [
    [0, 0],
    [12, 0],
    [12, 8.04],
    [0, 8.04],
  ];
  const built = build([crossGable(10)], { ring });
  expect(built.issues).toEqual([]);
  expect(maxY(built)).toBeLessThanOrEqual(8 + 1e-9);
  expect(built.mesh.size).toBe(11);
});

test("a vent is held under the measured top", () => {
  const vent = { kind: "vent", id: "front.v", side: "front", u: 5, v: 7.2, w: 0.4, h: 0.6 };
  const built = build([vent]);
  expect(maxY(built)).toBeLessThanOrEqual(8 + 1e-9);
  const high = build([{ ...vent, v: 9 }]);
  expect(high.issues.map((i) => i.code)).toEqual(["vent_over_top"]);
});

test("an overhang fills every convex corner", () => {
  const built = build([{ kind: "roof", id: "roof", form: "gable", ridge: "along", overhang_m: 0.5 }]);
  for (const x of [-0.5, 12.5])
    for (const n of [-0.5, 8.5])
      expect(verts(built).some((v) => Math.abs(v[0] - x) < 1e-9 && Math.abs(v[2] - n) < 1e-9)).toBe(true);
});

test("a shed dormer on a hip roof is refused when a cheek would float", () => {
  const shed = { kind: "dormer", id: "front.s", side: "front", u: 2, v: 5.5, w: 4, h: 1, form: "shed" };
  const built = build([shed], { form: "hip" });
  expect(built.issues.map((i) => i.code)).toEqual(["dormer_no_roof"]);
  expect(built.mesh.size).toBe(0);
});

test("a hip roof's corner triangles follow the hip crease", () => {
  const built = build([{ kind: "roof", id: "roof", form: "hip", ridge: "along", overhang_m: 0.5 }], {
    form: "hip",
  });
  const vs = verts(built);
  const near = (v: [number, number, number], x: number, z: number) =>
    Math.abs(v[0] - x) < 1e-9 && Math.abs(v[2] - z) < 1e-9;
  for (const [cx, cz, sx, sz] of [
    [0, 0, -1, -1],
    [12, 0, 1, -1],
    [12, 8, 1, 1],
    [0, 8, -1, 1],
  ] as const) {
    let creased = false;
    for (let i = 0; i + 2 < vs.length; i += 3) {
      const tri = vs.slice(i, i + 3);
      if (tri.some((v) => near(v, cx, cz)) && tri.some((v) => near(v, cx + sx * 0.5, cz + sz * 0.5)))
        creased = true;
    }
    expect(creased).toBe(true);
  }
});

test("a hip roof with the ridge on the shorter axis is pitched in the shell and the model alike", () => {
  const ring: V2[] = [
    [0, 0],
    [8, 0],
    [8, 12],
    [0, 12],
  ];
  const solid = buildingSolid({ ring, eave_m: 5, top_m: 8, roof: "hip", ridge_bearing_deg: 90 });
  expect(solid.fellBack).toBeUndefined();
  // The ridge runs east-west, the 8 m axis, so the end planes are the steeper ones.
  const model = roofModel(ring, "hip", 5, 8, 90);
  expect(model.pitched).toBe(true);
  expect(model.height([4, 6])).toBeCloseTo(8, 6);
  expect(model.height([4, 0])).toBeCloseTo(5, 6);
  expect(model.height([0, 6])).toBeCloseTo(5, 6);
  // Walking in along the middle of the 8 m side meets the peak.
  expect(model.breaks([4, 0], [4, 12])).toEqual([expect.closeTo(0.5, 6)]);
  expect(model.breaks([0, 6], [8, 6])).toEqual([expect.closeTo(0.5, 6)]);
});

test("a gable dormer is refused where the roof leaves no room for its face", () => {
  const shed = build([{ kind: "dormer", id: "d", side: "front", u: 6, v: 1, w: 2, h: 1.5, form: "gable" }], {
    form: "gable",
  });
  expect(shed.issues.every((i) => i.code.startsWith("dormer_"))).toBe(true);
});

test("a fascia on a hip roof with the ridge on the shorter axis follows the eave, not the steeper end plane", () => {
  const ring: V2[] = [
    [0, 0],
    [8, 0],
    [8, 12],
    [0, 12],
  ];
  const make = (extra: unknown[]) =>
    buildHouse({
      ring,
      bearing_deg: 0,
      frames: { a: { u0_m: 0, width_m: 8, first_floor_m: 0.5 } },
      wall_height_m: 5,
      top_m: 8,
      roof: { form: "hip", ridge_bearing_deg: 90 },
      house: house([{ kind: "roof", id: "r", form: "hip", ridge: "along", overhang_m: 0.5 }, ...extra]),
    })!;
  const base = make([]);
  const built = make([{ kind: "trim", id: "front.fascia", side: "front", element: "fascia" }]);
  expect(built.issues).toEqual([]);
  // Only the fascia's own vertices: the 8 m front overhang's eave is at 5 - 0.5 * 0.5 = 4.75 m, so the
  // board's top runs at 4.75 across the wall and drops to the end plane (4.625) at the mitered tips.
  const own = verts(built).slice(verts(base).length);
  expect(own.length).toBeGreaterThan(0);
  expect(Math.max(...own.map((v) => v[1]))).toBeCloseTo(4.75, 6);
  expect(own.filter((v) => Math.abs(v[1] - 4.75) < 1e-6).length).toBeGreaterThanOrEqual(4);
});

test("a roof part's side does not hide it on a party wall", () => {
  const h = house([{ kind: "roof", id: "r", form: "gable", ridge: "along", overhang_m: 0.5, side: "left" }]);
  h.homes[0]!.exposed = ["front", "right", "back"];
  const built = buildHouse({
    ring: RING,
    bearing_deg: 0,
    frames,
    wall_height_m: 5,
    top_m: 8,
    roof: { form: "gable", ridge_bearing_deg: 90 },
    house: h,
  })!;
  expect(built.issues.some((i) => i.code === "part_on_party_wall")).toBe(false);
});

// The overhang and the edge boards sit on the roof planes at every crease, on an L-shaped footprint.
const sampleTriangles = (b: { mesh: { pos: number[] } }) => {
  const v = verts(b);
  const out: [number, number, number][] = [];
  for (let i = 0; i + 2 < v.length; i += 3) {
    for (let a = 0; a <= 8; a++)
      for (let c = 0; a + c <= 8; c++) {
        const [wa, wc] = [a / 8, c / 8];
        const wb = 1 - wa - wc;
        const [A, B, C] = [v[i]!, v[i + 1]!, v[i + 2]!];
        out.push([0, 1, 2].map((k) => wa * A[k]! + wb * B[k]! + wc * C[k]!) as [number, number, number]);
      }
  }
  return out;
};

for (const form of ["hip", "gable"] as const)
  for (const ridge_bearing_deg of [90, 0])
    test(`on an L-shaped ${form} roof, ridge ${ridge_bearing_deg}, the overhang and fascia meet the roof planes`, () => {
      const model = roofModel(L_RING, form, 5, 8, ridge_bearing_deg);
      const H = (x: number, z: number) => Math.min(8, model.height([x, z]));
      const roof = { kind: "roof", id: "roof", form, ridge: "along", overhang_m: 0.5 };
      const overhang = build([roof], { ring: L_RING, form, ridge_bearing_deg });
      expect(overhang.issues).toEqual([]);
      // The first-slope check at the crease x = 7 (inner) and x = 7.5 (outer) of the recessed front edge.
      for (const [x, y, z] of sampleTriangles(overhang)) expect(Math.abs(y - H(x, z))).toBeLessThan(1e-6);

      const boards = (["front", "right", "back", "left"] as const).flatMap((side) =>
        (["fascia", "rake"] as const).map((element) => ({
          kind: "trim",
          id: `${side}.${element}`,
          side,
          element,
        })),
      );
      const trimmed = build([roof, ...boards], { ring: L_RING, form, ridge_bearing_deg });
      expect(trimmed.issues).toEqual([]);
      const shifts: V2[] = [
        [0, 0.02],
        [0, -0.02],
        [0.02, 0],
        [-0.02, 0],
      ];
      for (const [x, y, z] of verts(trimmed)) {
        const ok = shifts.some(([dx, dz]) => {
          const h = H(x - dx, z - dz);
          return Math.abs(y - h) < 1e-6 || Math.abs(y + 0.18 - h) < 1e-6;
        });
        expect(ok).toBe(true);
      }
      expect(maxY(trimmed)).toBeLessThanOrEqual(8 + 1e-9);
    });

test("breaks lists the creases a hip roof splits an edge at, once each", () => {
  const model = roofModel(L_RING, "hip", 5, 8, 90);
  // The recessed front edge [10, 5] -> [5, 5] crosses the hip crease at x = 7; its outer line at x = 7.5.
  expect(model.breaks([10, 5], [5, 5]).map((f) => 10 - 5 * f)).toEqual([expect.closeTo(7, 6)]);
  expect(model.breaks([10, 5.5], [5, 5.5]).map((f) => 10 - 5 * f)).toEqual([expect.closeTo(7.5, 6)]);
  expect(roofModel(L_RING, "flat", 5, 8, 90).breaks([0, 0], [10, 0])).toEqual([]);
});

test("every triangle carries a tag, with a roof overhang, a cross gable and a dormer", () => {
  const dormer = { kind: "dormer", id: "front.d", side: "front", u: 1, v: 5.5, w: 2, h: 1, form: "gable" };
  for (const form of ["gable", "hip"] as const) {
    const roof = { kind: "roof", id: "roof", form, ridge: "along", overhang_m: 0.5 };
    const built = build([roof, crossGable(2), dormer], { form });
    expect(built.mesh.tags.length).toBe(built.mesh.size);
  }
  const ell = build([{ kind: "roof", id: "roof", form: "hip", ridge: "along", overhang_m: 0.5 }], {
    ring: L_RING,
    form: "hip",
  });
  expect(ell.mesh.tags.length).toBe(ell.mesh.size);
});

test("an overhang strip follows a ridge that lies between the wall and its outer line", () => {
  const ring: V2[] = [
    [0, 0],
    [10, 0],
    [10, 3.8],
    [5, 3.8],
    [5, 8],
    [0, 8],
  ];
  const model = roofModel(ring, "gable", 5, 8, 90);
  const H = (x: number, z: number) => Math.min(8, model.height([x, z]));
  const built = build([{ kind: "roof", id: "roof", form: "gable", ridge: "along", overhang_m: 0.5 }], {
    ring,
    form: "gable",
    ridge_bearing_deg: 90,
  });
  for (const [x, y, z] of sampleTriangles(built)) expect(Math.abs(y - H(x, z))).toBeLessThan(1e-6);
});

test("trim boards on the L-shaped hip roof follow the roof along their edges", () => {
  const model = roofModel(L_RING, "hip", 5, 8, 90);
  const H = (x: number, z: number) => Math.min(8, model.height([x, z]));
  const roof = { kind: "roof", id: "roof", form: "hip", ridge: "along", overhang_m: 0.5 };
  const overhang = build([roof], { ring: L_RING, form: "hip" });
  const board = { kind: "trim", id: "front.fascia", side: "front", element: "fascia" };
  const trimmed = build([roof, board], { ring: L_RING, form: "hip" });
  const v = verts(trimmed).slice(verts(overhang).length);
  expect(v.length).toBeGreaterThan(0);
  const shifts: V2[] = [
    [0, 0.02],
    [0, -0.02],
    [0.02, 0],
    [-0.02, 0],
  ];
  for (let i = 0; i + 2 < v.length; i += 3)
    for (let a = 0; a <= 8; a++)
      for (let c = 0; a + c <= 8; c++) {
        const w = [a / 8, c / 8, 1 - a / 8 - c / 8];
        const p = [0, 1, 2].map((k) => w[0]! * v[i]![k]! + w[1]! * v[i + 1]![k]! + w[2]! * v[i + 2]![k]!);
        const ok = shifts.some(([dx, dz]) => {
          const h = H(p[0]! - dx, p[2]! - dz);
          return p[1]! <= h + 1e-6;
        });
        expect(ok).toBe(true);
      }
});

const REVIEW_RING: V2[] = [
  [0, 0],
  [10, 0],
  [10, 3.8],
  [5, 3.8],
  [5, 8],
  [0, 8],
];
const RECT_RING: V2[] = [
  [0, 0],
  [8, 0],
  [8, 12],
  [0, 12],
];

for (const [name, ring] of [
  ["rectangular", RECT_RING],
  ["L-shaped", L_RING],
  ["recessed L-shaped", REVIEW_RING],
] as const)
  for (const form of ["hip", "gable"] as const)
    for (const ridge_bearing_deg of [90, 0])
      test(`every overhang triangle is on the roof surface: ${name} ring, ${form}, ridge ${ridge_bearing_deg}`, () => {
        const model = roofModel(ring, form, 5, 8, ridge_bearing_deg);
        const H = (x: number, z: number) => Math.min(8, model.height([x, z]));
        const roof = { kind: "roof", id: "roof", form, ridge: "along", overhang_m: 0.5 };
        const built = build([roof], { ring, form, ridge_bearing_deg });
        expect(built.issues).toEqual([]);
        expect(verts(built).length).toBeGreaterThan(0);
        for (const [x, y, z] of sampleTriangles(built)) expect(Math.abs(y - H(x, z))).toBeLessThan(1e-6);
      });

for (const [name, ring] of [
  ["L-shaped", L_RING],
  ["recessed L-shaped", REVIEW_RING],
] as const)
  for (const form of ["hip", "gable"] as const)
    for (const ridge_bearing_deg of [90, 0])
      test(`the top edge of every fascia and rake board follows the roof: ${name} ring, ${form}, ridge ${ridge_bearing_deg}`, () => {
        const model = roofModel(ring, form, 5, 8, ridge_bearing_deg);
        const H = (x: number, z: number) => Math.min(8, model.height([x, z]));
        const roof = { kind: "roof", id: "roof", form, ridge: "along", overhang_m: 0.5 };
        const base = verts(build([roof], { ring, form, ridge_bearing_deg })).length;
        const boards = (["front", "right", "back", "left"] as const).flatMap((side) =>
          (["fascia", "rake"] as const).map((element) => ({
            kind: "trim",
            id: `${side}.${element}`,
            side,
            element,
          })),
        );
        const v = verts(build([roof, ...boards], { ring, form, ridge_bearing_deg })).slice(base);
        expect(v.length).toBeGreaterThan(0);
        const shifts: V2[] = [
          [0, 0.02],
          [0, -0.02],
          [0.02, 0],
          [-0.02, 0],
        ];
        // Each board is a quad of two triangles from its top-left corner a: [a, b, c, a, d, c] or [a, c, b, a, d, c].
        for (let i = 0; i + 5 < v.length; i += 6) {
          const a = v[i]!;
          const [m, n] = [v[i + 1]!, v[i + 2]!];
          const b = m[1]! > n[1]! ? m : n;
          for (let t = 0; t <= 20; t++) {
            const w = t / 20;
            const p = [0, 1, 2].map((k) => a[k]! + (b[k]! - a[k]!) * w);
            const ok = shifts.some(([dx, dz]) => Math.abs(p[1]! - H(p[0]! - dx, p[2]! - dz)) < 1e-6);
            expect(ok).toBe(true);
          }
        }
      });
