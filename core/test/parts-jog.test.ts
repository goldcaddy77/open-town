// Estimated parts on a jogged footprint: every one must hang where the engine's `placeOnWall` accepts it.
import { expect, test } from "bun:test";
import { buildHouse } from "../../engine/src/house/build";
import {
  buildingFrame as engineFrame,
  straightWall as engineStraight,
  placeOnWall,
} from "../../engine/src/house/frame";
import { buildingFrame, straightWall as coreStraight, fitsWall } from "../src/compose/frame";
import { estimateParts } from "../src/estimators/parts";

type Pt = [number, number];
// An invented L: 12 m wide, the front wall stepping 3 m back for the right 5 m, with a jog on the back too.
const L: Pt[] = [
  [0, 0],
  [7, 0],
  [7, 3],
  [12, 3],
  [12, 10],
  [0, 10],
  [0, 0],
];
const all = ["front", "right", "back", "left"] as const;
// Front faces +y (bearing 0): u runs from the east end west.
const BEARING = 0;
const base = {
  storeys: 2,
  storey_m: 3,
  bay_m: 2.6,
  door: { width_m: 1, height_m: 2.1 },
  described: new Map(),
};
type Part = { kind: string; side: (typeof all)[number]; u: number; v: number; w: number; h: number };
const parts = (c: ReturnType<typeof estimateParts>) => Object.values(c[0]?.value ?? {}) as Part[];

function run(ring: Pt[], frames: Record<string, never>, ids: string[], bearing = BEARING) {
  const f = buildingFrame(ring, bearing);
  const out = estimateParts({ ...base, ids, frames, width_m: f.W, depth_m: f.D, footprint: f });
  return { f, out, ef: engineFrame(ring, bearing) };
}
const frame = (u0_m: number, width_m: number, exposed: readonly string[] = all) =>
  ({ u0_m, width_m, first_floor_m: 0.5, exposed: [...exposed] }) as never;
// A side-by-side pair as published: the party wall is not exposed.
const pairOf = (W: number, at = W / 2) => ({
  a: frame(0, at, ["front", "back", "left"]),
  b: frame(at, W - at, ["front", "back", "right"]),
});

/** The building-frame `u` of a home-local part. */
const inBuilding = (p: Part, u0: number, w: number, W: number) =>
  p.side === "front" ? p.u + u0 : p.side === "back" ? p.u + (W - u0 - w) : p.u;

const rings: Record<string, Pt[]> = {
  L,
  // The same plan turned, so jogs fall on other sides.
  Lturned: L.map(([x, y]) => [y, x] as Pt),
  // A notch in the middle of the front.
  notch: [
    [0, 0],
    [4, 0],
    [4, 2],
    [8, 2],
    [8, 0],
    [12, 0],
    [12, 10],
    [0, 10],
    [0, 0],
  ],
};

for (const [name, ring] of Object.entries(rings))
  for (const bearing of [0, 90, 180]) {
    test(`every estimated part on the ${name} footprint (bearing ${bearing}) passes placeOnWall, single and side by side`, () => {
      const f = buildingFrame(ring, bearing);
      const single = { a: frame(0, f.W) };
      const pair = pairOf(f.W);
      for (const [frames, ids] of [
        [single, ["a"]],
        [pair, ["a", "b"]],
      ] as const) {
        const { out, ef } = run(ring, frames as never, [...ids], bearing);
        const list = Object.values(out[0]?.value ?? {}) as (Part & { id: string })[];
        expect(list.length).toBeGreaterThan(0);
        for (const [key, p] of Object.entries(out[0]!.value as Record<string, Part>)) {
          const home = key.split("/")[0]!;
          const fr = (frames as Record<string, { u0_m: number; width_m: number }>)[home]!;
          // The part stays inside its home's box.
          expect(p.u).toBeGreaterThanOrEqual(-1e-9);
          expect(p.u + p.w).toBeLessThanOrEqual(
            (p.side === "front" || p.side === "back" ? fr.width_m : f.D) + 1e-6,
          );
          const u = inBuilding(p, fr.u0_m, fr.width_m, f.W);
          const placed = placeOnWall(ef, { side: p.side, u, v: p.v, w: p.w, h: p.h });
          expect(placed.ok).toBe(true);
        }
      }
    });
  }

// Fronts (bearing 0 faces +y) with jogs where a door usually goes: u runs from the east end.
const zig: Pt[] = [
  [0, 0],
  [12, 0],
  [12, 10],
  [9, 10],
  [9, 8.5],
  [3, 8.5],
  [3, 10],
  [0, 10],
  [0, 0],
];
const step: Pt[] = [
  [0, 0],
  [12, 0],
  [12, 10],
  [6, 10],
  [6, 8],
  [0, 8],
  [0, 0],
];
/** What `buildHouse` reports for the estimated parts, each moved into the building frame. */
function issuesOf(
  ring: Pt[],
  bearing: number,
  homes: Record<string, never>,
  out: ReturnType<typeof estimateParts>,
) {
  const W = buildingFrame(ring, bearing).W;
  const fr = homes as Record<string, { u0_m: number; width_m: number; exposed: string[] }>;
  const built = buildHouse({
    ring,
    bearing_deg: bearing,
    frames: homes,
    wall_height_m: 6,
    house: {
      v: 1,
      homes: Object.entries(fr).map(([h, f]) => ({
        home: h,
        plan: null,
        mirror: false,
        fit: null,
        exposed: f.exposed,
      })),
      parts: Object.entries((out[0]?.value ?? {}) as Record<string, Part & { id: string }>).map(([k, p]) => {
        const home = k.split("/")[0]!;
        const f = fr[home]!;
        return {
          part: {
            ...p,
            u: inBuilding(p, f.u0_m, f.width_m, W),
          },
          home,
          p: ["seen", "high", null, "own"],
        };
      }),
      issues: [],
    } as never,
  });
  return built ? built.issues : "no house";
}
const doorsOf = (out: ReturnType<typeof estimateParts>) =>
  Object.entries((out[0]?.value ?? {}) as Record<string, Part>).filter(([, p]) => p.kind === "door");

