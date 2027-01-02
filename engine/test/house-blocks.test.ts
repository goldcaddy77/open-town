import { expect, test } from "bun:test";
import type { House } from "@opentown/contracts";
import { toMetres } from "../src/adapters/frame";
import {
  blockProbe,
  blocksRoof,
  blocksSolid,
  type LocalBlock,
  largestBlock,
  readBlocks,
} from "../src/house/blocks";
import { buildHouse } from "../src/house/build";
import { buildingFrame, type V2, wallAt } from "../src/house/frame";
import { houseShell } from "../src/house/shell";
import { buildingSolid } from "../src/recipes/building-form";

// Invented houses, in local metres with the front on the north (bearing 0). `toLocal` is the identity: a block's
// "longitude and latitude" are its east and north here.
const toLocal = (lon: number, lat: number): V2 => [lon, lat];
const rect = (x0: number, y0: number, x1: number, y1: number): V2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];
const block = (
  ring: V2[],
  eave_m: number,
  top_m: number,
  roof: LocalBlock["roof"],
  ridge_bearing_deg: number | null,
): LocalBlock => ({ ring, eave_m, top_m, roof, ridge_bearing_deg });

const seen = ["seen", "high", null, "own"] as const;
const guess = ["estimated", "low", null, "own"] as const;
const win = (id: string, side: string, u: number, v: number, h: number, p: readonly unknown[]) => ({
  part: {
    kind: "window" as const,
    id,
    side,
    u,
    v,
    w: 1,
    h,
    type: "double_hung",
    units: 1,
    trim: true,
    sill: true,
    shutters: false,
    finish: "trim" as const,
  },
  p,
  home: "a",
});
const doorAt = (u: number, v = 0, h = 2.1) => ({
  part: {
    kind: "door" as const,
    id: "front.d1",
    side: "front",
    u,
    v,
    w: 1,
    h,
    type: "panel",
    glass: false,
    sidelights: "none",
    transom: false,
    finish: "door" as const,
  },
  p: seen,
  home: "a",
});
const house = (parts: unknown[]): House =>
  ({
    v: 1,
    homes: [{ home: "a", plan: null, mirror: false, fit: null, exposed: ["front", "right", "back", "left"] }],
    parts,
    issues: [],
  }) as unknown as House;

/** The house built the way the recipe builds it: blocks read from the outline, then the shell and the parts. */
function make(ring: V2[], raw: LocalBlock[], eave: number, top: number, parts: unknown[], foundation = 0.6) {
  const { blocks, issues } = readBlocks(raw, toLocal, ring);
  const shell = houseShell({
    ring,
    eave_m: eave,
    top_m: top,
    roof: "gable",
    ridge_bearing_deg: null,
    house: null,
    front_bearing_deg: 0,
    blocks,
  });
  const built = buildHouse({
    ring,
    bearing_deg: 0,
    house: house(parts),
    foundation_m: foundation,
    wall_height_m: eave,
    top_m: top,
    roof: shell.roof,
    blocks,
    block_issues: issues,
  })!;
  return { blocks, issues, shell, built };
}

/** The tallest point of a solid over a place, metres: the highest vertex within 1 mm of it. */
const topAt = (solid: { vertices: number[] }, x: number, y: number): number => {
  let top = -Infinity;
  for (let i = 0; i < solid.vertices.length; i += 3)
    if (
      Math.abs(toMetres(solid.vertices[i]!) - x) < 1e-3 &&
      Math.abs(toMetres(solid.vertices[i + 1]!) - y) < 1e-3
    )
      top = Math.max(top, toMetres(solid.vertices[i + 2]!));
  return top;
};

/** Parts drawn on a wall must stand clear of every block: just outside the wall, no block holds the point. */
function buried(blocks: LocalBlock[], ring: V2[], built: ReturnType<typeof make>["built"], floor: number) {
  const frame = buildingFrame(ring, 0);
  const out: string[] = [];
  const probes = blocks.map(blockProbe);
  for (const { part } of built.drawn) {
    if (part.kind !== "window" && part.kind !== "door") continue;
    const hit = wallAt(frame, part.side, part.u + part.w / 2);
    if (!hit) continue;
    const [x, y] = [hit.p[0] + hit.normal[0] * 0.03, hit.p[1] + hit.normal[1] * 0.03];
    for (const probe of probes)
      if (probe(x, y, floor + part.v + part.h / 2) === 2) out.push(`${part.id} behind a wall`);
  }
  return out;
}

