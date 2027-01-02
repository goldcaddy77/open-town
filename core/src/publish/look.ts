// A building's look for the rough file: roof shape and direction, wall and roof colour. A colour nobody
// knows is the town palette's pick for that building, the same pick the estimator makes, so the house is
// the same colour at every distance, and it is marked as a guess.
import { type Look, parseHex, type RoofShape } from "@opentown/contracts";
import { longAxisBearing, palettePick } from "../estimators";

const NEUTRAL_WALL: [number, number, number] = [0xd9, 0xd4, 0xc8];
const NEUTRAL_ROOF: [number, number, number] = [0x55, 0x57, 0x5c];

export function roofShapeOf(form: unknown, riseM: number | undefined): RoofShape {
  if (typeof form === "string") {
    const f = form.toLowerCase();
    if (f.includes("hip") || f.includes("pyramid") || f.includes("mansard")) return "hip";
    if (f.includes("shed") || f.includes("skillion")) return "shed";
    if (f.includes("gable") || f.includes("gambrel")) return "gable";
    return "flat";
  }
  return riseM !== undefined && riseM >= 1 ? "gable" : "flat";
}

export const isEstimate = (p: unknown, key: string) => {
  const lead = (p as Record<string, unknown> | undefined)?.[key];
  return Array.isArray(lead) && lead[0] === "estimated";
};

/**
 * The look of one building from its published properties. `ring` is its outline in local metres (the ridge
 * follows the long axis when no ridge direction is known); `settings` hold the town's palette.
 */
export function lookOf(
  props: Record<string, unknown>,
  stableKey: string,
  settings: Record<string, unknown>,
  ring: [number, number][] | undefined,
  riseM: number | undefined,
): Look {
  const known = (key: string) => (isEstimate(props._p, key) ? null : parseHex(props[key]));
  let wall = known("wall.color");
  let roofColor = known("roof.color");
  let guessed = false;
  if (!wall || !roofColor) {
    guessed = true;
    const pick = palettePick(
      settings,
      stableKey,
      typeof props["built.year"] === "number" && Number.isFinite(props["built.year"])
        ? props["built.year"]
        : null,
      props["building.style"],
    );
    wall ??= parseHex(props["wall.color"]) ?? parseHex(pick["wall.color"]) ?? NEUTRAL_WALL;
    roofColor ??= parseHex(props["roof.color"]) ?? parseHex(pick["roof.color"]) ?? NEUTRAL_ROOF;
  }
  const ridge = props["roof.ridge_bearing_deg"];
  return {
    roof: roofShapeOf(props["roof.form"], riseM),
    ridge_deg: typeof ridge === "number" && Number.isFinite(ridge) ? ridge : ring ? longAxisBearing(ring) : 0,
    wall,
    roofColor,
    guessed,
  };
}
