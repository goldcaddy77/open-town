import { expect, test } from "bun:test";
import { type Cut, Ground, insidePolygon, type Pt, polygonArea, subtractConvex } from "../src/ground";

const at = (a: number[], k: number) => a[k] ?? 0;

// A 3 m wide, 10 m long cut running north; street end at n = 0, house end at n = 10.
const cut: Cut = {
  polygon: [
    [2, 0],
    [5, 0],
    [5, 10],
    [2, 10],
  ],
  from: [3.5, 0],
  to: [3.5, 10],
  sill_m: -2.4,
};

test("height along a cut runs from the base to the sill", () => {
  const g = new Ground({ cuts: [cut] });
  expect(g.height(3.5, 0.0001)).toBeCloseTo(0, 3);
  expect(g.height(3.5, 5)).toBeCloseTo(-1.2, 6);
  expect(g.height(3.5, 10)).toBeCloseTo(-2.4, 6);
  expect(g.height(8, 5)).toBe(0);
});

test("the cut follows a raised base", () => {
  const g = new Ground({ base: (_e, n) => 0.1 * n, cuts: [cut] });
  expect(g.height(3.5, 10)).toBeCloseTo(1 - 2.4, 6);
});

test("a triangle crossing a cut is clipped with no overlap and no gap", () => {
  const tri: Pt[] = [
    [0, -3],
    [9, -3],
    [4, 14],
  ];
  const { outside, inside } = subtractConvex(tri, cut.polygon);
  const total = outside.reduce((s, p) => s + polygonArea(p), 0) + (inside ? polygonArea(inside) : 0);
  expect(total).toBeCloseTo(polygonArea(tri), 9);
  expect(inside).not.toBeNull();
});

// Triangles of a flat [e, h, -n] list: area in plan, and the sign of the normal's y.
function tris(p: number[]) {
  const out: { area: number; up: number; ys: number[]; ns: number[]; es: number[] }[] = [];
  for (let i = 0; i < p.length; i += 9) {
    const v = [0, 3, 6].map((o) => [at(p, i + o), at(p, i + o + 1), at(p, i + o + 2)] as const);
    const [a, b, c] = v as unknown as [readonly number[], readonly number[], readonly number[]];
    const ux = b[0]! - a[0]!;
    const uz = b[2]! - a[2]!;
    const vx = c[0]! - a[0]!;
    const vz = c[2]! - a[2]!;
    out.push({
      area: Math.abs(ux * vz - uz * vx) / 2,
      up: uz * vx - ux * vz,
      ys: v.map((q) => q[1]!),
      ns: v.map((q) => -q[2]!),
      es: v.map((q) => q[0]!),
    });
  }
  return out;
}
const sum = (p: number[]) => tris(p).reduce((s, t) => s + t.area, 0);

test("the mesh outside a cut plus the cut equals the grid area, all facing up", () => {
  const g = new Ground({ cuts: [cut] });
  const m = g.mesh([-2, -3], [9, 14], 2.5);
  expect(sum(m.ground) + sum(m.floor)).toBeCloseTo(11 * 17, 6);
  expect(sum(m.floor)).toBeCloseTo(polygonArea(cut.polygon), 9);
  for (const t of [...tris(m.ground), ...tris(m.floor)]) if (t.area > 1e-9) expect(t.up).toBeGreaterThan(0);
  // North is -z: the cut's house end (n = 10) sits at z = -10, at the sill.
  const low = Math.min(...tris(m.floor).flatMap((t) => t.ys));
  expect(low).toBeCloseTo(-2.4, 6);
});

test("a closed ring clips like an open one", () => {
  const closed: Pt[] = [...cut.polygon, cut.polygon[0] as Pt];
  const tri: Pt[] = [
    [0, -3],
    [9, -3],
    [4, 14],
  ];
  const { outside, inside } = subtractConvex(tri, closed);
  const total = outside.reduce((s, p) => s + polygonArea(p), 0) + (inside ? polygonArea(inside) : 0);
  expect(total).toBeCloseTo(polygonArea(tri), 9);
  expect(inside && polygonArea(inside)).toBeCloseTo(
    polygonArea(subtractConvex(tri, cut.polygon).inside ?? []),
    9,
  );
  expect(insidePolygon([], 1, 1)).toBe(false);
  expect(new Ground({ cuts: [{ ...cut, polygon: closed }] }).height(3.5, 10)).toBeCloseTo(-2.4, 6);
});