/** Guessed windows whose top stands above the eave of the wall behind any of their edges or middle. */
function aboveWall(blocks: LocalBlock[], ring: V2[], built: ReturnType<typeof make>["built"], floor: number) {
  const frame = buildingFrame(ring, 0);
  // Each block as a tall flat box, so a point held by it is a point of its wall at any height under its eave.
  const probes = blocks.map((b) => ({
    eave: b.eave_m,
    probe: blockProbe({ ...b, top_m: 50, roof: "flat" }),
  }));
  const out: string[] = [];
  for (const d of built.drawn) {
    if (d.part.kind !== "window" || d.how.p[0] !== "estimated") continue;
    for (const u of [d.part.u + 1e-3, d.part.u + d.part.w / 2, d.part.u + d.part.w - 1e-3]) {
      const hit = wallAt(frame, d.part.side, u)!;
      const [x, y] = [hit.p[0] - hit.normal[0] * 0.05, hit.p[1] - hit.normal[1] * 0.05];
      const eave = Math.max(0, ...probes.filter((q) => q.probe(x, y, 0.1) > 0).map((q) => q.eave));
      if (floor + d.part.v + d.part.h > eave + 1e-9) out.push(`${d.part.id} at u ${u.toFixed(2)}`);
    }
  }
  return out;
}

const drawnIds = (built: ReturnType<typeof make>["built"]) => built.drawn.map((d) => d.part.id).sort();
const lowestY = (m: { pos: number[] }) => Math.min(...m.pos.filter((_, i) => i % 3 === 1));

/** The change in triangles of a house drawn as blocks against the one shell over its outline, with the shell's own. */
function triangleChange(ring: V2[], blocks: LocalBlock[], roof: LocalBlock["roof"], bearing: number | null) {
  const main = largestBlock(blocks);
  const single =
    buildingSolid({
      ring,
      eave_m: Math.max(...blocks.map((b) => b.eave_m)),
      top_m: Math.max(...blocks.map((b) => b.top_m)),
      roof,
      ridge_bearing_deg: bearing ?? main.ridge_bearing_deg,
    }).index.length / 3;
  const { kept } = blocksSolid(blocks);
  return { single, kept, added: kept - single };
}

// A two-storey house, 10 by 11 m, with a one-storey room at the back (south). Windows run along its east wall.
const TWO_STOREY = rect(0, 0, 10, 11);
const front = block(rect(0, 4, 10, 11), 5.2, 8, "gable", 90);
const back = block(rect(0, 0, 10, 4.5), 2.6, 3.4, "gable", 90);

test("a two-storey house with a one-storey back room has each block's height at its own place", () => {
  const roof = blocksRoof([front, back]);
  expect(roof.height([5, 7.5])).toBeCloseTo(8, 6);
  expect(roof.height([5, 2.25])).toBeCloseTo(3.4, 6);
  // Where the blocks overlap the taller one is the roof: the front's plane there, not the back room's.
  expect(roof.height([5, 4.2])).toBeCloseTo(5.2 + (2.8 / 3.5) * 0.2, 6);
  expect(roof.top_m).toBe(8);
  const { solid } = blocksSolid([front, back]);
  expect(topAt(solid, 5, 7.5)).toBeCloseTo(8, 6);
  expect(topAt(solid, 5, 2.25)).toBeCloseTo(3.4, 6);
});

