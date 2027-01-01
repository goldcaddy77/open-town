// The nearest street to a point, found from walkway centrelines: where a visitor is put to see a house straight on,
// and the name a saved spot starts with.
import { createNavigator } from "../oc/navigation.mjs";
import { ringToTenths, toEngine, toMetres } from "./adapters/frame";
import { insideArea } from "./bounds";
import type { Walkway } from "./recipes/types";

export interface RoadPoint {
  e: number;
  n: number;
  bearing_deg: number;
  name: string;
}

/** A finder over these walkways, in local metres; a stretch outside the area's rings is not offered. Null with none. */
export function roadFinder(
  walkways: Walkway[],
  areaRings: [number, number][][],
): ((e: number, n: number) => RoadPoint | null) | null {
  if (!walkways.length) return null;
  const nodes = new Map<string, number>();
  const node = (p: [number, number]) => {
    const k = `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`;
    if (!nodes.has(k)) nodes.set(k, nodes.size);
    return nodes.get(k)!;
  };
  const nav = createNavigator(
    walkways.map((w) => [w.name, ringToTenths(w.line), 0, node(w.line[0]!), node(w.line.at(-1)!)]),
  );
  return (e, n) => {
    const at = nav.nearest(toEngine(e), toEngine(n));
    if (!at) return null;
    const s = nav.sample({ i: at.i, d: at.d, dir: 1 });
    // A street stretch drawn past the area's edge is not a place to put a visitor.
    if (areaRings.length && !insideArea([toMetres(s.x), toMetres(s.y)], areaRings)) return null;
    return {
      e: toMetres(s.x),
      n: toMetres(s.y),
      bearing_deg: (Math.atan2(s.dx, s.dy) * 180) / Math.PI,
      name: s.name,
    };
  };
}
