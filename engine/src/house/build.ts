// A described house to triangles. Parts are placed in the building frame; each belongs to a home, and a part
// is dropped (and listed) when its side is a party wall for that home, or when it lies outside the home's
// share of the front. Pure: no scene, no database.
import {
  dropHidden,
  type FinishRole,
  floorHeightM,
  type HomeFrame,
  House,
  type Part,
  SIDES,
  type Side,
  spanToU,
} from "@opentown/contracts";
import { FOOT_M } from "../adapters/frame";
import { type Level, SMALL } from "../scene/level";
import { type BlockIssue, blocksRoof, eaveBehind, type LocalBlock } from "./blocks";
import { type BuildingFrame, buildingFrame, FACING, sideAxes, type V2, wallAt } from "./frame";
import { resolveFinishes } from "./materials";
import { Mesher } from "./mesh";
import { BUILDERS } from "./parts";
import { doorCard, windowCard } from "./parts/card";
import type { PartCtx } from "./parts/types";
import { isRoofForm, type RoofFormName, roofModel } from "./roof";
import type { PartHow } from "./words";

const TOL_M = 0.01;

export interface HouseIssue {
  code: string;
  home?: string;
  id?: string;
  message: string;
}

export interface HouseInput {
  ring: V2[];
  bearing_deg: number;
  house: unknown;
  /** `form.frame` */
  frames?: Record<string, Omit<HomeFrame, "exposed"> & { exposed?: readonly Side[] }> | undefined;
  /** Today's `homes` spans of the front, by home position, used where a home carries no box. */
  spans?: readonly (readonly [number, number] | null | undefined)[] | undefined;
  /** `estimate.foundation_m`, used for the first floor where a home carries no box. */
  foundation_m?: number | undefined;
  /** The building's `wall.color`, `trim.color` and `roof.color`, used where a finish is missing. */
  colors?: { wall?: unknown; trim?: unknown; roof?: unknown };
  /** Eave height above the base, metres. */
  wall_height_m: number;
  /** The measured top above the base, metres. Defaults to the eave (a flat roof). */
  top_m?: number | undefined;
  /** The roof as the shell draws it (the `roof` part's override already applied). */
  roof?: { form: RoofFormName; ridge_bearing_deg: number | null } | undefined;
  /** Detail: 0 every part (the default), 1 flat opening cards and box porches, 2 no parts (the shell and roof alone). */
  level?: Level;
  /** The house's blocks in local metres, as `readBlocks` gives them: the roof height at a point is the tallest block there. */
  blocks?: readonly LocalBlock[] | undefined;
  /** What `readBlocks` refused, listed with the house's own issues. */
  block_issues?: readonly BlockIssue[] | undefined;
  /** A phone: window frames and sills are one flat face each (a desktop raises them so they cast a shadow). */
  lowPower?: boolean;
}

/** The builder for a part at a detail level, or none when that level leaves the part out. */
export function builderAt(part: Part, level: Level): ((p: Part, c: PartCtx) => void) | undefined {
  const full = BUILDERS[part.kind] as ((p: Part, c: PartCtx) => void) | undefined;
  if (level === 0 || !full) return full;
  if (level === 2 || SMALL.has(part.kind)) return undefined;
  switch (part.kind) {
    case "window":
      return windowCard as (p: Part, c: PartCtx) => void;
    case "door":
    case "garage_door":
      return doorCard as (p: Part, c: PartCtx) => void;
    case "steps":
      return (p, c) => full({ ...p, railing: "none" } as Part, c);
    case "porch":
    case "deck":
      // A box porch: floor and roof (or slab) with no posts, rails, skirt or glazing.
      return (p, c) => full({ ...p, posts: 0, railing: false, skirt: false, enclosed: false } as Part, c);
    default:
      return full;
  }
}

export interface HouseBuilt {
  frame: BuildingFrame;
  mesh: Mesher;
  /** Sides whose every exposing home describes them: the shell leaves them blank. */
  blank: Side[];
  issues: HouseIssue[];
  /** The parts drawn, in the order the mesh's triangle tags number them. */
  drawn: DrawnPart[];
}