test("on the two-storey house a guessed window above, or half over, the back room's eave is left out; a seen one is not", () => {
  const parts = [
    // East wall (`left`): u runs north from the south end. u 2 is the back room, u 8 the front block.
    win("back.low", "left", 2, 0.4, 1.3, guess),
    win("back.high", "left", 3, 2.5, 1.3, guess),
    win("back.seen", "left", 1, 2.5, 1.3, seen),
    win("front.high", "left", 8, 2.5, 1.3, guess),
    // Its middle (u 4.1) is on the front block, 3.6 m up; its south edge (u 3.6) is over the back room's 2.6 m eave.
    win("straddle", "left", 3.6, 2.5, 1.3, guess),
    doorAt(2),
  ];
  const { built, blocks } = make(TWO_STOREY, [front, back], 5.2, 8, parts);
  expect(built.issues).toEqual([]);
  expect(drawnIds(built)).toEqual(["back.low", "back.seen", "front.d1", "front.high"]);
  expect(aboveWall(blocks, TWO_STOREY, built, 0.6)).toEqual([]);
  expect(buried(blocks, TWO_STOREY, built, 0.6)).toEqual([]);
});

test("a guessed window on a wall with no block behind it is left out, a seen one is drawn", () => {
  // The only block covers the south half; the north half of the east wall has nothing behind it.
  const half = block(rect(0, 0, 10, 5), 5.2, 8, "gable", 90);
  const parts = [
    win("north.guess", "left", 8, 0.4, 1.3, guess),
    win("north.seen", "left", 8, 0.4, 1.3, seen),
  ];
  const { built } = make(TWO_STOREY, [half], 5.2, 8, parts);
  expect(drawnIds(built)).toEqual(["north.seen"]);
});

// A cape: 10 by 8 m, a low eave and a steep roof, two dormers on the front.
const CAPE = rect(0, 0, 10, 8);
const capeBlock = block(CAPE, 2.5, 6.5, "gable", 90);

test("a cape with two dormers: the dormers sit on the roof, the floor drops under the low eave, the door and windows follow", () => {
  const dormer = (id: string, u: number) => ({
    part: { kind: "dormer", id, side: "front", u, v: 3.2, w: 1.6, h: 1.1, form: "gable" },
    p: seen,
    home: "a",
  });
  const parts = [
    dormer("front.dorm1", 2),
    dormer("front.dorm2", 6.4),
    doorAt(4.5),
    win("front.w1", "front", 1, 0.9, 1.1, guess),
    // Its top would be at 0.3 + 1.9 + 1.3 = 3.5 m, above the 2.5 m eave.
    win("front.tall", "front", 7, 1.9, 1.3, guess),
  ];
  const { built, blocks } = make(CAPE, [capeBlock], 2.5, 6.5, parts);
  expect(built.issues).toEqual([]);
  expect(drawnIds(built)).toEqual(["front.d1", "front.dorm1", "front.dorm2", "front.w1"]);
  // The roof: 2.5 at the eave, rising 4 over 4 m to the ridge.
  const roof = blocksRoof(blocks);
  expect(roof.height([5, 7])).toBeCloseTo(3.5, 6);
  expect(roof.height([5, 4])).toBeCloseTo(6.5, 6);
  expect(roof.height([5, 0.5])).toBeCloseTo(3.0, 6);
  // The floor is 0.3 m (2.2 m of wall under the 2.5 m eave), not the set 0.6 m; the door is under the eave.
  expect(lowestY(built.mesh)).toBeCloseTo(0.3, 2);
  expect(0.3 + 2.1).toBeLessThan(2.5);
  // No dormer or anything else stands above the roof's top.
  const zs = built.mesh.pos.filter((_, i) => i % 3 === 1);
  expect(Math.max(...zs)).toBeLessThanOrEqual(6.5 + 1e-9);
  expect(aboveWall(blocks, CAPE, built, 0.3)).toEqual([]);
  expect(buried(blocks, CAPE, built, 0.3)).toEqual([]);
});

// A hip roof with a cross gable: a T-shaped outline, a hip block across it and a gable block running front to back.
const T_RING: V2[] = [
  [0, 0],
  [12, 0],
  [12, 8],
  [8.5, 8],
  [8.5, 10],
  [3.5, 10],
  [3.5, 8],
  [0, 8],
];
const hip = block(rect(0, 0, 12, 8), 3, 6.5, "hip", 90);
const cross = block(rect(3.5, 2, 8.5, 10), 3, 7, "gable", 0);

