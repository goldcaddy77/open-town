// A building layer builds its far detail after the first frame. A test that looks at the whole layer builds it all first.
import type { Built } from "../src/recipes/types";

/** Runs every job the layer left for later, and returns the layer with what they made on its pick list. */
export function drained<T extends Built>(built: T): T {
  const made: Built["pickables"] = [];
  while (built.deferred?.remaining()) made.push(...built.deferred.step(Infinity, [0, 0]));
  return { ...built, pickables: [...built.pickables, ...made] };
}
