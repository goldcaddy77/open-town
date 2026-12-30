// The two formats a house is made from, both checked when read.
//  - A plan is the shape houses share: blocks (footprint and storeys), a roof per block, openings per wall,
//    porch and yard pieces. A new shape is a new plan written as data, never a new script.
//  - A description is one house on a plan: its colours, sizes and choices (a few dozen values).
import { PATTERNS } from "@opentown/contracts";
import { z } from "zod";

export const SIDES = ["front", "back", "left", "right"] as const;
export type CompilerSide = (typeof SIDES)[number];

const m = z.number().finite();
const pos = m.positive();
const frac = m.min(0).max(1);
const id = z.string().regex(/^[a-z][a-z0-9_.-]*$/);

/**
 * The finishes a house is painted in. Every part of a plan names one of these, and a description gives each a
 * colour and (optionally) a pattern. The list is closed: a plan naming another is refused when read.
 */
export const WALL_FINISHES = ["wall", "wall2", "stone", "block"] as const;
export type WallFinish = (typeof WALL_FINISHES)[number];
const wallFinish = z.enum(WALL_FINISHES);

const Opening = z
  .object({
    id,
    kind: z.enum(["window", "door", "garage_door"]),
    block: id,
    side: z.enum(SIDES),
    storey: z.number().int().min(0),
    /** Centre along the wall, as a fraction of its length, from the left as seen from outside. */
    at: frac,
    w: pos,
    h: pos,
    /** Height of the bottom edge above the storey floor. */
    sill: m.min(0).default(0),
    /** A window's panes: columns and rows of lights (a door ignores it). */
    grid: z
      .object({ cols: z.number().int().min(1).max(6), rows: z.number().int().min(1).max(6) })
      .strict()
      .optional(),
    /** A board round the opening on the wall's face. */
    casing: z.boolean().default(false),
    /** Shutters either side of a window. */
    shutters: z.enum(["none", "louvered", "panel", "board-batten"]).default("none"),
    /** Raised panels in a door's leaf (0: a flush leaf). */
    panels: z.number().int().min(0).max(6).default(0),
  })
  .strict();

const Block = z
  .object({
    id,
    x: m,
    z: m,
    w: pos,
    d: pos,
    storeys: z.number().int().min(1).max(3),
    roof: z
      .object({
        kind: z.enum(["gable", "flat"]),
        /** The axis a gable's ridge runs along. */
        ridge: z.enum(["x", "z"]).default("x"),
        overhang: m.min(0).max(1.5).default(0.4),
      })
      .strict(),
    /** What the walls of the ground storey are finished in, and (by default) of the storeys above. */
    base: wallFinish.default("wall"),
    upper: wallFinish.optional(),
    /** The gable ends: by default the finish of the top storey. */
    gable: wallFinish.optional(),
    /** Boards up the four corners of the block, and a board round it under the eave. */
    corner_trim: z.boolean().default(false),
    eave_trim: z.boolean().default(false),
  })
  .strict();

/** A smaller gable that cuts across a block's roof: `at` runs along the ridge, `w` is its width. */
const CrossGable = z
  .object({
    id,
    block: id,
    side: z.enum(SIDES),
    at: frac,
    w: pos,
    /** How far it reaches from the eave toward the ridge, as a fraction of the roof's slope run. */
    reach: z.number().min(0.2).max(1).default(0.6),
  })
  .strict();

/** A small fixture on a wall: a lamp, or a louvred vent. `y` is the height of its centre above the ground. */
const Fixture = z
  .object({
    id,
    kind: z.enum(["light", "vent"]),
    block: id,
    side: z.enum(SIDES),
    at: frac,
    y: pos,
    w: pos.default(0.2),
    h: pos.default(0.3),
  })
  .strict();

/** Steps up to a door: `treads` boxes rising to `rise` metres, `out` metres deep in all, with an optional rail. */
const Steps = z
  .object({
    id,
    block: id,
    side: z.enum(SIDES),
    at: frac,
    w: pos,
    rise: pos,
    treads: z.number().int().min(1).max(12),
    out: pos,
    railing: z.boolean().default(false),
  })
  .strict();

/** A path laid flat on the ground between two points (x, z), `w` wide. */
const Walk = z.object({ id, from: z.tuple([m, m]), to: z.tuple([m, m]), w: pos }).strict();

/**
 * A garage under the house: the ground in front of a wall drops by `drop_m` over `drive_m` of drive, with a wall
 * to each side, and the door sits in the wall at the low end. The page opens its ground over `x` and `z`.
 */
const Garage = z
  .object({
    id,
    block: id,
    /** The drive slopes out of the front wall; a garage on any other side is refused rather than put on the front. */
    side: z.literal("front"),
    at: frac,
    w: pos,
    h: pos,
    drop_m: m.min(0.15).max(4),
    drive_m: pos.max(30),
    /** Paving that runs on, level, from the end of the drive to the street. */
    apron_m: m.min(0).max(20).default(0),
    panels: z.number().int().min(1).max(8).default(4),
  })
  .strict();

const Porch = z
  .object({
    id,
    block: id,
    side: z.enum(SIDES),
    from: frac,
    to: frac,
    depth: pos,
    posts: z.number().int().min(2).max(12).default(3),
  })
  .strict();