test("cut floors and walls stay inside the mesh rectangle", () => {
  const far: Cut = {
    ...cut,
    polygon: [
      [20, 0],
      [23, 0],
      [23, 10],
      [20, 10],
    ],
    from: [21.5, 0],
    to: [21.5, 10],
  };
  const across: Cut = {
    ...cut,
    polygon: [
      [8, 0],
      [12, 0],
      [12, 10],
      [8, 10],
    ],
    from: [10, 0],
    to: [10, 10],
  };
  const m = new Ground({ cuts: [far, across] }).mesh([0, 0], [10, 10], 2.5);
  for (const t of [...tris(m.ground), ...tris(m.floor), ...tris(m.walls)])
    for (const e of t.es) {
      expect(e).toBeGreaterThanOrEqual(-1e-9);
      expect(e).toBeLessThanOrEqual(10 + 1e-9);
    }
  expect(sum(m.ground) + sum(m.floor)).toBeCloseTo(100, 6);
  expect(sum(m.floor)).toBeCloseTo(2 * 10, 6);
});

test("retaining walls face into the cut and reach the base", () => {
  const m = new Ground({ cuts: [cut] }).mesh([-2, -3], [9, 14], 2.5);
  expect(m.walls.length).toBeGreaterThan(0);
  for (let i = 0; i < m.walls.length; i += 9) {
    const a = [0, 1, 2].map((k) => at(m.walls, i + k));
    const b = [0, 1, 2].map((k) => at(m.walls, i + 3 + k));
    const c = [0, 1, 2].map((k) => at(m.walls, i + 6 + k));
    const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
    const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
    const nx = u[1]! * v[2]! - u[2]! * v[1]!;
    const nz = u[0]! * v[1]! - u[1]! * v[0]!;
    if (Math.abs(nx) + Math.abs(nz) < 1e-9) continue;
    // From the wall, the cut's middle (e = 3.5) is on the side the normal points to.
    expect(nx * (3.5 - a[0]!) + nz * (-5 - a[2]!)).toBeGreaterThan(0);
  }
  expect(Math.max(...tris(m.walls).flatMap((t) => t.ys))).toBeCloseTo(0, 9);
});

test("with no cuts the mesh is the plane", () => {
  const g = new Ground();
  const m = g.mesh([0, 0], [10, 10], 5);
  expect(m.ground.length).toBe(4 * 2 * 9);
  expect(m.floor).toEqual([]);
  expect(m.walls).toEqual([]);
  expect(sum(m.ground)).toBeCloseTo(100, 9);
  for (const t of tris(m.ground)) {
    expect(t.up).toBeGreaterThan(0);
    expect(t.ys).toEqual([0, 0, 0]);
  }
  expect(g.walls()).toEqual([]);
});

test("walls appear past 15 cm and collide past half a metre, only where deep enough", () => {
  const g = new Ground({ cuts: [cut] });
  const along = (ws: { a: Pt; b: Pt }[]) => ws.filter((w) => w.a[0] === w.b[0]);
  // Side edges: deeper than 15 cm from n = 0.625, than half a metre from n = 25/12.
  const sides = along(g.walls());
  expect(sides.length).toBe(2);
  for (const w of sides) expect(Math.min(w.a[1], w.b[1])).toBeCloseTo(0.625, 6);
  for (const w of along(g.collisionWalls())) expect(Math.min(w.a[1], w.b[1])).toBeCloseTo(25 / 12, 6);
  const shallow = new Ground({ cuts: [{ ...cut, sill_m: -0.3 }] });
  expect(shallow.walls().length).toBe(3);
  expect(shallow.collisionWalls().length).toBe(0);
  expect(new Ground({ cuts: [{ ...cut, sill_m: -0.1 }] }).walls().length).toBe(0);
  // A level street end has no wall; 10 m of shallow edge does not stop a walker.
  const long = new Ground({
    cuts: [
      {
        ...cut,
        sill_m: -0.6,
        polygon: [
          [2, 0],
          [5, 0],
          [5, 12],
          [2, 12],
        ],
        to: [3.5, 12],
      },
    ],
  });
  expect(long.blocks([3.5, 1], [6, 1])).toBe(false);
  expect(long.blocks([3.5, 11.9], [6, 11.9])).toBe(true);
});

