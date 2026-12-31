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
    /** A window's panes, or those of the glass in a door: columns and rows of lights. `top` glass has three by default. */
    grid: z
      .object({ cols: z.number().int().min(1).max(6), rows: z.number().int().min(1).max(6) })
      .strict()
      .optional(),
    /** A board round the opening on the wall's face. */
    casing: z.boolean().default(false),
    /** Shutters either side of a window. */
    shutters: z.enum(["none", "louvered", "panel", "board-batten"]).default("none"),
    /** How wide one shutter is, metres. Not given: 0.4 of the window's width. */
    shutter_w: pos.max(1.5).optional(),
    /** Windows side by side in one frame with a post between them (2: a twin). `w` and `grid` are of them all. */
    units: z.number().int().min(1).max(4).default(1),
    /** Raised panels in a door's leaf (0: a flush leaf). A leaf that is all glass (`full`) shows none. */
    panels: z.number().int().min(0).max(6).default(0),
    /** A door's paint: two homes in one building may have doors of different colours. */
    finish: z.enum(["door", "door2"]).default("door"),
    /** Glass in a door's leaf: a row of small lights at the top, the upper half, or all of it (a storm door). */
    glass: z.enum(["none", "top", "half", "full"]).default("none"),
  })
  .strict()
  .superRefine((o, ctx) => {
    if (o.kind !== "door" && (o.finish !== "door" || o.glass !== "none"))
      ctx.addIssue({
        code: "custom",
        message: `${o.id}: only a door has a second paint or glass in its leaf`,
      });
    if (o.kind !== "window" && (o.units > 1 || o.shutter_w !== undefined || o.shutters !== "none"))
      ctx.addIssue({ code: "custom", message: `${o.id}: only a window has units or shutters` });
    else if (o.shutter_w !== undefined && o.shutters === "none")
      ctx.addIssue({ code: "custom", message: `${o.id}: a shutter's width and no shutters` });
    if (o.grid && (o.kind === "garage_door" || (o.kind === "door" && o.glass === "none")))
      ctx.addIssue({ code: "custom", message: `${o.id}: panes and no glass to hold them` });
    if (o.kind === "window" && o.panels > 0)
      ctx.addIssue({ code: "custom", message: `${o.id}: a window has no panels` });
    if (o.units > 1 && o.grid && o.grid.cols % o.units)
      ctx.addIssue({
        code: "custom",
        message: `${o.id}: ${o.grid.cols} columns of panes do not share out over ${o.units} windows`,
      });
  });

