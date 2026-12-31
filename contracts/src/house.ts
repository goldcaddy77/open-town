// A house written down part by part. One closed vocabulary of parts, stored as a map of entries and
// merged entry by entry. Frames: sides are seen from the street facing the house; on every side `u`
// runs in metres from the side's left end as seen by someone outside facing that wall, `v` runs up from
// the first floor level (negative below it), `w` and `h` are metres.
import { z } from "zod";
import { CONFIDENCE, METHODS } from "./vocab";

export const SIDES = ["front", "right", "back", "left"] as const;
export type Side = (typeof SIDES)[number];
const side = z.enum(SIDES);

export const FINISH_ROLES = [
  "wall",
  "trim",
  "door",
  "shutter",
  "roof",
  "foundation",
  "porch_floor",
  "railing",
  "garage",
] as const;
export type FinishRole = (typeof FINISH_ROLES)[number];
const role = z.enum(FINISH_ROLES);

export const FIXTURE_TYPES = [
  "meter",
  "service_attach",
  "downspout",
  "hose",
  "wall_mailbox",
  "condenser",
] as const;

/** Part ids are slugs given once and never renumbered: `front.f2.w3`. */
export const partId = z.string().regex(/^[a-z0-9][a-z0-9_-]*(\.[a-z0-9_-]+)*$/, "dotted lowercase id");

const m = z.number().finite();
const pos = z.number().finite().positive();
const turning = z.enum(["straight", "left", "right"]);

/** Where a part sits on a side. */
const spot = {
  id: partId,
  side,
  u: m,
  v: m,
  w: pos,
  h: pos,
};
const spotless = { id: partId, side };

export const PART_SHAPES = {
  side: z.object({ ...spotless, described: z.boolean().default(true) }),
  wall: z.object({
    ...spotless,
    material: z.string().min(1),
    exposure_m: pos.optional(),
    bands: z.array(z.object({ v: m, h: pos, material: z.string().min(1) })).default([]),
    finish: role.default("wall"),
  }),
  window: z.object({
    ...spot,
    type: z.string().min(1),
    units: z.number().int().min(1).default(1),
    lites: z.string().optional(),
    trim: z.boolean().default(true),
    sill: z.boolean().default(true),
    shutters: z.boolean().default(false),
    /** How wide one shutter is, metres. Not given: 0.4 of the window's width. */
    shutter_w: pos.max(1.5).optional(),
    finish: role.default("trim"),
  }),
  door: z.object({
    ...spot,
    type: z.string().min(1),
    glass: z.boolean().default(false),
    sidelights: z.enum(["none", "left", "right", "both"]).default("none"),
    transom: z.boolean().default(false),
    finish: role.default("door"),
  }),
  garage_door: z.object({
    ...spot,
    panels: z.number().int().min(1),
    glass_row: z.boolean().default(false),
    finish: role.default("garage"),
  }),
  steps: z.object({
    ...spot,
    rise_m: pos,
    run: turning.default("straight"),
    railing: z.enum(["none", "left", "right", "both"]).default("none"),
    /** A level platform at the door, metres out from the wall. */
    landing_m: z.number().finite().min(0).default(0),
    finish: role.default("porch_floor"),
  }),
  porch: z.object({
    ...spot,
    depth_m: pos,
    floor: z.string().optional(),
    roof_form: z.string().optional(),
    posts: z.number().int().min(0).default(0),
    railing: z.boolean().default(false),
    skirt: z.boolean().default(false),
    enclosed: z.boolean().default(false),
    /**
     * How far the wall behind the porch is set back from the town's outline, metres, over the porch's width.
     * The porch's `depth_m` is then measured from the set-back wall. Not given: the wall stays on the outline.
     */
    wall_back_m: pos.optional(),
    finish: role.default("porch_floor"),
  }),
  deck: z.object({
    ...spot,
    depth_m: pos,
    floor: z.string().optional(),
    posts: z.number().int().min(0).default(0),
    railing: z.boolean().default(false),
    skirt: z.boolean().default(false),
    /** Stairs down to the ground on one edge, as seen from outside facing the wall; the railing leaves a gap there. Not given: none. */
    steps: z.enum(["front", "left", "right"]).optional(),
    finish: role.default("porch_floor"),
  }),
  bay: z.object({ ...spot, depth_m: pos, form: z.enum(["square", "canted", "round"]).default("square") }),
  overhang: z.object({ ...spot, depth_m: pos }),
  roof: z.object({
    id: partId,
    side: side.optional(),
    form: z.string().min(1),
    ridge: z.enum(["along", "across"]).default("along"),
    overhang_m: z.number().finite().min(0).default(0),
    cover: z.string().optional(),
    finish: role.default("roof"),
  }),
  cross_gable: z.object({ ...spot, depth_m: pos, ridge: z.enum(["along", "across"]).default("across") }),
  dormer: z.object({ ...spot, form: z.string().min(1), depth_m: pos.optional() }),
  gable: z.object({
    ...spot,
    treatment: z.string().optional(),
    returns: z.boolean().default(false),
    vent: z.boolean().default(false),
  }),
  trim: z.object({
    ...spotless,
    element: z.enum(["corner_boards", "frieze", "water_table", "rake", "fascia"]),
    finish: role.default("trim"),
  }),
  chimney: z.object({
    ...spot,
    material: z.string().optional(),
    /** How far the stack's centre stands behind the wall, metres: it then rises through the roof. Not given: on the wall. */
    in_m: pos.optional(),
  }),
  /** A panel lying on the roof: `u` and `w` along the wall under the slope, `in_m` from the wall to its lower edge and `depth_m` up the slope, both in plan. */
  solar: z.object({ id: partId, side, u: m, w: pos, in_m: z.number().finite().min(0), depth_m: pos }),
  vent: z.object({ ...spot, type: z.string().optional() }),
  light: z.object({ ...spot, type: z.string().optional() }),
  number_plate: z.object({ ...spot }),
  fixture: z.object({ ...spot, type: z.enum(FIXTURE_TYPES) }),
  finish: z.object({
    id: partId,
    side: side.optional(),
    role,
    color: z.string().min(1),
    material: z.string().optional(),
  }),
} as const;

