import type { RecipeName } from "@opentown/contracts";
import { barrier } from "./barrier";
import { building } from "./building";
import { prop } from "./prop";
import { ribbon } from "./ribbon";
import { tree } from "./tree";
import type { Recipe } from "./types";

export const recipes: Record<RecipeName, Recipe> = { building, ribbon, prop, tree, barrier };
export * from "./types";