const Block = z
  .object({
    id,
    /** Its left back corner on the ground, not its middle: it runs from `x` to `x + w` and from `z` to `z + d`. */
    x: m,
    z: m,
    w: pos,
    d: pos,
    storeys: z.number().int().min(1).max(3),
    roof: z
      .object({
        kind: z.enum(["gable", "hip", "flat"]),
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
    /** A gutter along each eave, in the trim colour. */
    gutter: z.boolean().default(false),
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

/**
 * A dormer on a sloping side of a block's roof: a small box `w` wide whose front stands `back` metres in from the
 * eave, with one window. `h` is its front wall above the slope.
 */
const Dormer = z
  .object({
    id,
    block: id,
    side: z.enum(SIDES),
    at: frac,
    w: pos.min(0.8).max(12),
    h: pos.min(0.6).max(2.5).default(1.3),
    back: m.min(0).max(4).default(0.6),
    roof: z.enum(["gable", "shed", "hip"]).default("gable"),
    /** How many windows stand side by side in its front. */
    windows: z.number().int().min(1).max(6).default(1),
  })
  .strict();

/** A chimney through a block's roof: its centre as fractions of the block's width and depth, `above` the ridge. */
const Chimney = z
  .object({
    id,
    block: id,
    x: frac,
    z: frac,
    w: pos.max(3).default(0.7),
    d: pos.max(3).default(0.7),
    above: pos.max(3).default(0.7),
  })
  .strict();

/** Where a house number stands on the front. A description gives its text, so houses on a plan differ. */
const NumberMark = z
  .object({
    id,
    block: id,
    side: z.literal("front"),
    at: frac,
    y: pos,
    size: pos.max(1).default(0.17),
    /** Metres out from the wall: a porch's depth, for a number on its post. */
    out: m.min(0).max(6).default(0),
  })
  .strict();

/**
 * A small fixture on a wall: a lamp, a louvred vent, a mailbox, a utility meter, or an air conditioner standing on
 * the ground against it. `y` is the height of its centre above the ground.
 */
const Fixture = z
  .object({
    id,
    kind: z.enum(["light", "vent", "mailbox", "meter", "ac"]),
    block: id,
    side: z.enum(SIDES),
    at: frac,
    y: pos,
    w: pos.default(0.2),
    h: pos.default(0.3),
    /** A vent's paint. */
    paint: z.enum(["shutter", "trim"]).default("shutter"),
  })
  .strict()
  .refine((f) => f.kind === "vent" || f.paint === "shutter", {
    error: (i) => `${(i.input as { id: string }).id}: only a vent has a paint`,
  });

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
    /** Thin upright bars under the handrail. */
    balusters: z.boolean().default(false),
    /** A level platform at the door, metres out from the wall, before the treads go down. */
    landing: m.min(0).max(4).default(0),
    /** How far out from the wall the flight begins: a porch's depth, for steps down from the porch's edge. */
    start: m.min(0).max(6).default(0),
    /**
     * Which way the treads go down: out from the wall, or along it to the left or right as seen from outside. A
     * flight along the wall begins at `at`, and its middle stands `start` metres out from the wall.
     */
    toward: z.enum(["out", "left", "right"]).default("out"),
  })
  .strict();

/** A small roof out from a wall over a door or a garage: `y` is its low edge above the ground, `rise` its slope. */
const Pent = z
  .object({
    id,
    block: id,
    side: z.enum(SIDES),
    from: frac,
    to: frac,
    y: pos,
    depth: pos.max(3).default(0.8),
    rise: pos.max(2).default(0.4),
  })
  .strict();

/**
 * A window outside the storeys: in a gable end (an attic) or low in the wall (a basement). `y` is its bottom edge
 * above the ground. It is laid on the wall, with a board round it.
 */
const WallWindow = z
  .object({
    id,
    block: id,
    side: z.enum(SIDES),
    at: frac,
    y: m.min(0),
    w: pos,
    h: pos,
    grid: z
      .object({ cols: z.number().int().min(1).max(6), rows: z.number().int().min(1).max(6) })
      .strict()
      .optional(),
  })
  .strict();

/**
 * A wall standing in the yard between two points (x, z): `h` tall where it starts and `h_end` where it ends, stepping
 * down (or up) by courses in between.
 */
const YardWall = z
  .object({
    id,
    from: z.tuple([m, m]),
    to: z.tuple([m, m]),
    h: pos.max(3),
    h_end: pos.max(3).optional(),
    thick: pos.max(1).default(0.25),
    finish: z.enum(["stone", "block"]).default("stone"),
  })
  .strict();

/** A path laid flat on the ground between two points (x, z), `w` wide; or a planting bed of bare earth or mulch. */
const Walk = z
  .object({
    id,
    from: z.tuple([m, m]),
    to: z.tuple([m, m]),
    w: pos,
    finish: z.enum(["walk", "bed"]).default("walk"),
  })
  .strict();

/**
 * A garage under the house: the ground in front of a wall drops by `drop_m` over `drive_m` of drive, with a wall
 * to each side, and the door sits in the wall at the low end. A door may rise above the ground as far as the first
 * floor (`floor_m`). The page opens its ground over `x` and `z`.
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
    /** Small panes in a row across the top section of the door. */
    lights: z.number().int().min(0).max(8).default(0),
    /** What the walls beside the drive are made of. */
    walls: z.enum(["stone", "block"]).default("stone"),
    /**
     * The walls beside the drive stand `wall_h_m` above the street's ground at the house and `wall_h_end_m` at the end of
     * the slope, stepping down by courses between, and run level `wall_run_m` on past the end of the slope. `wall_cap`
     * is a course laid on top of every step in its own finish. None given: one level wall that ends with the drive.
     */
    wall_h_m: z.number().finite().optional(),
    wall_h_end_m: z.number().finite().optional(),
    wall_cap: z.enum(["trim", "foundation", "stone", "block"]).optional(),
    wall_run_m: z.number().finite().optional(),
    /** What the wall round the doors is made of. Not given: the house's base, or block. `foundation` is smooth. */
    face: z.enum(["wall", "wall2", "stone", "block", "foundation"]).optional(),
    /**
     * Several doors on one drive, each placed across the garage's width `w` from the left. None: one door, `w` by `h`.
     * With doors, each says its own `h`, `panels` and `lights`, and the garage's `h` is not used.
     */
    doors: z
      .array(
        z
          .object({
            id,
            at: frac,
            w: pos,
            h: pos,
            panels: z.number().int().min(1).max(8).default(4),
            lights: z.number().int().min(0).max(8).default(0),
            /** Two homes may have garage doors of different colours. */
            finish: z.enum(["garage", "garage2"]).default("garage"),
          })
          .strict(),
      )
      .max(4)
      .default([]),
  })
  .strict()
  .refine((g) => !g.doors.length || (g.lights === 0 && g.panels === 4), {
    error: (i) =>
      `${(i.input as { id: string }).id}: it lists its doors, so lights and panels are said of each door`,
  })
  .refine((q) => [q.wall_h_m, q.wall_h_end_m].every((v) => v === undefined || (v >= 0.1 && v <= 3)), {
    error: (i) =>
      `${(i.input as { id: string }).id}: wall_h_m and wall_h_end_m are between 0.1 and 3 m, above the street`,
  })
  .refine((q) => q.wall_run_m === undefined || (q.wall_run_m >= 0 && q.wall_run_m <= 20), {
    error: (i) => `${(i.input as { id: string }).id}: wall_run_m is between 0 and 20 m`,
  });

