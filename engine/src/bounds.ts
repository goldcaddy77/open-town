// Keeps a visitor inside the published area. Published streets may run past the area's edge (a home's
// street is published whole in front of it), so the edge is held by the walker, not by what is drawn.
type Pt = [number, number];

export function inRing(p: Pt, ring: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0])
      inside = !inside;
  }
  return inside;
}

/** Whether a point is inside any of the area's rings, in local metres. */
export function insideArea(p: Pt, rings: readonly (readonly Pt[])[]): boolean {
  return rings.some((r) => inRing(p, r));
}

/**
 * Where a step from `from` to `to` ends: at `to` when that is inside the area, else sliding along one axis
 * when that stays inside, else where it started. A visitor who is already outside is not held.
 * `step(de, dn)` moves from `from` by that much through the walkers' own collision (walls, retaining walls),
 * so a slide never ends inside a building; without it a slide is the bare axis move.
 */
export function confine(
  rings: readonly (readonly Pt[])[],
  from: Pt,
  to: Pt,
  step: (de: number, dn: number) => Pt = (de, dn) => [from[0] + de, from[1] + dn],
): Pt {
  if (!rings.length || !insideArea(from, rings) || insideArea(to, rings)) return to;
  const alongE = step(to[0] - from[0], 0);
  if ((alongE[0] !== from[0] || alongE[1] !== from[1]) && insideArea(alongE, rings)) return alongE;
  const alongN = step(0, to[1] - from[1]);
  if (insideArea(alongN, rings)) return alongN;
  return from;
}
