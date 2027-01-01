// The pieces of a whole-town publish that need no database: a building's rough look and the count check's reasons.
import { expect, test } from "bun:test";
import { packLook, unpackLook } from "@opentown/contracts";
import { splitChunkIndex } from "../src/publish/area-index";
import {
  addsUp,
  describeCount,
  gapReason,
  reconcileKind,
  type SourceEntity,
} from "../src/publish/count-check";
import { roughHeights } from "../src/publish/grounding";
import { lookOf, roofShapeOf } from "../src/publish/look";

const palette = {
  "estimate.palette": [
    { wall_material: "wood", wall_color: "#e9e4d8", trim_color: "#ffffff", roof_color: "#4d4f55", weight: 1 },
    { wall_material: "wood", wall_color: "#c9d3d6", trim_color: "#f6f4ee", roof_color: "#3f4146", weight: 1 },
  ],
};
const ring: [number, number][] = [
  [0, 0],
  [20, 0],
  [20, 8],
  [0, 8],
];

test("a color nobody knows is the palette's pick, the same every time, and marked as a guess; a known one is not", () => {
  const a = lookOf({}, "bldg-1", palette, ring, 3);
  const b = lookOf({}, "bldg-1", palette, ring, 3);
  expect(a).toEqual(b);
  expect(a.guessed).toBe(true);
  expect(a.roof).toBe("gable");
  // The ridge follows the long side (east-west) when no ridge direction is known.
  expect(Math.abs(a.ridge_deg - 90)).toBeLessThan(1);
  const known = lookOf(
    { "wall.color": "#112233", "roof.color": "#445566", "roof.form": "hip" },
    "bldg-1",
    palette,
    ring,
    3,
  );
  expect(known.guessed).toBe(false);
  expect(known.roof).toBe("hip");
  expect(known.wall).toEqual([0x11, 0x22, 0x33]);
  // A color the estimator filled in earlier stays a guess, and keeps the colour it chose.
  const est = lookOf(
    { "wall.color": "#c9d3d6", "roof.color": "#3f4146", _p: { "wall.color": ["estimated", "low", null] } },
    "bldg-9",
    {},
    ring,
    0,
  );
  expect(est.guessed).toBe(true);
  expect(est.wall).toEqual([0xc9, 0xd3, 0xd6]);
  // Nothing at all: a neutral color, still a guess.
  expect(lookOf({}, "x", {}, undefined, undefined).guessed).toBe(true);
});

test("a look survives the facade bytes: shape, direction, both colors and the guess mark", () => {
  for (const roof of ["flat", "gable", "hip", "shed"] as const) {
    const back = unpackLook(
      packLook({
        roof,
        ridge_deg: 135,
        wall: [200, 100, 50],
        roofColor: [60, 60, 70],
        guessed: roof === "hip",
      }),
    );
    expect(back.roof).toBe(roof);
    expect(back.guessed).toBe(roof === "hip");
    expect(Math.abs(back.ridge_deg - 135)).toBeLessThan(1);
    expect(Math.abs(back.wall[0] - 200)).toBeLessThan(9);
  }
  expect(roofShapeOf("Mansard", undefined)).toBe("hip");
  expect(roofShapeOf(undefined, 0.2)).toBe("flat");
});

const e = (id: string, over: Partial<SourceEntity> = {}): SourceEntity => ({
  id,
  hidden: false,
  suppressed: false,
  leftOut: false,
  forbidden: false,
  gone: false,
  inside: true,
  ...over,
});

test("the count check gives each missing one its reason, counts what a wire keeps past the edge, and flags the unexplained", () => {
  const source = [
    e("a"),
    e("b", { leftOut: true }),
    e("c", { inside: false }),
    e("d", { suppressed: true, inside: false }),
    e("kept", { inside: false }),
    e("h", { hidden: true }),
    e("f", { forbidden: true }),
    e("g", { gone: true }),
    e("lost"),
  ];
  const c = reconcileKind("poles", source, new Set(["a", "kept"]));
  expect(c).toMatchObject({ source: 9, published: 2, keptForServiceDrop: 1 });
  expect(c.gaps).toEqual({
    hidden: 1,
    duplicate: 1,
    in_road: 1,
    not_redistributable: 1,
    gone: 1,
    past_edge: 1,
    in_town: 0,
    unexplained: 1,
  });
  expect(addsUp(c)).toBe(false);
  expect(describeCount(c)).toContain("1 unexplained");
  const clean = reconcileKind(
    "poles",
    source.filter((x) => x.id !== "lost"),
    new Set(["a", "kept"]),
  );
  expect(addsUp(clean)).toBe(true);
  expect(gapReason(e("z"))).toBeNull();
  // Nothing in the source: zero everywhere, and it adds up.
  expect(addsUp(reconcileKind("trees", [], new Set()))).toBe(true);
});

