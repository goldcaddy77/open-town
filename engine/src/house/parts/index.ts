// One line per part kind. A kind with no builder yet is not drawn.
import type { PartKind } from "@opentown/contracts";
import type { Builder } from "./types";
import { wall } from "./wall";
import { window } from "./window";

export const BUILDERS: { [K in PartKind]?: Builder<K> } = {
  wall,
  window,
};
