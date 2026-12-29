// Which way a pole faces: toward the nearest road, so its arm lies square to the road. Pure; the
// resolver supplies the roads around the pole in local metres (east, north).
import type { NearRoad } from "./entrances";

type Pt = [number, number];

/** True bearing, degrees clockwise from north in [0, 360), from the pole to the nearest road line; null with no road. */
export function poleHeading(at: Pt, roads: Pick<NearRoad, "line">[]): number | null {
  let best: { d: number; to: Pt } | null = null;
  for (const r of roads)
    for (let i = 0; i + 1 < r.line.length; i++) {
      const a = r.line[i]!;
      const b = r.line[i + 1]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((at[0] - a[0]) * dx + (at[1] - a[1]) * dy) / len2));
      const to: Pt = [a[0] + dx * t, a[1] + dy * t];
      const d = Math.hypot(to[0] - at[0], to[1] - at[1]);
      if (!best || d < best.d) best = { d, to };
    }
  if (!best || best.d < 1e-6) return null;
  const deg = (Math.atan2(best.to[0] - at[0], best.to[1] - at[1]) * 180) / Math.PI;
  return (Math.round((((deg % 360) + 360) % 360) * 10) / 10) % 360;
}
