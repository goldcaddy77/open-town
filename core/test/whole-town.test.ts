// The pieces of a whole-town publish that need no database: a building's rough look and the count check's reasons.
import { expect, test } from "bun:test";
import { packLook, unpackLook } from "@opentown/contracts";
import {
  addsUp,
  describeCount,
  gapReason,
  reconcileKind,
  type SourceEntity,
} from "../src/publish/count-check";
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