test("each home has its front door when the front has room, even where the usual spot is a jog", () => {
  for (const [ring, usual] of [
    [step, [[5.5, 1]]],
    [
      zig,
      [
        [2.5, 1],
        [8.5, 1],
      ],
    ],
  ] as const) {
    const f = buildingFrame(ring, BEARING);
    const homes = usual.length === 1 ? { a: frame(0, f.W) } : pairOf(f.W);
    const r = run(ring, homes as never, Object.keys(homes), BEARING);
    // The usual spot is on a jog: the engine refuses a door there.
    for (const [u, w] of usual)
      expect(placeOnWall(r.ef, { side: "front", u, v: 0, w, h: 2.1 }).ok).toBe(false);
    const doors = doorsOf(r.out);
    expect(doors.map(([k]) => k).sort()).toEqual(Object.keys(homes).map((h) => `${h}/${h}.front.door`));
    for (const [k, p] of doors) {
      const fr = (homes as Record<string, { u0_m: number }>)[k.split("/")[0]!]!;
      expect(placeOnWall(r.ef, { side: "front", u: p.u + fr.u0_m, v: 0, w: p.w, h: p.h }).ok).toBe(true);
    }
    // No part of the pair is dropped by the engine.
    expect(issuesOf(ring, BEARING, homes as never, r.out)).toEqual([]);
  }
});

test("a wing narrower than half the width keeps each side-by-side home's side windows on its own wall", () => {
  const wing: Pt[] = [
    [0, 0],
    [5, 0],
    [5, 4],
    [12, 4],
    [12, 10],
    [0, 10],
    [0, 0],
  ];
  for (const bearing of [0, 180]) {
    const f = buildingFrame(wing, bearing);
    const homes = pairOf(f.W, 6);
    const r = run(wing, homes as never, ["a", "b"], bearing);
    expect(issuesOf(wing, bearing, homes as never, r.out)).toEqual([]);
  }
});

test("a door fits a straight stretch only a little wider than itself", () => {
  // Front stretches of 0.67 m, except one of 1.04 m: a 1 m door has that one place only.
  const tight: Pt[] = [
    [0, 0],
    [3.05, 0],
    [3.05, 10],
    [2.38, 10],
    [2.38, 9],
    [1.71, 9],
    [1.71, 10],
    [1.04, 10],
    [1.04, 9],
    [0, 9],
    [0, 0],
  ];
  const r = run(tight, { a: frame(0, 3.05, ["front"]) } as never, ["a"]);
  const doors = doorsOf(r.out);
  expect(doors.length).toBe(1);
  const p = doors[0]![1];
  expect(placeOnWall(r.ef, { side: "front", u: p.u, v: 0, w: p.w, h: p.h }).ok).toBe(true);
});

test("no estimated window overlaps a door or another window after sliding", () => {
  for (const ring of [...Object.values(rings), zig, step])
    for (const bearing of [0, 90, 180, 270]) {
      const f = buildingFrame(ring, bearing);
      const { out } = run(ring, { a: frame(0, f.W) } as never, ["a"], bearing);
      const list = parts(out);
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i]!;
          const b = list[j]!;
          if (a.side !== b.side) continue;
          const vOverlap = a.v < b.v + b.h && b.v < a.v + a.h;
          const uOverlap = a.u < b.u + b.w && b.u < a.u + a.w;
          expect(vOverlap && uOverlap).toBe(false);
        }
    }
});

test("a plain rectangle gets the same parts with or without the footprint", () => {
  const ring: Pt[] = [
    [0, 0],
    [12, 0],
    [12, 10],
    [0, 10],
    [0, 0],
  ];
  const f = buildingFrame(ring, BEARING);
  const frames = { a: frame(0, 12) } as never;
  const withFp = estimateParts({ ...base, ids: ["a"], frames, width_m: 12, depth_m: 10, footprint: f });
  const without = estimateParts({ ...base, ids: ["a"], frames, width_m: 12, depth_m: 10 });
  expect(JSON.stringify(withFp)).toBe(JSON.stringify(without));
});

test("the same input gives the same parts twice", () => {
  const f = buildingFrame(rings.notch!, BEARING);
  const go = () =>
    JSON.stringify(run(rings.notch!, { a: frame(0, 6), b: frame(6, f.W - 6) } as never, ["a", "b"]).out);
  expect(go()).toBe(go());
});

test("core's straight-wall rule agrees with the engine's", () => {
  for (const ring of Object.values(rings))
    for (const bearing of [0, 90, 180]) {
      const c = buildingFrame(ring, bearing);
      const e = engineFrame(ring, bearing);
      for (const side of all)
        for (let u0 = 0; u0 < 11; u0 += 0.7)
          for (const w of [0.5, 1, 2.5]) {
            expect(coreStraight(c, side, u0, u0 + w)).toBe(engineStraight(e, side, u0, u0 + w));
            const placed = placeOnWall(e, { side, u: u0, v: 0, w, h: 1 });
            expect(fitsWall(c, side, u0, u0 + w)).toBe(placed.ok);
          }
    }
});
