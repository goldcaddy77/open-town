// The two formats a house is made from, both checked when read.
//  - A plan is the shape houses share: blocks (footprint and storeys), a roof per block, openings per wall,
//    porch and yard pieces. A new shape is a new plan written as data, never a new script.
//  - A description is one house on a plan: its colours, sizes and choices (a few dozen values).
import { z } from "zod";

export const SIDES = ["front", "back", "left", "right"] as const;
export type CompilerSide = (typeof SIDES)[number];

const m = z.number().finite();
const pos = m.positive();
const frac = m.min(0).max(1);
const id = z.string().regex(/^[a-z][a-z0-9_.-]*$/);

const Opening = z.object({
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
});

const Block = z.object({
  id,
  x: m,
  z: m,
  w: pos,
  d: pos,
  storeys: z.number().int().min(1).max(3),
  roof: z.object({
    kind: z.enum(["gable", "flat"]),
    /** The axis a gable's ridge runs along. */
    ridge: z.enum(["x", "z"]).default("x"),
    overhang: m.min(0).max(1.5).default(0.4),
  }),
});

const Porch = z.object({
  id,
  block: id,
  side: z.enum(SIDES),
  from: frac,
  to: frac,
  depth: pos,
  posts: z.number().int().min(2).max(12).default(3),
});

const Yard = z.object({
  fence: z
    .object({ side: z.enum(SIDES), setback: pos, height: pos.default(1.1), post_gap: pos.default(2) })
    .optional(),
  trees: z.array(z.object({ id, x: m, z: m, height: pos })).default([]),
});

export const Plan = z
  .object({
    v: z.literal(1),
    id,
    blocks: z.array(Block).min(1),
    openings: z.array(Opening).default([]),
    porches: z.array(Porch).default([]),
    yard: Yard.default({ trees: [] }),
  })
  .superRefine((p, ctx) => {
    const ids = new Set<string>();
    const blocks = new Set(p.blocks.map((b) => b.id));
    for (const it of [...p.blocks, ...p.openings, ...p.porches, ...p.yard.trees]) {
      if (ids.has(it.id)) ctx.addIssue({ code: "custom", message: `duplicate id ${it.id}` });
      ids.add(it.id);
    }
    for (const it of [...p.openings, ...p.porches]) {
      if (!blocks.has(it.block)) ctx.addIssue({ code: "custom", message: `${it.id}: no block ${it.block}` });
    }
    for (const o of p.openings) {
      const b = p.blocks.find((x) => x.id === o.block);
      if (b && o.storey >= b.storeys)
        ctx.addIssue({ code: "custom", message: `${o.id}: no storey ${o.storey}` });
    }
    for (const q of p.porches)
      if (q.to <= q.from) ctx.addIssue({ code: "custom", message: `${q.id}: to <= from` });
  });
export type Plan = z.infer<typeof Plan>;

const Hex = z.string().regex(/^#[0-9a-f]{6}$/i);

export const Description = z.object({
  v: z.literal(1),
  plan: id,
  storey_m: pos.min(2.2).max(4).default(2.8),
  floor_m: m.min(0).max(0.5).default(0.2),
  roof_pitch_deg: m.min(5).max(60).default(30),
  finish: z.object({
    wall: Hex,
    trim: Hex,
    roof: Hex,
    door: Hex,
    foundation: Hex.default("#8d8a84"),
    porch: Hex.default("#7b6a58"),
    fence: Hex.default("#f4f2ec"),
    garage: Hex.optional(),
  }),
  trees: z.object({ leaf: Hex.default("#4f7a3c"), trunk: Hex.default("#5a4632") }).default({
    leaf: "#4f7a3c",
    trunk: "#5a4632",
  }),
});
export type Description = z.infer<typeof Description>;

/** Read a plan or a description from untrusted JSON; throws with every problem listed. */
export function readPlan(raw: unknown): Plan {
  return Plan.parse(raw);
}
export function readDescription(raw: unknown): Description {
  return Description.parse(raw);
}
