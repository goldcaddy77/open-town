// Detail levels, shared by the scene book and the house builder.
/** Detail level: 0 every part, 1 flat opening cards and box porches, 2 solid body and roof. */
export type Level = 0 | 1 | 2;
/** Parts a level-1 house leaves out: nothing small enough to read at 60 to 150 m. */
export const SMALL = new Set<string>(["light", "fixture", "vent", "number_plate"]);
