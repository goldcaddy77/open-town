import type { RecipeName } from "@opentown/contracts";
import { barrier } from "./barrier";
import { building } from "./building";
import { pole, prop } from "./prop";
import { ribbon } from "./ribbon";
import { tree } from "./tree";
import type { Recipe } from "./types";

<<<<<<< HEAD
export const recipes: Record<RecipeName, Recipe> = { building, ribbon, prop, tree, barrier };
=======
export const recipes: Record<RecipeName, Recipe> = { building, ribbon, prop, pole, tree };
>>>>>>> 4712dc24 (CAD-3300: add the pole recipe, read pole.* keys by default, fix lamp and transformer hardware)
export * from "./types";