export interface DrawnPart {
  home: string;
  part: Part;
  how: PartHow;
}

/** A home's span along a side of the box, as `u` from that side's left end. */
function span(f: BuildingFrame, home: HomeFrame | undefined, side: Side): [number, number] | null {
  if (!home) return null;
  if (side === "front") return [home.u0_m, home.u0_m + home.width_m];
  if (side === "back") return [f.W - home.u0_m - home.width_m, f.W - home.u0_m];
  return null;
}

/** The home a part with no `home` belongs to: the one whose share of the front or back holds its centre. */
function homeAt(
  f: BuildingFrame,
  homes: Map<string, HomeFrame>,
  side: Side,
  u: number,
  w: number,
): string | undefined {
  const mid = u + w / 2;
  for (const [k, h] of homes) {
    const s = span(f, h, side);
    if (s && mid >= s[0] - TOL_M && mid <= s[1] + TOL_M) return k;
  }
  if (side === "left" || side === "right") {
    // `u` runs from the street's left, so the left side belongs to the home at u0 = 0.
    const ordered = [...homes].sort((a, b) => a[1].u0_m - b[1].u0_m);
    return (side === "left" ? ordered[0] : ordered.at(-1))?.[0];
  }
  return undefined;
}

/** Whether a point on a wall lies, just inside the wall, in a home's share of the front axis. */
function ownsPoint(
  f: BuildingFrame,
  home: HomeFrame,
  side: Side,
  p: readonly [number, number],
  normal: readonly [number, number],
): boolean {
  if (side === "front" || side === "back") return true;
  const x = p[0] - normal[0] * 0.05;
  const y = p[1] - normal[1] * 0.05;
  const u = f.amax - (x * f.a[0] + y * f.a[1]);
  return u >= home.u0_m - TOL_M && u <= home.u0_m + home.width_m + TOL_M;
}

