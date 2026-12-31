import type { RecipeName } from "@opentown/contracts";
import { barrier } from "./barrier";
import { building } from "./building";
import { line } from "./line";
import { pole, prop } from "./prop";
import { ribbon } from "./ribbon";
import { surface } from "./surface";
import { tree } from "./tree";
import type { Recipe } from "./types";

export const recipes: Record<RecipeName, Recipe> = {
  building,
  ribbon,
  prop,
  pole,
  tree,
  barrier,
  surface,
  line,
};
export * from "./types";
export { rippleHeight, skyLook, WATER_LOOK_NAME } from "./water";
