// The step rule for a walker, a bike or a car: land stops at the water's edge, water lets go.

type Pt = [number, number];

/**
 * The end of a step from (e, n). A step that goes from land onto water does not happen: it slides along the shore,
 * as along a wall, when a step east-west or north-south alone stays on land, else it stays put. A step from water is
 * free, so nobody is stuck. `free` is the step past walls and the area's edge; `isWater` is water no way crosses.
 */
export function stepAshore(
  isWater: (e: number, n: number) => boolean,
  free: (de: number, dn: number) => Pt,
  e: number,
  n: number,
  de: number,
  dn: number,
): Pt {
  const fromWater = isWater(e, n);
  const step = (sde: number, sdn: number): Pt | null => {
    const to = free(sde, sdn);
    if (to[0] === e && to[1] === n) return to;
    return !fromWater && isWater(to[0], to[1]) ? null : to;
  };
  const to = step(de, dn);
  if (to !== null) return to;
  return (de !== 0 ? step(de, 0) : null) ?? (dn !== 0 ? step(0, dn) : null) ?? [e, n];
}
