// Trim boards. Corner boards stand at every outside corner of the footprint on the walls that face the
// side; frieze and water table are bands along those walls; fascia and rake are boards along the roof edge.
import type { V2 } from "../frame";
import { rgb } from "../materials";
import { isConvex, type SideEdge, sideEdges } from "./edges";
import { miterReach, overhangNormals } from "./roof";
import type { Builder, PartCtx } from "./types";

const OFF_M = 0.012;
const BOARD_M = 0.09;
const FRIEZE_M = 0.2;
const EDGE_BOARD_M = 0.18;

/** Points along the visible stretch of an edge, with the roof height at each: ends, miter tips and roof creases. */
export function edgeProfile(
  ctx: PartCtx,
  e: SideEdge,
  push_m: number,
  normals: (V2 | null)[] = overhangNormals(ctx.frame.ring, ctx.overhang_m),
): { p: V2; y: number; t: number }[] {
  const at = (t: number): V2 => [e.p[0] + e.tan[0] * t, e.p[1] + e.tan[1] * t];
  // A convex corner's overhang is mitered out past the wall, so the board runs on by the overhang there.
  const ring = ctx.frame.ring;
  const o = ctx.overhang_m;
  const t0 = e.t0 - (o > 0 && e.atP ? miterReach(ring, normals, o, e.index, e.tan) : 0);
  const t1 = e.t1 + (o > 0 && e.atQ ? miterReach(ring, normals, o, (e.index + 1) % ring.length, e.tan) : 0);
  // The wall's own ends are kept as points when the miter runs past them, so the board follows the
  // overhang's outline and not a straight line between the two tips.
  const ts = [t0, t1];
  if (t0 < e.t0 - 1e-9) ts.splice(1, 0, e.t0);
  if (t1 > e.t1 + 1e-9) ts.splice(ts.length - 1, 0, e.t1);
  // Split along the outer overhang line, where the board stands, at every crease of the roof planes.
  const outer = (t: number): V2 => [at(t)[0] + e.out[0] * o, at(t)[1] + e.out[1] * o];
  for (const f of ctx.roof.breaks(outer(t0), outer(t1))) ts.push(t0 + (t1 - t0) * f);
  ts.sort((x, y) => x - y);
  for (let i = ts.length - 1; i > 0; i--) if (ts[i]! - ts[i - 1]! < 1e-9) ts.splice(i, 1);
  return ts.map((t) => {
    const p = at(t);
    const edge: V2 = [p[0] + e.out[0] * ctx.overhang_m, p[1] + e.out[1] * ctx.overhang_m];
    return {
      p: [p[0] + e.out[0] * push_m, p[1] + e.out[1] * push_m] as V2,
      y: Math.min(ctx.top_m, ctx.roof.height(edge)),
      t,
    };
  });
}

export const trim: Builder<"trim"> = (part, ctx) => {
  const color = rgb(ctx.finishes[part.finish].color);
  const ring = ctx.frame.ring;
  const normals = overhangNormals(ring, ctx.overhang_m);
  for (const e of sideEdges(ctx, part.side)) {
    const mid = (e.t0 + e.t1) / 2;
    const centre = (t: number): V2 => [e.p[0] + e.tan[0] * t, e.p[1] + e.tan[1] * t];
    const band = (y0: number, y1: number) =>
      ctx.mesh.rect(centre(mid), e.tan, e.out, OFF_M, (e.t1 - e.t0) / 2, y0, y1, color);
    switch (part.element) {
      case "corner_boards": {
        if (e.atP && isConvex(ring, e.index))
          ctx.mesh.rect(centre(BOARD_M / 2), e.tan, e.out, OFF_M, BOARD_M / 2, 0, ctx.wall_height_m, color);
        if (e.atQ && isConvex(ring, (e.index + 1) % ring.length))
          ctx.mesh.rect(
            centre(e.len - BOARD_M / 2),
            e.tan,
            e.out,
            OFF_M,
            BOARD_M / 2,
            0,
            ctx.wall_height_m,
            color,
          );
        break;
      }
      case "frieze":
        band(ctx.wall_height_m - FRIEZE_M, ctx.wall_height_m);
        break;
      case "water_table":
        band(ctx.first_floor_m - 0.15, ctx.first_floor_m + 0.1);
        break;
      case "fascia":
      case "rake": {
        const pts = edgeProfile(ctx, e, ctx.overhang_m + 0.02, normals);
        // Level or sloping is judged along the wall itself, not the mitered tips.
        const ys = pts.filter((q) => q.t >= e.t0 - 1e-9 && q.t <= e.t1 + 1e-9).map((q) => q.y);
        const level = Math.max(...ys) - Math.min(...ys) < 1e-3;
        // A fascia follows a level eave; a rake follows a sloping edge.
        if ((part.element === "fascia") !== level) break;
        for (let i = 0; i + 1 < pts.length; i++) {
          const [a, b] = [pts[i]!, pts[i + 1]!];
          ctx.mesh.quad(
            [a.p[0], a.y, a.p[1]],
            [b.p[0], b.y, b.p[1]],
            [b.p[0], b.y - EDGE_BOARD_M, b.p[1]],
            [a.p[0], a.y - EDGE_BOARD_M, a.p[1]],
            [e.out[0], 0, e.out[1]],
            color,
          );
        }
        break;
      }
    }
  }
};
