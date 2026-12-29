// One line per part kind. A kind with no builder yet is not drawn.
import type { PartKind } from "@opentown/contracts";
import { bay } from "./bay";
import { door } from "./door";
import { fixture } from "./fixture";
import { garage_door } from "./garage-door";
import { light } from "./light";
import { number_plate } from "./number-plate";
import { overhang } from "./overhang";
import { deck, porch } from "./porch";
import { steps } from "./steps";
import type { Builder } from "./types";
import { wall } from "./wall";
import { window } from "./window";

export const BUILDERS: { [K in PartKind]?: Builder<K> } = {
  wall,
  window,
  door,
  garage_door,
  steps,
  porch,
  deck,
  bay,
  overhang,
  light,
  number_plate,
  fixture,
};
