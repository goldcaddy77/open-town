// The outline as publishing writes it. Publishing rounds every longitude and latitude to seven decimals
// (about a centimetre); the page judges parts on that outline, so the estimator must judge the same one.
import type { Projector } from "@opentown/contracts";

export const round7 = (n: number) => Math.round(n * 1e7) / 1e7;

/** A ring in local metres as the page will see it: through longitude and latitude, rounded, and back. */
export function publishedRing(ring: [number, number][], P: Projector): [number, number][] {
  return ring.map(([e, n]) => {
    // Recover the Earth-curvature drop u that toLocal(...).slice(0, 2) discarded, so the longitude and
    // latitude match the database's to a nanometre; with u = 0 they drift by millimetres at town distances.
    const [lon0, lat0] = P.toLonLat(e, n, 0);
    const [, , u] = P.toLocal(lon0!, lat0!, 0);
    const [lon, lat] = P.toLonLat(e, n, u!);
    return P.toLocal(round7(lon!), round7(lat!), 0).slice(0, 2) as [number, number];
  });
}
