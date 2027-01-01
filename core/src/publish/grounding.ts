/** A building's heights above sea level as the rough files hold them. */
export interface RoughHeights {
  base: number;
  eave: number | undefined;
  top: number | undefined;
}

/** The eave of a building whose own heights cannot say one, metres above the ground. */
const LOWEST_EAVE_M = 3;

/**
 * Stands a building on the release ground grid. With a ground grid the base is the ground's height, and the
 * recorded eave and top move by the same amount as the base did, so the building keeps its recorded height.
 * With no ground grid the recorded values stand as they are (the base falls back to `groundZ`).
 */
export function roughHeights(
  recorded: { base: number | undefined; eave: number | undefined; top: number | undefined },
  groundZ: number,
  hasGround: boolean,
): RoughHeights {
  if (!hasGround) return { base: recorded.base ?? groundZ, eave: recorded.eave, top: recorded.top };
  // With no recorded base, a top at or below the ground cannot be a height above it: the building stands one storey
  // tall under its recorded roof. A top above the ground is taken as it is.
  const low = recorded.base === undefined && recorded.top !== undefined && recorded.top < groundZ + 1;
  const eaveOf = Math.min(recorded.eave ?? recorded.top ?? 0, recorded.top ?? 0);
  const shift =
    recorded.base !== undefined ? groundZ - recorded.base : low ? groundZ + LOWEST_EAVE_M - eaveOf : 0;
  return {
    base: groundZ,
    eave: recorded.eave === undefined ? undefined : recorded.eave + shift,
    top: recorded.top === undefined ? undefined : recorded.top + shift,
  };
}