export const PART_KINDS = Object.keys(PART_SHAPES) as (keyof typeof PART_SHAPES)[];
export type PartKind = keyof typeof PART_SHAPES;

// The schemas are built from the shapes at run time; the types are spelled out per kind so that
// `part.kind === "window"` narrows.
type Shapes = typeof PART_SHAPES;
export type Part = { [K in PartKind]: z.infer<Shapes[K]> & { kind: K } }[PartKind];
export type PartialPart = { [K in PartKind]: Partial<z.infer<Shapes[K]>> & { kind: K } }[PartKind];

const full = (k: PartKind) => PART_SHAPES[k].extend({ kind: z.literal(k) }).strict();
const union = (make: (k: PartKind) => z.ZodObject) =>
  z.discriminatedUnion("kind", PART_KINDS.map(make) as unknown as [z.ZodObject, ...z.ZodObject[]]);
export const Part = union(full) as unknown as z.ZodType<Part>;

/** One entry's patch: any subset of a part's fields, and always its kind. */
export const PartialPart = union((k) =>
  PART_SHAPES[k]
    .partial()
    .extend({ kind: z.literal(k) })
    .strict(),
) as unknown as z.ZodType<PartialPart>;

/**
 * A patch that holds only placement (`u`, `v`, `w`, `h`). It has no `kind`: another claim for the same entry gives
 * it, and with none anywhere the entry is dropped and listed. Unknown fields stay refused.
 */
export const Placement = z
  .object({ u: m.optional(), v: m.optional(), w: pos.optional(), h: pos.optional() })
  .strict()
  .refine((o) => Object.keys(o).length > 0, "a placement names at least one of u, v, w, h");

/** "Looked at on this home, same as the plan": the hash of the plan part it was checked against. */
export const Agrees = z.object({ agrees: z.string().min(1) }).strict();
/** A claim's value under `form.parts`: entry key to a patch, or `null` for "not there". */
export const PartsClaim = z.record(z.string().min(1), z.union([PartialPart, Placement, Agrees, z.null()]));
export type PartsClaim = z.infer<typeof PartsClaim>;