test("a hip roof with a cross gable has the taller block's roof where they overlap, and no window or door behind a wall", () => {
  const roof = blocksRoof([hip, cross]);
  expect(roof.height([6, 9])).toBeCloseTo(7, 6);
  expect(roof.height([6, 4])).toBeCloseTo(7, 6);
  // Away from the gable only the hip: 0.875 up over the first metre of the end hip.
  expect(roof.height([1, 4])).toBeCloseTo(3 + (3.5 / 4) * 1, 6);
  expect(roof.top_m).toBe(7);
  // Windows on the front gable's face and the hip's face stand under the 3 m eave; the tall one would not.
  const parts = [
    win("gable.w", "front", 2, 0.5, 1.3, guess),
    win("hip.w", "front", 9, 0.5, 1.3, guess),
    win("gable.high", "front", 2.5, 2.0, 1.3, guess),
    doorAt(5),
  ];
  const { built, blocks, issues } = make(T_RING, [hip, cross], 3, 7, parts);
  expect(issues).toEqual([]);
  const ids = drawnIds(built);
  expect(ids).toContain("front.d1");
  expect(ids).not.toContain("gable.high");
  expect(ids.some((id) => id.endsWith(".w"))).toBe(true);
  expect(aboveWall(blocks, T_RING, built, 0.6)).toEqual([]);
  expect(buried(blocks, T_RING, built, 0.6)).toEqual([]);
});

// A low ranch: 14 by 8 m under a 2.5 m eave.
const RANCH = rect(0, 0, 14, 8);
const ranch = block(RANCH, 2.5, 4.2, "gable", 90);

test("a low ranch's first floor drops so the door stands under the eave and the windows keep their height", () => {
  const parts = [
    doorAt(2),
    win("front.w1", "front", 5, 0.9, 1.1, guess),
    win("front.w2", "front", 8, 0.9, 1.1, guess),
    // Its top would be at 0.3 + 1.9 + 1.0 = 3.2 m, above the 2.5 m eave.
    win("front.high", "front", 11, 1.9, 1.0, guess),
  ];
  const { built, blocks } = make(RANCH, [ranch], 2.5, 4.2, parts);
  expect(built.issues).toEqual([]);
  expect(drawnIds(built)).toEqual(["front.d1", "front.w1", "front.w2"]);
  // Floor: 2.5 m eave less 2.2 m of wall is 0.3 m, in place of the set 0.6 m.
  expect(lowestY(built.mesh)).toBeCloseTo(0.3, 2);
  for (const d of built.drawn) {
    if (d.part.kind === "window") expect(d.part.h).toBeGreaterThanOrEqual(0.8);
    if (d.part.kind === "door") expect(0.3 + d.part.v + d.part.h).toBeLessThan(2.5);
  }
  const roof = blocksRoof(blocks);
  expect(roof.height([7, 4])).toBeCloseTo(4.2, 6);
  expect(roof.height([7, 0])).toBeCloseTo(2.5, 6);
  expect(roof.top_m).toBe(4.2);
  expect(aboveWall(blocks, RANCH, built, 0.3)).toEqual([]);
  expect(buried(blocks, RANCH, built, 0.3)).toEqual([]);
  // The same house with no blocks keeps the set foundation.
  const plain = buildHouse({
    ring: RANCH,
    bearing_deg: 0,
    house: house(parts),
    foundation_m: 0.6,
    wall_height_m: 2.5,
    top_m: 4.2,
    roof: { form: "gable", ridge_bearing_deg: 90 },
  })!;
  expect(lowestY(plain.mesh)).toBeGreaterThan(lowestY(built.mesh) + 0.29);
});

test("a measured first floor on a house with blocks is kept, not lowered", () => {
  const { blocks } = readBlocks([ranch], toLocal, RANCH);
  const built = buildHouse({
    ring: RANCH,
    bearing_deg: 0,
    house: house([doorAt(2)]),
    foundation_m: 0.6,
    wall_height_m: 2.5,
    top_m: 4.2,
    roof: { form: "gable", ridge_bearing_deg: 90 },
    blocks,
    frames: { a: { u0_m: 0, width_m: 14, first_floor_m: 0.5, exposed: ["front", "right", "back", "left"] } },
  })!;
  expect(lowestY(built.mesh)).toBeCloseTo(0.5, 2);
});