/**
 * A downspout: a round pipe from the gutter to the ground, `at` along a wall (0 or 1 is its corner). `run_m` is a length
 * of pipe lying on the ground at its base, out from the wall; none is given: the pipe ends at the ground.
 */
const Downspout = z
  .object({
    id,
    block: id,
    side: z.enum(SIDES),
    at: frac,
    run_m: m.min(0).max(6).default(0),
  })
  .strict();

/** A vent pipe standing through a roof slope at (x, z) in the plan's frame, `h_m` above the roof. */
const RoofVent = z.object({ id, block: id, x: m, z: m, h_m: pos.max(2).default(0.45) }).strict();

/**
 * The electric service on a wall: a conduit from `from_m` above the ground up past the eave, with a cap on top. The
 * wire from there to the pole belongs to the town and is not drawn.
 */
const Service = z
  .object({ id, block: id, side: z.enum(SIDES), at: frac, from_m: m.min(0.3).max(3).default(1.2) })
  .strict();

/** A low light standing in the yard at (x, z), `h_m` tall. It has no glow at night. */
const PathLight = z.object({ id, x: m, z: m, h_m: pos.min(0.2).max(1.5).default(0.6) }).strict();

/**
 * A round metal grate lying in a garage's sunken drive, `out_m` from the house along the drive and `at` across its
 * width, `r_m` in radius.
 */
const Drain = z
  .object({
    id,
    garage: id,
    at: frac.default(0.5),
    out_m: pos.default(1),
    r_m: pos.min(0.1).max(0.6).default(0.25),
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
    railing: z.boolean().default(true),
    /** Its roof: flat, a gable facing out, or a slope down from the wall. `rise` is how far a sloped one climbs. */
    roof: z.enum(["flat", "gable", "shed"]).default("flat"),
    rise: pos.max(3).default(0.7),
    /** What closes the space under its floor: nothing seen (solid), or a lattice. */
    under: z.enum(["solid", "lattice"]).default("solid"),
    /** Where its railing opens for the steps. Not given: the middle of its outer edge. */
    entry: z
      .object({ edge: z.enum(["out", "left", "right"]).default("out"), at: frac.default(0.5), w: pos.max(4) })
      .strict()
      .optional(),
  })
  .strict()
  .refine((q) => q.roof !== "flat" || q.rise === 0.7, {
    error: (i) => `${(i.input as { id: string }).id}: a flat roof does not rise`,
  });