test("with a ground grid a rough building stands on the ground, 50 m off or not, and keeps its recorded height", () => {
  const recorded = { base: 70, eave: 76, top: 79 };
  const grounded = roughHeights(recorded, 20, true);
  expect(grounded).toEqual({ base: 20, eave: 26, top: 29 });
  // The roof's mean height (what the rough file holds as `top`) is 7.5 m over the ground, as recorded.
  expect((grounded.eave! + grounded.top!) / 2 - grounded.base).toBe(7.5);
  // A building already on the ground does not move.
  expect(roughHeights({ base: 20, eave: 26, top: 29 }, 20, true)).toEqual({ base: 20, eave: 26, top: 29 });
  // A building that records no base stands on the ground with its eave and top as they are.
  expect(roughHeights({ base: undefined, eave: 26, top: 29 }, 20, true)).toEqual({
    base: 20,
    eave: 26,
    top: 29,
  });
  // No base, and a top under the ground it stands on: one storey tall under its recorded roof, never a hole in the ground.
  expect(roughHeights({ base: undefined, eave: 3, top: 5 }, 20, true)).toEqual({
    base: 20,
    eave: 23,
    top: 25,
  });
  expect(roughHeights({ base: undefined, eave: undefined, top: 5 }, 20, true)).toEqual({
    base: 20,
    eave: undefined,
    top: 23,
  });
  // Nothing recorded at all: only the base.
  expect(roughHeights({ base: undefined, eave: undefined, top: undefined }, 20, true)).toEqual({
    base: 20,
    eave: undefined,
    top: undefined,
  });
});

test("with no ground grid the recorded heights stand, and the town's own height fills a missing base", () => {
  expect(roughHeights({ base: 70, eave: 76, top: 79 }, 20, false)).toEqual({ base: 70, eave: 76, top: 79 });
  expect(roughHeights({ base: undefined, eave: 26, top: 29 }, 20, false)).toEqual({
    base: 20,
    eave: 26,
    top: 29,
  });
});

const entry = (id: string) => ({
  id,
  bounds: [0, 0, 1, 1] as [number, number, number, number],
  layers: { buildings: { url: `blobs/${id}.json`, sha256: "0".repeat(64), bytes: 1, count: 1 } },
});

test("a small area's own chunk index is the same with and without a wider area; the wide area's chunks go in its own", () => {
  const small = { slug: "main", chunks: ["0_0", "1_0", "0_1", "1_1"] };
  const wideIds = Array.from({ length: 10 }, (_, i) =>
    Array.from({ length: 10 }, (_, j) => `${i}_${j}`),
  ).flat();
  const wide = { slug: "whole", chunks: wideIds };
  const index = wideIds.map(entry);
  const alone = splitChunkIndex(
    index.filter((c) => small.chunks.includes(c.id)),
    [small],
  );
  const both = splitChunkIndex(index, [small, wide]);
  expect(both.main).toEqual(alone.main);
  expect(JSON.stringify(both.main)).toBe(JSON.stringify(alone.main));
  expect(both.main.map((c) => c.id)).toEqual(["0_0", "0_1", "1_0", "1_1"]);
  expect(both.wide.get("whole")?.length).toBe(96);
  expect(alone.wide.size).toBe(0);
});

test("a chunk with ground that a small area's box reaches stays in the release's index; one with none goes to the wide area", () => {
  const small = { slug: "main", chunks: ["0_0", "2_0"] };
  const wide = {
    slug: "whole",
    chunks: ["1_0", "0_0@whole", "3_5", ...Array.from({ length: 70 }, (_, i) => `${i}_5`)],
  };
  const grounded = (id: string) => ({
    ...entry(id),
    ground: { url: `blobs/${id}-g.bin`, sha256: "0".repeat(64), bytes: 1 },
  });
  const index = [
    grounded("0_0"),
    grounded("1_0"),
    grounded("2_0"),
    entry("0_0@whole"),
    entry("3_5"),
    entry("9_9"),
  ];
  const { main, wide: own } = splitChunkIndex(index, [small, wide]);
  // 1_0 has ground and lies between the small area's chunks: its ground is the small area's.
  expect(main.map((c) => c.id)).toEqual(["0_0", "1_0", "2_0", "9_9"]);
  // The wide area's own slice of a shared cell has no ground: it is the wide area's, not the small area's.
  expect(own.get("whole")?.map((c) => c.id)).toEqual(["0_0@whole", "3_5"]);
});

test("a chunk two wide areas both reach is listed for each of them", () => {
  const ids = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => `${a + i}_0`);
  const [a, b] = [
    { slug: "a", chunks: ids(0, 70) },
    { slug: "b", chunks: ids(50, 120) },
  ];
  const { main, wide } = splitChunkIndex(ids(0, 120).map(entry), [a, b]);
  expect(main).toEqual([]);
  expect(wide.get("a")?.map((c) => c.id)).toEqual(ids(0, 70));
  expect(wide.get("b")?.map((c) => c.id)).toEqual(ids(50, 120));
});