// The change in triangles against one shell, for each of the four houses. The numbers go in the pull request.
const FOUR = [
  { name: "two-storey", ring: TWO_STOREY, blocks: [front, back], roof: "gable" as const },
  { name: "cape", ring: CAPE, blocks: [capeBlock], roof: "gable" as const },
  { name: "hip and cross gable", ring: T_RING, blocks: [hip, cross], roof: "hip" as const },
  { name: "ranch", ring: RANCH, blocks: [ranch], roof: "gable" as const },
];

test("the change in triangles for each of the four houses", () => {
  const got = Object.fromEntries(
    FOUR.map((h) => [h.name, triangleChange(h.ring, h.blocks, h.roof, null).added]),
  );
  expect(got).toEqual({ "two-storey": 16, cape: 0, "hip and cross gable": -5, ranch: 0 });
});

test("a house of three blocks adds fewer than 80 triangles, and none lies inside another block", () => {
  const three = [front, back, block(rect(7, 6, 10, 9), 5.2, 7, "hip", 0)];
  const { added } = triangleChange(TWO_STOREY, three, "gable", 90);
  expect(added).toBeLessThan(80);
  for (const h of [...FOUR.map((x) => x.blocks), three]) holdsNoInterior(h);
});

/** No drawn triangle has its centre strictly inside another block with every corner in or on it. */
function holdsNoInterior(blocks: LocalBlock[]) {
  const { solid, alone, kept } = blocksSolid(blocks);
  if (blocks.length > 1) expect(kept).toBeLessThan(alone);
  const probes = blocks.map(blockProbe);
  for (let t = 0; t < solid.index.length; t += 3) {
    const pts = [0, 1, 2].map((k) => {
      const o = solid.index[t + k]! * 3;
      return [
        toMetres(solid.vertices[o]!),
        toMetres(solid.vertices[o + 1]!),
        toMetres(solid.vertices[o + 2]!),
      ];
    });
    const c = [0, 1, 2].map((k) => (pts[0]![k]! + pts[1]![k]! + pts[2]![k]!) / 3);
    for (const [i, probe] of probes.entries()) {
      const wholly = probe(c[0]!, c[1]!, c[2]!) === 2 && pts.every(([x, y, z]) => probe(x!, y!, z!) > 0);
      expect(wholly, `block ${i} holds a drawn triangle`).toBe(false);
    }
  }
}

test("the interior wall of a taller block that shares its outer walls with a shorter one is not drawn", () => {
  const big = block(rect(0, 0, 10, 10), 5.2, 6.5, "gable", 90);
  const taller = block(rect(0, 4, 10, 10), 5.2, 8, "gable", 90);
  holdsNoInterior([big, taller]);
  // The taller block's south wall (y = 4, z up to 5.2) lies inside the big one: nothing is drawn on it.
  const { solid } = blocksSolid([big, taller]);
  for (let i = 0; i < solid.index.length; i += 3) {
    const ys = [0, 1, 2].map((k) => toMetres(solid.vertices[solid.index[i + k]! * 3 + 1]!));
    const zs = [0, 1, 2].map((k) => toMetres(solid.vertices[solid.index[i + k]! * 3 + 2]!));
    const onWall = ys.every((y) => Math.abs(y - 4) < 1e-6) && zs.every((z) => z <= 5.2 + 1e-6);
    expect(onWall).toBe(false);
  }
});

test("only the largest block carries the shaded band", () => {
  expect(largestBlock([back, front])).toBe(front);
});