const Yard = z
  .object({
    fence: z
      .object({
        side: z.enum(SIDES),
        setback: pos,
        height: pos.default(1.1),
        style: z.enum(["picket", "chain-link"]).default("picket"),
        /** How far it runs on past the start and the end of its side; the side runs left to right as seen from outside (front to back on "right", back to front on "left"). */
        run_start_m: z.number().finite().optional(),
        run_end_m: z.number().finite().optional(),
        post_gap: pos.default(2),
        /** Gates in the fence: where (a fraction along it), how wide, and whether it stands open. */
        gates: z
          .array(z.object({ at: frac, w: pos.min(0.4), open: z.boolean().default(false) }).strict())
          .default([]),
      })
      .strict()
      .refine((f) => [f.run_start_m, f.run_end_m].every((v) => v === undefined || (v >= 0 && v <= 30)), {
        error: "the fence: run_start_m and run_end_m are between 0 and 30 m",
      })
      .optional(),
    trees: z
      .array(
        z
          .object({
            id,
            x: m,
            z: m,
            height: pos,
            /** Its leaves: the first leaf colour or the second. */
            finish: z.enum(["leaf", "leaf2"]).default("leaf"),
          })
          .strict(),
      )
      .default([]),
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
    /** A round shrub, `size` across; under half a metre, a low loose tuft. */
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
    dormers: z.array(Dormer).default([]),
    chimneys: z.array(Chimney).default([]),
    numbers: z.array(NumberMark).default([]),
    fixtures: z.array(Fixture).default([]),
    steps: z.array(Steps).default([]),
    walks: z.array(Walk).default([]),
    garages: z.array(Garage).default([]),
    pents: z.array(Pent).default([]),
    wall_windows: z.array(WallWindow).default([]),
    yard_walls: z.array(YardWall).default([]),
    downspouts: z.array(Downspout).default([]),
    roof_vents: z.array(RoofVent).default([]),
    services: z.array(Service).default([]),
    path_lights: z.array(PathLight).default([]),
    drains: z.array(Drain).default([]),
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
      ...p.dormers,
      ...p.chimneys,
      ...p.numbers,
      ...p.fixtures,
      ...p.steps,
      ...p.walks,
      ...p.garages,
      ...p.garages.flatMap((g) => g.doors),
      ...p.pents,
      ...p.wall_windows,
      ...p.yard_walls,
      ...p.downspouts,
      ...p.roof_vents,
      ...p.services,
      ...p.path_lights,
      ...p.drains,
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
      ...p.dormers,
      ...p.chimneys,
      ...p.numbers,
      ...p.fixtures,
      ...p.steps,
      ...p.garages,
      ...p.pents,
      ...p.wall_windows,
      ...p.downspouts,
      ...p.roof_vents,
      ...p.services,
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
    for (const x of p.drains)
      if (!p.garages.some((g) => g.id === x.garage))
        ctx.addIssue({ code: "custom", message: `${x.id}: no sunken drive: there is no garage ${x.garage}` });
    for (const q of [...p.porches, ...p.pents])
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
  "door2",
  "chimney",
  "garage2",
  "bed",
] as const;

export const Description = z
  .object({
    v: z.literal(1),
    plan: id,
    storey_m: pos.min(2.2).max(4).default(2.8),
    /** The first floor above the ground. A house raised over a garage or a high foundation stands well up. */
    floor_m: m.min(0).max(2.5).default(0.2),
    /** Where the siding starts above the ground, when it runs down past the first floor. Not given: at `floor_m`. */
    siding_from_m: m.min(0).max(2.5).optional(),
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
        /** The second door paint; the first when not given. */
        door2: Hex.optional(),
        chimney: Hex.default("#8a4b3c"),
        /** The second garage door paint; the first when not given. */
        garage2: Hex.optional(),
        bed: Hex.default("#4b3b30"),
        /** Mailboxes, roof vent pipes, path light posts and drains. */
        metal: Hex.default("#26272a"),
        /** Meters, air conditioners and electric service. */
        utility: Hex.default("#a3a6a6"),
      })
      .strict(),
    /** What each finish looks like close up, by the patterns finished models draw. A finish not listed is plain. */
    pattern: z.partialRecord(z.enum(PAINTED), z.enum(PATTERNS)).default({}),
    trees: z
      .object({
        leaf: Hex.default("#4f7a3c"),
        trunk: Hex.default("#5a4632"),
        /** The second leaf colour; the first when not given. */
        leaf2: Hex.optional(),
      })
      .strict()
      .default({
        leaf: "#4f7a3c",
        trunk: "#5a4632",
      }),
    /** The hedge and shrub leaf colour; the tree leaf colour when not given. */
    hedge: Hex.optional(),
    /** The text of each house number the plan places, by its id. */
    numbers: z.record(id, z.string().min(1).max(6)).default({}),
    /** Finishes nobody saw: a tap on one says estimated, whatever the rest of the house is known by. */
    estimated: z.array(z.string().min(1)).default([]),
    /** Surfaces behind this z (metres, the plan's frame) were in no photo: a tap calls them estimated. */
    seen_from_z: m.optional(),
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
