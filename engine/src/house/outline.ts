// The outline a described house's walls stand on. The town's outline includes the porches, so a door wall
// stands level with its window walls. A porch that gives `wall_back_m` cuts a notch that deep into the outline
// over its width, so the wall behind it is set back and the porch stands in the notch. Nothing given, nothing cut.
import { House } from "@opentown/contracts";
import { buildingFrame, type V2, wallAt } from "./frame";

/** A notch never takes more than this share of the box across it, so the walls cannot cross. */
const MAX_SHARE = 0.4;

const near = (a: V2, b: V2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;

/** Without repeated points or points in the middle of a straight run, which a cut can leave behind. */
function tidy(r: V2[]): V2[] {
  let out = r.filter((p, i) => !near(p, r[(i + 1) % r.length]!));
  out = out.filter((p, i) => {
    const o = out[(i + out.length - 1) % out.length]!;
    const n = out[(i + 1) % out.length]!;
    const cross = (p[0] - o[0]) * (n[1] - p[1]) - (p[1] - o[1]) * (n[0] - p[0]);
    return Math.abs(cross) > 1e-9;
  });
  return out;
}

export function setBackOutline(ring: readonly V2[], bearing_deg: number, house: unknown): V2[] {
  const parsed = House.safeParse(house);
  const frame = buildingFrame(ring, bearing_deg);
  if (!parsed.success) return frame.ring;
  let out = frame.ring;
  for (const { part } of parsed.data.parts) {
    if (part.kind !== "porch" || part.wall_back_m === undefined) continue;
    const f = { ...frame, ring: out };
    const across = part.side === "front" || part.side === "back" ? frame.D : frame.W;
    const depth = Math.min(part.wall_back_m, across * MAX_SHARE);
    const a = wallAt(f, part.side, part.u);
    const b = wallAt(f, part.side, part.u + part.w);
    // Only a porch whose whole width is on one straight edge can be cut into it.
    if (!a || !b || a.edge !== b.edge) continue;
    const p = out[a.edge]!;
    const q = out[(a.edge + 1) % out.length]!;
    const along = (x: V2) => (x[0] - p[0]) * (q[0] - p[0]) + (x[1] - p[1]) * (q[1] - p[1]);
    const [first, second] = along(a.p) <= along(b.p) ? [a, b] : [b, a];
    const inward = (h: typeof a): V2 => [h.p[0] - h.normal[0] * depth, h.p[1] - h.normal[1] * depth];
    const idx = a.edge;
    const next = (idx + 1) % out.length;
    const res = out.slice(0, idx + 1);
    // A porch that starts at a corner moves that corner in; it never leaves a fin behind.
    if (near(first.p, out[idx]!)) res[idx] = inward(first);
    else res.push(first.p, inward(first));
    if (near(second.p, out[next]!)) {
      if (next === 0) res[0] = inward(second);
      else res.push(inward(second), ...out.slice(next + 1));
    } else res.push(inward(second), second.p, ...out.slice(idx + 1));
    out = tidy(res);
  }
  return out;
}