/** A home's box: its share of the building's front, and its first floor above the building's base. */
export const HomeFrame = z.object({
  u0_m: m,
  width_m: pos,
  first_floor_m: m,
  /** Sides of this home that face outside; a part on any other side is on a party wall. */
  exposed: z.array(side).default([...SIDES]),
});
export type HomeFrame = z.infer<typeof HomeFrame>;
export const FormFrame = z.record(z.string().min(1), HomeFrame);
export const PlanRef = z.record(z.string().min(1), z.object({ plan: z.string().min(1) }));
export const PlanMirror = z.record(z.string().min(1), z.boolean());
export const PlanSize = z.object({ scope: z.enum(["home", "building"]), width_m: pos, depth_m: pos });
export type PlanSize = z.infer<typeof PlanSize>;

const method = z.enum(METHODS);
/** `[how existence is known, confidence, source, origin (own or plan), how position is known if weaker]`. */
export const PartProvenance = z.tuple([
  method,
  z.enum(CONFIDENCE),
  z.string().min(1).nullable(),
  z.enum(["own", "plan"]),
  method.optional(),
]);
export const House = z.object({
  v: z.literal(1),
  /** The building box in metres, so a side can be drawn without the footprint. */
  box: z.object({ width_m: pos, depth_m: pos }).optional(),
  homes: z.array(
    z.object({
      home: z.string().min(1),
      plan: z.string().nullable(),
      mirror: z.boolean(),
      fit: z.enum(["good", "poor"]).nullable(),
      /** True when the home is the mirror image of its plan only by assumption (an estimated mirror claim). */
      mirror_assumed: z.boolean().optional(),
      /** Plan part ids this home has looked at and found the same as the plan (`agrees` matched). */
      checked: z.array(z.string()).optional(),
      exposed: z.array(side).default([...SIDES]),
      /** The home's box, carried with the published value (`form.frame` itself is not published). */
      frame: HomeFrame.omit({ exposed: true }).optional(),
    }),
  ),
  /** `home` names the home a part belongs to; without it the engine finds it from the part's place. */
  parts: z.array(
    z.object({
      home: z.string().min(1).optional(),
      part: Part,
      p: PartProvenance,
      /** The day a photo check or a visit was made, as `YYYY-MM-DD`, when the claim carries one. */
      as_of: z.string().min(1).optional(),
    }),
  ),
  issues: z.array(
    z.object({
      code: z.string().min(1),
      home: z.string().optional(),
      id: z.string().optional(),
      message: z.string(),
      /** True on a dropped part that a confirmed claim describes: a release holding one is refused. */
      confirmed: z.boolean().optional(),
    }),
  ),
});
export type House = z.infer<typeof House>;

/** Two sides swap under a mirror; front and back stay. */
export const mirrorSide = (s: Side): Side => (s === "left" ? "right" : s === "right" ? "left" : s);

const flip = <T extends string>(v: T | undefined): T | undefined =>
  v === undefined ? v : ((v === "left" ? "right" : v === "right" ? "left" : v) as T);

/**
 * The mirror image of a part. `length` is the length of the side it lands on (width for front and back,
 * depth for left and right). `u` maps to `length - u - w`; sides, turning steps, a deck's stair edge, sidelights and railings swap.
 */
export function mirrorPart<P extends PartialPart>(part: P, length: number): P {
  const out: Record<string, unknown> = { ...part };
  const p = part as Record<string, unknown>;
  if (typeof p.side === "string") out.side = mirrorSide(p.side as Side);
  if (typeof p.u === "number") {
    if (typeof p.w !== "number") throw new Error("cannot mirror a part with u but no w");
    out.u = length - p.u - p.w;
  }
  for (const k of ["run", "sidelights", "railing", "steps"])
    if (typeof p[k] === "string") out[k] = flip(p[k] as string);
  return out as P;
}

/**
 * A home's span of the building front, as today's `homes` store it (0 to 1, running right to left as seen
 * from the street), as `u` and width on a side of the building box of width `W`.
 * Front: `u0 = W * (1 - span[1])`. Back: `W - u0 - width`.
 */
export function spanToU(
  span: readonly [number, number],
  W: number,
  on: "front" | "back" = "front",
): { u0_m: number; width_m: number } {
  const width_m = W * (span[1] - span[0]);
  const front = W * (1 - span[1]);
  return { u0_m: on === "front" ? front : W - front - width_m, width_m };
}

