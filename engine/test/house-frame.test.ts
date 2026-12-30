import { expect, test } from "bun:test";
import type { Side } from "@opentown/contracts";
import { buildingFrame, placeOnWall, snapBearing, type V2, wallAt } from "../src/house/frame";

// A 10 by 8 box, its front on the north (facing bearing 0), ccw.
const BOX: V2[] = [
  [0, 0],
  [10, 0],
  [10, 8],
  [0, 8],
];
// An L: the right half is set back 3 m from the front, so the front wall has a jog.
const L: V2[] = [
  [0, 0],
  [10, 0],
  [10, 5],
  [5, 5],
  [5, 8],
  [0, 8],
];

const distToRing = (p: V2, ring: V2[]) => {
  let best = Infinity;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy)));
  });
  return best;
};

test("u runs from the left end as seen from outside, on every side", () => {
  const f = buildingFrame(BOX, 0);
  // Front faces north; a viewer there looking south has east on their left.
  expect(wallAt(f, "front", 1)!.p[0]).toBeCloseTo(9);
  expect(wallAt(f, "front", 1)!.p[1]).toBeCloseTo(8);
  // Back faces south; the viewer looking north has west on their left.
  expect(wallAt(f, "back", 1)!.p[0]).toBeCloseTo(1);
  // Right (west, seen from the street) runs front to back, left (east) back to front.
  const right = wallAt(f, "right", 1)!;
  expect(right.p[0]).toBeCloseTo(0);
  expect(right.p[1]).toBeCloseTo(7);
  expect(wallAt(f, "left", 1)!.p).toEqual([10, 1]);
});

test("a window at u, v sits on the wall within a centimetre, turned to any bearing", () => {
  for (const turn of [0, 30, 115, 200, 301]) {
    const a = (turn * Math.PI) / 180;
    const ring = BOX.map(
      ([x, y]) => [x * Math.cos(a) + y * Math.sin(a), -x * Math.sin(a) + y * Math.cos(a)] as V2,
    );
    const f = buildingFrame(ring, turn);
    expect(f.bearing_deg).toBeCloseTo(turn);
    for (const side of ["front", "right", "back", "left"] as Side[]) {
      const r = placeOnWall(f, { side, u: 1.2, v: 0.9, w: 1.1, h: 1.4, first_floor_m: 0.6 });
      if (!r.ok) throw new Error(r.message);
      expect(distToRing([r.centre[0], r.centre[2]], ring)).toBeLessThan(0.01);
      expect(r.y0).toBeCloseTo(1.5);
    }
  }
});

test("on an L-shaped house a window lands on the set-back wall, and one over the jog is refused", () => {
  const f = buildingFrame(L, 0);
  expect(f.bearing_deg).toBeCloseTo(0);
  // Front faces north (y = 8 wall is x 0..5; the set-back wall at y = 5 is x 5..10).
  const near = placeOnWall(f, { side: "front", u: 6, v: 0, w: 1, h: 1 });
  const far = placeOnWall(f, { side: "front", u: 1, v: 0, w: 1, h: 1 });
  if (!near.ok || !far.ok) throw new Error("not placed");
  // u = 6 from the east end: x = 4..3 on the long wall at y = 8.
  expect(near.centre[1] === near.y0 + 0.5).toBe(true);
  expect(near.centre[2]).toBeCloseTo(8);
  expect(far.centre[0]).toBeCloseTo(8.5);
  expect(far.centre[2]).toBeCloseTo(5);
  expect(distToRing([far.centre[0], far.centre[2]], L)).toBeLessThan(0.01);
  const across = placeOnWall(f, { side: "front", u: 4.6, v: 0, w: 1, h: 1 });
  expect(across.ok).toBe(false);
});

test("a wall with a jog keeps a window on whichever segment it is over", () => {
  const J: V2[] = [
    [0, 0],
    [10, 0],
    [10, 6],
    [6, 6],
    [6, 7],
    [0, 7],
  ];
  const f = buildingFrame(J, 0);
  for (const [u, y] of [
    [0.5, 6],
    [5, 7],
  ] as const) {
    const r = placeOnWall(f, { side: "front", u, v: 0.2, w: 1, h: 1 });
    if (!r.ok) throw new Error(r.message);
    expect(r.centre[2]).toBeCloseTo(y);
  }
});

test("a party wall is refused", () => {
  const f = buildingFrame(BOX, 0);
  const r = placeOnWall(f, { side: "left", u: 1, v: 0, w: 1, h: 1, exposed: ["front", "back", "right"] });
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.code).toBe("party_wall");
});

test("the bearing snaps to the wall that faces the street", () => {
  expect(snapBearing(BOX, 20)).toBeCloseTo(0);
  expect(snapBearing(BOX, 80)).toBeCloseTo(90);
  expect(snapBearing(BOX.slice().reverse(), 350)).toBeCloseTo(0);
});

// An invented 12 by 8 house, front to the north: a part 2 m wide at u 2 (x 8 to 10 on the front).
const part = { side: "front" as Side, u: 2, v: 0, w: 2, h: 1 };
const placedOn = (ring: V2[]) =>
  [ring, [...ring].reverse()].map((r) => placeOnWall(buildingFrame(r, 0), part));
const OUTLINES: [string, V2[], boolean][] = [
  [
    "plain",
    [
      [0, 0],
      [12, 0],
      [12, 8],
      [0, 8],
    ],
    true,
  ],
  [
    "extra point on the line",
    [
      [0, 0],
      [12, 0],
      [12, 8],
      [9, 8],
      [0, 8],
    ],
    true,
  ],
  [
    "extra point 1 cm off the line",
    [
      [0, 0],
      [12, 0],
      [12, 8],
      [9, 8.01],
      [0, 8],
    ],
    true,
  ],
  [
    "a 0.3 m jog",
    [
      [12, 8],
      [9, 8],
      [9, 8.3],
      [0, 8.3],
      [0, 0],
      [12, 0],
    ],
    false,
  ],
  [
    "a notch narrower than the part, off its middle",
    [
      [0, 0],
      [12, 0],
      [12, 8],
      [9.6, 8],
      [9.6, 7.5],
      [9.4, 7.5],
      [9.4, 8],
      [0, 8],
    ],
    false,
  ],
];
for (const [name, ring, ok] of OUTLINES)
  test(`a part across ${name}: ${ok ? "placed" : "refused"}, either winding`, () => {
    for (const p of placedOn(ring)) {
      expect(p.ok).toBe(ok);
      if (!p.ok) expect(p.code).toBe("spans_corner");
    }
  });