test("two cuts sharing a seam have no wall across it", () => {
  const lower: Cut = {
    ...cut,
    polygon: [
      [2, 0],
      [5, 0],
      [5, 5],
      [2, 5],
    ],
    to: [3.5, 10],
  };
  const upper: Cut = {
    ...cut,
    polygon: [
      [2, 5],
      [5, 5],
      [5, 10],
      [2, 10],
    ],
  };
  const g = new Ground({ cuts: [lower, upper] });
  expect(g.walls().filter((w) => w.a[1] === 5 && w.b[1] === 5)).toEqual([]);
  expect(g.blocks([3.5, 4], [3.5, 6])).toBe(false);
});

test("a step through either end of a wall is blocked alike", () => {
  const g = new Ground({ cuts: [cut] });
  expect(g.blocks([3.5, 10], [6, 10])).toBe(true);
  expect(g.blocks([3.5, 10], [1, 10])).toBe(true);
});

test("a cut that only touches the mesh rectangle draws no wall there", () => {
  const g = new Ground({ cuts: [cut] });
  // The rectangle ends at e = 2, the cut's west edge: the cut lies outside it.
  const m = g.mesh([-10, -5], [2, 15], 5);
  expect(m.floor).toEqual([]);
  expect(m.walls).toEqual([]);
});

// Vertices [e, h, n] of every triangle of a flat [e, h, -n] list.
function verts(p: number[]) {
  const out: { e: number; h: number; n: number }[][] = [];
  for (let i = 0; i < p.length; i += 9)
    out.push([0, 3, 6].map((o) => ({ e: at(p, i + o), h: at(p, i + o + 1), n: -at(p, i + o + 2) })));
  return out;
}

test("the drawn wall of a ramped cut runs to where the floor meets the ground", () => {
  const g = new Ground({ cuts: [cut] });
  const m = g.mesh([-2, -3], [9, 14], 2.5);
  // Both sides, e = 2 and e = 5: the wall covers n from 0 to 10 with no gap.
  for (const e of [2, 5]) {
    const t = verts(m.walls).filter((q) => q.every((v) => Math.abs(v.e - e) < 1e-9));
    const vs = t.flat();
    expect(Math.min(...vs.map((v) => v.n))).toBeCloseTo(0, 9);
    expect(Math.max(...vs.map((v) => v.n))).toBeCloseTo(10, 9);
    // Every vertex is on the ground (h = 0) or on the floor (h = -0.24 n).
    for (const v of vs) {
      const onGround = Math.abs(v.h) < 1e-9;
      const onFloor = Math.abs(v.h + 0.24 * v.n) < 1e-9;
      expect(onGround || onFloor).toBe(true);
    }
    // The wall's area equals the area between ground and floor: 0.5 * 10 * 2.4.
    const area = t.reduce((sum, [a, b, c]) => {
      const u = [b!.n - a!.n, b!.h - a!.h];
      const w = [c!.n - a!.n, c!.h - a!.h];
      return sum + Math.abs(u[0]! * w[1]! - u[1]! * w[0]!) / 2;
    }, 0);
    expect(area).toBeCloseTo(12, 6);
  }
  // The limits of walls() and collisionWalls() are unchanged.
  expect(Math.min(...g.walls().map((w) => Math.min(w.a[1], w.b[1])))).toBeCloseTo(0.625, 6);
  expect(Math.min(...g.collisionWalls().map((w) => Math.min(w.a[1], w.b[1])))).toBeCloseTo(25 / 12, 6);
});

test("the drawn walls of two touching cuts leave the seam open", () => {
  const a: Cut = {
    ...cut,
    polygon: [
      [2, 0],
      [5, 0],
      [5, 5],
      [2, 5],
    ],
    to: [3.5, 10],
  };
  const b: Cut = {
    ...cut,
    polygon: [
      [2, 5],
      [5, 5],
      [5, 10],
      [2, 10],
    ],
  };
  const m = new Ground({ cuts: [a, b] }).mesh([-2, -3], [9, 14], 2.5);
  const seam = verts(m.walls).filter((q) => q.every((v) => Math.abs(v.n - 5) < 1e-9));
  expect(seam).toEqual([]);
});

test("collisionWalls is computed once per set of cuts", () => {
  const g = new Ground({
    cuts: [
      {
        polygon: [
          [0, 0],
          [4, 0],
          [4, 6],
          [0, 6],
        ],
        from: [2, 6],
        to: [2, 0],
        sill_m: -2,
      },
    ],
  });
  const first = g.collisionWalls();
  expect(first.length).toBeGreaterThan(0);
  expect(g.collisionWalls()).toBe(first);
});
