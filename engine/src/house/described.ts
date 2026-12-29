// Whether a building is drawn from its `house` value. Used by the entrances recipe (the building recipe checks
// the same two properties inline), so a described house gets exactly its described doors and no second guessed one.
import { House } from "@opentown/contracts";

export function isDescribed(p: Record<string, unknown>): boolean {
  const bearing = p["frame.front_bearing_deg"];
  return (
    typeof bearing === "number" &&
    Number.isFinite(bearing) &&
    p.house != null &&
    House.safeParse(p.house).success
  );
}

/** Whether a described house has its own steps, porch or deck, so guessed steps are not drawn as well. */
export function describesEntry(house: unknown): boolean {
  const parsed = House.safeParse(house);
  return (
    parsed.success && parsed.data.parts.some(({ part }) => ["steps", "porch", "deck"].includes(part.kind))
  );
}
