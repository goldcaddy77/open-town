// One line per part kind. A kind with no builder yet is not drawn.
import type { PartKind } from "@opentown/contracts";
import { bay } from "./bay";
import { chimney } from "./chimney";
import { cross_gable } from "./cross_gable";
import { door } from "./door";
import { dormer } from "./dormer";
import { fixture } from "./fixture";
import { gable } from "./gable";
import { garage_door } from "./garage-door";
import { light } from "./light";
import { number_plate } from "./number-plate";
import { overhang } from "./overhang";
import { deck, porch } from "./porch";
import { roof } from "./roof";
import { solar } from "./solar";
import { steps } from "./steps";
import { trim } from "./trim";
import type { Builder } from "./types";
import { vent } from "./vent";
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
  roof,
  cross_gable,
  dormer,
  gable,
  trim,
  chimney,
  solar,
  vent,
};