test("a block's edge within 0.1 m of the outline is moved onto it, so a 6 cm step buries no window", () => {
  const proud = block(rect(0, 0, 10.06, 11), 5.2, 8, "gable", 90);
  const { blocks, issues } = readBlocks([proud], toLocal, TWO_STOREY);
  expect(issues).toEqual([]);
  expect(Math.max(...blocks[0]!.ring.map((p) => p[0]))).toBe(10);
  // The same block left as written buries a window on the east wall.
  const parts = [win("east.w", "left", 5, 0.9, 1.3, seen)];
  const snapped = make(TWO_STOREY, [proud], 5.2, 8, parts);
  expect(buried(snapped.blocks, TWO_STOREY, snapped.built, 0.6)).toEqual([]);
  expect(buried([proud], TWO_STOREY, snapped.built, 0.6)).toEqual(["east.w behind a wall"]);
});

test("a block edge within 0.1 m of a wall past an inner corner or across a porch notch moves onto the wall", () => {
  // 9 cm proud of the T's stem wall, the stem running on past the corner into the building.
  const stem = readBlocks([block(rect(3.5, 2, 8.59, 10), 3, 7, "gable", 0)], toLocal, T_RING);
  expect(stem.issues).toEqual([]);
  expect(Math.max(...stem.blocks[0]!.ring.map((p) => p[0]))).toBeCloseTo(8.5, 9);
  // 6 cm proud of a front wall with a porch notch: both ends of the edge land on y = 10.
  const notch: V2[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [4, 10],
    [4, 8],
    [0, 8],
  ];
  const porch = readBlocks(
    [block(rect(0, 0, 10, 10.06), 5.2, 8, "gable", 90)],
    toLocal,
    rect(0, 0, 10, 10),
    notch,
  );
  expect(porch.issues).toEqual([]);
  expect(Math.max(...porch.blocks[0]!.ring.map((p) => p[1]))).toBeCloseTo(10, 9);
});

test("a block outside the outline, with its top under its eave or with a broken ring is dropped and listed", () => {
  const raw = [
    block(rect(0, 0, 10.5, 11), 5, 8, "gable", 90),
    block(rect(0, 0, 10, 11), 5, 4, "gable", 90),
    {
      ring: [
        [0, 0],
        [10, 11],
        [10, 0],
        [0, 11],
      ],
      eave_m: 5,
      top_m: 8,
      roof: "gable",
      ridge_bearing_deg: null,
    },
    {
      ring: [
        [0, 0],
        [1, 1],
      ],
      eave_m: 5,
      top_m: 8,
      roof: "gable",
      ridge_bearing_deg: null,
    },
    block(rect(0, 0, 10, 11), 5, 8, "mansard" as never, null),
    block(rect(0, 0, 10, 11), 4, 6, "gable", 90),
    null,
  ];
  const { blocks, issues } = readBlocks(raw, toLocal, TWO_STOREY);
  expect(issues.map((i) => [i.id, i.code])).toEqual([
    ["block 0", "block_outside"],
    ["block 1", "block_top_under_eave"],
    ["block 2", "block_ring"],
    ["block 3", "block_ring"],
    ["block 4", "block_roof"],
    ["block 6", "block_invalid"],
  ]);
  expect(blocks.length).toBe(1);
  expect(blocks[0]!.eave_m).toBe(4);
});

test("with every block refused the house draws as it does without blocks", () => {
  const plainShell = houseShell({
    ring: TWO_STOREY,
    eave_m: 5.2,
    top_m: 8,
    roof: "gable",
    ridge_bearing_deg: 90,
    house: null,
    front_bearing_deg: 0,
  });
  const none = readBlocks([block(rect(0, 0, 10, 11), 5, 4, "gable", 90)], toLocal, TWO_STOREY);
  expect(none.blocks).toEqual([]);
  const shell = houseShell({
    ring: TWO_STOREY,
    eave_m: 5.2,
    top_m: 8,
    roof: "gable",
    ridge_bearing_deg: 90,
    house: null,
    front_bearing_deg: 0,
    blocks: none.blocks,
  });
  expect(shell.model).toEqual(plainShell.model);
  expect(shell.roof).toEqual(plainShell.roof);
  // The refusal is listed with the house's issues.
  const built = make(TWO_STOREY, [block(rect(0, 0, 10, 11), 5, 4, "gable", 90)], 5.2, 8, []);
  expect(built.built.issues.map((i) => i.code)).toEqual(["block_top_under_eave"]);
});
