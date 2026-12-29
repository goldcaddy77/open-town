// Fixtures on a wall, a closed list: each is one box, `w` by `h` metres, standing out by its type's depth
// in its own colour. Sizes come from the part; only the depth and colour are the type's.
import { rgb } from "../materials";
import { wallBox } from "./box";
import { placeHosted } from "./place";
import type { Builder } from "./types";
import { WALL_OFFSET_M } from "./wall";

type Type = "meter" | "service_attach" | "downspout" | "hose" | "wall_mailbox" | "condenser";
/** Depth out from the wall (metres) and colour. */
export const FIXTURE_LOOKS: Record<Type, { depth: number; color: string }> = {
  meter: { depth: 0.16, color: "#b9bcc0" },
  service_attach: { depth: 0.1, color: "#3a3d42" },
  downspout: { depth: 0.07, color: "#d7d5cd" },
  hose: { depth: 0.12, color: "#3f6b3a" },
  wall_mailbox: { depth: 0.12, color: "#2e3238" },
  condenser: { depth: 0.7, color: "#c9ccd0" },
};

export const fixture: Builder<"fixture"> = (part, ctx) => {
  const placed = placeHosted(ctx, part);
  if (!placed.ok) return ctx.issue(`fixture_${placed.code}`, `fixture ${part.id}: ${placed.message}`);
  const { normal, tangent, y0, y1 } = placed;
  const at: [number, number] = [placed.centre[0], placed.centre[2]];
  const look = FIXTURE_LOOKS[part.type];
  wallBox(ctx.mesh, at, tangent, normal, part.w / 2, y0, y1, WALL_OFFSET_M * 4, look.depth, rgb(look.color));
};