/** Parts on a side the home does not expose (a party wall) are dropped and listed. */
export function dropHidden<T extends { id: string; side?: Side | undefined }>(
  parts: readonly T[],
  exposed: readonly Side[],
): { kept: T[]; issues: { code: string; id: string; message: string }[] } {
  const kept: T[] = [];
  const issues: { code: string; id: string; message: string }[] = [];
  for (const p of parts) {
    if (p.side === undefined || exposed.includes(p.side)) kept.push(p);
    else
      issues.push({
        code: "part_on_party_wall",
        id: p.id,
        message: `part ${p.id} is on the ${p.side} side, which is a party wall`,
      });
  }
  return { kept, issues };
}

/**
 * Merge patches (strongest first) field by field. A null strongest patch means absent. A null further down
 * ends the merge (weaker patches are ignored), and so does a patch of another kind. Result must pass the
 * full schema.
 */
export function mergePatches(
  patches: readonly (PartialPart | null)[],
): { part: Part } | { part: null; absent: true } | { part: null; error: string } {
  if (patches.length && patches[0] === null) return { part: null, absent: true };
  const used: PartialPart[] = [];
  for (const patch of patches) {
    if (patch === null || (used[0] && patch.kind !== used[0].kind)) break;
    used.push(patch);
  }
  const merged: Record<string, unknown> = {};
  for (const patch of used.reverse())
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) merged[k] = v;
  const r = Part.safeParse(merged);
  return r.success
    ? { part: r.data }
    : { part: null, error: r.error.issues.map((i) => i.message).join("; ") };
}

const evidence = {
  method: z.enum(METHODS),
  confidence: z.enum(CONFIDENCE),
  source_key: z.string().nullable().optional(),
};
const fileClaim = z.object({
  id: z.string().min(1),
  value: PartsClaim,
  method: z.enum(METHODS),
  confidence: z.enum(CONFIDENCE),
  precedence: z.number().default(100),
  as_of: z.string().nullable().default(null),
  source_key: z.string().nullable().default(null),
  origin: z.enum(["own", "plan", "estimator"]).default("own"),
});
const filePlan = z.object({ claims: z.array(fileClaim), size: PlanSize.optional() });
/** The input of `opentown house check | compose | elevation | review`: one building on a file, no database. */
export const HouseFile = z.object({
  box: z.object({
    width_m: pos,
    depth_m: pos,
    finishes: z
      .record(
        z.string(),
        z.object({ color: z.string().min(1), material: z.string().optional(), method: method.optional() }),
      )
      .optional(),
  }),
  frames: z.record(z.string(), HomeFrame),
  own: z.array(fileClaim).default([]),
  plans: z.record(z.string(), filePlan).default({}),
  refs: z.record(z.string(), z.object({ plan: z.string(), ...evidence })).default({}),
  mirrors: z.record(z.string(), z.object({ mirror: z.boolean(), ...evidence })).default({}),
  previous_plans: z.record(z.string(), filePlan).default({}),
});
export type HouseFile = z.infer<typeof HouseFile>;

/**
 * A house made from data: a pack claims a plan (`house.plan`, the shape) and a description (`house.description`, this
 * house on that shape, with where it stands). Publishing makes the finished house from them (`house.model`).
 * Both stay in the pack: the release carries only the finished file.
 */
export const HouseMade = z
  .object({
    v: z.literal(1),
    /** Where the plan's origin stands: longitude, latitude; and the bearing its front faces, degrees. */
    at: z.tuple([m, m]),
    front_bearing_deg: m,
    /**
     * The pack's word that a side by side with the finished house shows no loss. Until then the description is
     * only checked when read, and never replaces a finished house.
     */
    approved: z.boolean().default(false),
    /** The description as the engine's house compiler reads it (`engine/src/compiler/plan.ts`). */
    description: z.record(z.string(), z.unknown()),
  })
  .strict();
export type HouseMade = z.infer<typeof HouseMade>;

/** What draws a building: the finished file, a made house, or the estimate. */
export type HouseSource = "model" | "made" | "estimate";

/**
 * The order a building's house is taken in: a made house the pack has approved, else a finished file, else today's
 * estimate. A made house that is not approved never takes the place of a finished file (and is not drawn at all).
 */
export function houseSource(has: { model: boolean; made: boolean; approved: boolean }): HouseSource {
  if (has.made && has.approved) return "made";
  return has.model ? "model" : "estimate";
}
