// The one boundary between published metres and the carried engine modules, which work in
// survey-style feet and store rings as integer tenths of a foot. Everything above this file is
// metres; everything in engine/oc is feet. Converting the carried internals is a later change.
export const FOOT_M = 0.3048;

/** Metres to engine units. */
export const toEngine = (m: number): number => m / FOOT_M;
/** Engine units to metres. */
export const toMetres = (engine: number): number => engine * FOOT_M;

/** A local east/north ring in metres to the carried modules' flat ring of integer tenths. */
export function ringToTenths(ring: readonly (readonly [number, number])[]): number[] {
  const out: number[] = [];
  const closed = ring.length > 1 && ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1];
  const n = closed ? ring.length - 1 : ring.length;
  for (let i = 0; i < n; i++)
    out.push(Math.round(toEngine(ring[i]![0]) * 10), Math.round(toEngine(ring[i]![1]) * 10));
  return out;
}

/** A ring of engine-unit points (not tenths), for the roof builder. */
export function ringToEngine(ring: readonly (readonly [number, number])[]): [number, number][] {
  const closed = ring.length > 1 && ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1];
  return (closed ? ring.slice(0, -1) : ring).map(([e, n]) => [toEngine(e), toEngine(n)]);
}