export function buildHouse(input: HouseInput): HouseBuilt | null {
  const parsed = House.safeParse(input.house);
  if (!parsed.success) return null;
  const house = parsed.data;
  const frame = buildingFrame(input.ring, input.bearing_deg);
  const issues: HouseIssue[] = [...house.issues, ...(input.block_issues ?? [])];
  const blocks = input.blocks?.length ? input.blocks : null;
  const homeKeys = house.homes.map((h) => h.home);
  const frames = new Map<string, HomeFrame>();
  house.homes.forEach((h, i) => {
    const given = h.frame ?? input.frames?.[h.home];
    const sp = input.spans?.[i];
    // The schema defaults `exposed` to every side, so only a value the caller wrote counts as given.
    const rawHomes = (input.house as { homes?: { exposed?: unknown }[] } | null)?.homes;
    const explicit = rawHomes?.[i]?.exposed !== undefined;
    const fromSpan = !given && sp ? spanToU(sp, frame.W) : undefined;
    frames.set(h.home, {
      u0_m: given?.u0_m ?? fromSpan?.u0_m ?? 0,
      width_m: given?.width_m ?? fromSpan?.width_m ?? frame.W,
      // A low house with blocks sits lower, so its wall is tall enough for a door and windows.
      // A claimed or measured first floor is kept as it is: the doors' steps are written to it.
      first_floor_m:
        given?.first_floor_m ?? floorHeightM(input.foundation_m ?? 0, input.wall_height_m, !!blocks),
      exposed: [...(explicit ? h.exposed : (input.frames?.[h.home]?.exposed ?? SIDES))],
    });
  });
  const mesh = new Mesher();
  const described = new Map<string, Set<Side>>();
  const finishes = new Map<string, { role: FinishRole; color: string; material?: string | undefined }[]>();
  const drawn: { home: string; part: Part; how: PartHow }[] = [];
  const homeOf = new Map(house.homes.map((h) => [h.home, h]));
  const top_m = Math.max(input.top_m ?? input.wall_height_m, input.wall_height_m);
  const roof = blocks
    ? blocksRoof(blocks)
    : roofModel(
        frame.ring,
        input.roof?.form ?? "flat",
        input.wall_height_m,
        top_m,
        input.roof?.ridge_bearing_deg ?? null,
      );
  // A published house of many homes carries one set of finishes (`shared_finishes`): a home without its own takes it.
  const sharedFinishes = (input.house as { shared_finishes?: unknown } | null)?.shared_finishes === true;
  let roofSeen = false;

  for (const entry of house.parts) {
    const part = entry.part;
    const spot = part as { u?: number; w?: number };
    const side = "side" in part ? part.side : undefined;
    const home =
      entry.home ??
      (side && typeof spot.u === "number" && typeof spot.w === "number"
        ? homeAt(frame, frames, side, spot.u, spot.w)
        : side === "left" || side === "right"
          ? homeAt(frame, frames, side, 0, 0)
          : homeKeys[0]);
    const frameOfHome = home ? frames.get(home) : undefined;
    if (!home || !frameOfHome) {
      issues.push({ code: "part_without_home", id: part.id, message: `part ${part.id} belongs to no home` });
      continue;
    }
    if (part.kind === "finish") {
      finishes.set(home, [...(finishes.get(home) ?? []), part]);
      continue;
    }
    const { kept, issues: hidden } = dropHidden(
      [{ id: part.id, side: part.kind === "roof" ? undefined : side }],
      frameOfHome.exposed,
    );
    if (!kept.length) {
      for (const i of hidden) issues.push({ ...i, home });
      continue;
    }
    // A roof part changes nothing on a house with blocks: each block has its own roof.
    if (part.kind === "roof" && blocks) continue;
    if (part.kind === "roof") {
      // One roof to a building: the first is the one drawn; its form and ridge went to the shell.
      if (roofSeen) {
        issues.push({ code: "roof_extra", home, id: part.id, message: `part ${part.id} is a second roof` });
        continue;
      }
      roofSeen = true;
      if (!isRoofForm(part.form)) {
        issues.push({ code: "roof_form", home, id: part.id, message: `roof form ${part.form} is not drawn` });
        continue;
      }
    }
    if (part.kind === "side") {
      if (part.described) described.set(home, (described.get(home) ?? new Set()).add(part.side));
      continue;
    }
    if (side && typeof spot.u === "number" && typeof spot.w === "number") {
      const s = span(frame, frameOfHome, side);
      const hit = s ? null : wallAt(frame, side, spot.u + spot.w / 2);
      const off = hit ? !ownsPoint(frame, frameOfHome, side, hit.p, hit.normal) : false;
      if (off || (s && (spot.u < s[0] - TOL_M || spot.u + spot.w > s[1] + TOL_M))) {
        issues.push({
          code: "part_outside_home",
          home,
          id: part.id,
          message: `part ${part.id} is not within the share of the ${side} that belongs to ${home}`,
        });
        continue;
      }
    }
    if (blocks && part.kind === "window" && entry.p[0] === "estimated") {
      // A guessed window is left out where it would stand above the eave of the wall behind it.
      // Both edges and the middle are looked at: a window half over a lower block would float in the air.
      const top = frameOfHome.first_floor_m + part.v + part.h;
      const stands = [part.u + 1e-3, part.u + part.w / 2, part.u + part.w - 1e-3].every((u) => {
        const hit = wallAt(frame, part.side, u);
        const behind = hit
          ? eaveBehind(blocks, [hit.p[0] - hit.normal[0] * 0.05, hit.p[1] - hit.normal[1] * 0.05])
          : null;
        return behind !== null && top <= behind + 1e-6;
      });
      if (!stands) continue;
    }
    drawn.push({
      home,
      part,
      how: { p: entry.p, as_of: entry.as_of, mirror_assumed: homeOf.get(home)?.mirror_assumed },
    });
  }

  const drawnRoof = drawn.find((d) => d.part.kind === "roof")?.part as
    | Extract<Part, { kind: "roof" }>
    | undefined;
  for (const [at, { home, part }] of drawn.entries()) {
    mesh.tag = at;
    const build = builderAt(part, input.level ?? 0);
    if (!build) continue;
    const ctx: PartCtx = {
      frame,
      first_floor_m: frames.get(home)!.first_floor_m,
      span: "side" in part ? span(frame, frames.get(home), part.side as Side) : null,
      owns: (pt, nm) =>
        ownsPoint(frame, frames.get(home)!, "side" in part ? (part.side as Side) : "front", pt, nm),
      wall_height_m: input.wall_height_m,
      doors: drawn
        .filter(
          (o) =>
            (o.part.kind === "door" || o.part.kind === "garage_door") &&
            o.part.side === ("side" in part ? part.side : undefined),
        )
        .map((o) => {
          const d = o.part as Extract<Part, { kind: "door" | "garage_door" }>;
          const y0 = frames.get(o.home)!.first_floor_m + d.v;
          return { id: d.id, u0: d.u, u1: d.u + d.w, y0, y1: y0 + d.h };
        }),
      windows: drawn
        .filter((o) => o.part.kind === "window" && o.part.side === ("side" in part ? part.side : undefined))
        .map((o) => {
          const d = o.part as Extract<Part, { kind: "window" }>;
          const y0 = frames.get(o.home)!.first_floor_m + d.v;
          return {
            id: d.id,
            u0: d.u,
            u1: d.u + d.w,
            y0,
            y1: y0 + d.h,
            shutters: d.shutters,
            self: o.part === part,
          };
        }),
      bays: drawn
        .filter((o) => o.part.kind === "bay" && o.part.side === ("side" in part ? part.side : undefined))
        .map((o) => {
          const d = o.part as Extract<Part, { kind: "bay" }>;
          const y0 = frames.get(o.home)!.first_floor_m + d.v;
          return {
            id: d.id,
            side: d.side,
            u: d.u,
            w: d.w,
            y0,
            y1: y0 + d.h,
            depth_m: d.depth_m,
            form: d.form,
          };
        }),
      top_m: roof.top_m,
      roof,
      overhang_m: roof.pitched ? (drawnRoof?.overhang_m ?? 0) : 0,
      finishes: resolveFinishes(
        finishes.get(home) ?? (sharedFinishes ? [...finishes.values()][0] : undefined) ?? [],
        input.colors,
      ),
      mesh,
      lowPower: input.lowPower ?? false,
      issue: (code, message) => issues.push({ code, home, id: part.id, message }),
    };
    build(part, ctx);
  }
  mesh.tag = -1;

  const blank = SIDES.filter((s) => {
    const showing = house.homes.filter((h) => frames.get(h.home)!.exposed.includes(s));
    return showing.length > 0 && showing.every((h) => described.get(h.home)?.has(s));
  });
  return { frame, mesh, blank, issues, drawn };
}

/**
 * Whether a wall triangle of the carried shell (points in the source unit, east and north first) lies on the wall of
 * `side`: all three points on the footprint edge that a ray at the triangle's `u` finds, and that edge
 * faces the way the side does.
 */
export function onSide(frame: BuildingFrame, side: Side, pts: readonly (readonly number[])[]): boolean {
  const { m, dir, origin } = sideAxes(frame, side);
  const metres = pts.map((q) => [q[0]! * FOOT_M, q[1]! * FOOT_M] as V2);
  const cx = metres.reduce((s, q) => s + q[0], 0) / metres.length;
  const cy = metres.reduce((s, q) => s + q[1], 0) / metres.length;
  const hit = wallAt(frame, side, (cx - origin[0]) * dir[0] + (cy - origin[1]) * dir[1]);
  if (!hit || hit.normal[0] * m[0] + hit.normal[1] * m[1] < FACING) return false;
  return metres.every(
    (q) => Math.abs((q[0] - hit.p[0]) * hit.normal[0] + (q[1] - hit.p[1]) * hit.normal[1]) < 0.05,
  );
}