const Yard = z
  .object({
    fence: z
      .object({
        side: z.enum(SIDES),
        setback: pos,
        height: pos.default(1.1),
        post_gap: pos.default(2),
        /** Gates in the fence: where (a fraction along it), how wide, and whether it stands open. */
        gates: z
          .array(z.object({ at: frac, w: pos.min(0.4), open: z.boolean().default(false) }).strict())
          .default([]),
      })
      .strict()
      .optional(),
    trees: z.array(z.object({ id, x: m, z: m, height: pos }).strict()).default([]),
    /** A clipped hedge along a path of (x, z) points. */
    hedges: z
      .array(
        z
          .object({
            id,
            path: z
              .array(z.tuple([m, m]))
              .min(2)
              .max(24),
            height: pos.max(3).default(1.2),
            width: pos.max(2).default(0.7),
          })
          .strict(),
      )
      .default([]),
    /** A round shrub, `size` across. */
    shrubs: z.array(z.object({ id, x: m, z: m, size: pos.max(3) }).strict()).default([]),
  })
  .strict();

export const Plan = z
  .object({
    v: z.literal(1),
    id,
    blocks: z.array(Block).min(1),
    openings: z.array(Opening).default([]),
    porches: z.array(Porch).default([]),
    cross_gables: z.array(CrossGable).default([]),
    fixtures: z.array(Fixture).default([]),
    steps: z.array(Steps).default([]),
    walks: z.array(Walk).default([]),
    garages: z.array(Garage).default([]),
    yard: Yard.default({ trees: [], hedges: [], shrubs: [] }),
  })
  .strict()
  .superRefine((p, ctx) => {
    const ids = new Set<string>();
    const blocks = new Set(p.blocks.map((b) => b.id));
    const items = [
      ...p.blocks,
      ...p.openings,
      ...p.porches,
      ...p.cross_gables,
      ...p.fixtures,
      ...p.steps,
      ...p.walks,
      ...p.garages,
      ...p.yard.trees,
      ...p.yard.hedges,
      ...p.yard.shrubs,
    ];
    for (const it of items) {
      if (ids.has(it.id)) ctx.addIssue({ code: "custom", message: `duplicate id ${it.id}` });
      ids.add(it.id);
    }
    for (const it of [
      ...p.openings,
      ...p.porches,
      ...p.cross_gables,
      ...p.fixtures,
      ...p.steps,
      ...p.garages,
    ]) {
      if (!blocks.has(it.block)) ctx.addIssue({ code: "custom", message: `${it.id}: no block ${it.block}` });
    }
    for (const o of p.openings) {
      const b = p.blocks.find((x) => x.id === o.block);
      if (b && o.storey >= b.storeys)
        ctx.addIssue({ code: "custom", message: `${o.id}: no storey ${o.storey}` });
    }
    for (const g of p.cross_gables) {
      const b = p.blocks.find((x) => x.id === g.block);
      if (b && b.roof.kind !== "gable")
        ctx.addIssue({ code: "custom", message: `${g.id}: block ${g.block} has no gable roof` });
    }
    for (const q of p.porches)
      if (q.to <= q.from) ctx.addIssue({ code: "custom", message: `${q.id}: to <= from` });
  });
export type Plan = z.infer<typeof Plan>;

const Hex = z.string().regex(/^#[0-9a-f]{6}$/i);

/** The names a description's `pattern` may give a pattern to: every finish a house is painted in. */
const PAINTED = [
  "wall",
  "wall2",
  "stone",
  "block",
  "trim",
  "roof",
  "door",
  "shutter",
  "foundation",
  "porch_floor",
  "garage",
  "walk",
  "drive",
] as const;

export const Description = z
  .object({
    v: z.literal(1),
    plan: id,
    storey_m: pos.min(2.2).max(4).default(2.8),
    floor_m: m.min(0).max(0.5).default(0.2),
    roof_pitch_deg: m.min(5).max(60).default(30),
    finish: z
      .object({
        wall: Hex,
        trim: Hex,
        roof: Hex,
        door: Hex,
        foundation: Hex.default("#8d8a84"),
        porch: Hex.default("#7b6a58"),
        fence: Hex.default("#f4f2ec"),
        garage: Hex.optional(),
        /** A second wall finish (shingle over clapboard, say), stone and block. Each falls back to a plain grey or the wall. */
        wall2: Hex.optional(),
        stone: Hex.default("#8c8a86"),
        block: Hex.default("#9a9a96"),
        shutter: Hex.optional(),
        light: Hex.default("#fff1c4"),
        walk: Hex.default("#b9b6ae"),
        drive: Hex.default("#6b6b6b"),
      })
      .strict(),
    /** What each finish looks like close up, by the patterns finished models draw. A finish not listed is plain. */
    pattern: z.partialRecord(z.enum(PAINTED), z.enum(PATTERNS)).default({}),
    trees: z
      .object({ leaf: Hex.default("#4f7a3c"), trunk: Hex.default("#5a4632") })
      .strict()
      .default({
        leaf: "#4f7a3c",
        trunk: "#5a4632",
      }),
    /** The hedge and shrub leaf colour; the tree leaf colour when not given. */
    hedge: Hex.optional(),
  })
  .strict();
export type Description = z.infer<typeof Description>;

/** Read a plan or a description from untrusted JSON; throws with every problem listed. */
export function readPlan(raw: unknown): Plan {
  return Plan.parse(raw);
}
export function readDescription(raw: unknown): Description {
  return Description.parse(raw);
}
