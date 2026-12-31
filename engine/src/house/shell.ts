// The shell of a described house: the solid the `building` recipe draws (walls and roof from the footprint, the
// heights and the roof form, with the `roof` part's form and ridge applied). The recipe and the scene book both
// build it here, so a scene house has the same shell and roof as the live one. Pure.
import { buildingSolid, type RoofForm, type Solid } from "../recipes/building-form";
import { blocksSolid, type LocalBlock, largestBlock } from "./blocks";
import { snapBearing, type V2 } from "./frame";
import { roofOverride } from "./roof";

export interface ShellInput {
  /** The footprint in local metres (east, north). */
  ring: [number, number][];
  /** Eave and top above the base, metres. */
  eave_m: number;
  top_m: number;
  /** The estimated roof form and ridge, before the house's `roof` part overrides them. */
  roof: RoofForm;
  ridge_bearing_deg: number | null;
  house: unknown;
  /** The bearing toward the street, when the building has one. */
  front_bearing_deg: unknown;
  /** The house's blocks (`form.blocks`, read and snapped by `readBlocks`): each is drawn in place of the one shell. */
  blocks?: readonly LocalBlock[] | undefined;
}

export interface Shell {
  model: Solid;
  /** The roof as drawn: flat when the shell fell back to a box. */
  roof: { form: RoofForm; ridge_bearing_deg: number | null };
}

export function houseShell(input: ShellInput): Shell {
  if (input.blocks?.length) {
    // Each block has its own roof, so a `roof` part's override has no one roof to apply to.
    const main = largestBlock(input.blocks);
    return {
      model: blocksSolid(input.blocks).solid,
      roof: { form: main.roof, ridge_bearing_deg: main.ridge_bearing_deg },
    };
  }
  const front = input.front_bearing_deg;
  // A `roof` part on the house overrides the estimated form and ridge; with none the shell is as before.
  const over =
    typeof front === "number" && Number.isFinite(front)
      ? roofOverride(input.house, snapBearing(input.ring as V2[], front))
      : null;
  const form = over ? over.form : input.roof;
  const ridge = over ? over.ridge_bearing_deg : input.ridge_bearing_deg;
  const model = buildingSolid({
    ring: input.ring,
    eave_m: input.eave_m,
    top_m: input.top_m,
    roof: form,
    ridge_bearing_deg: ridge,
  });
  return { model, roof: { form: model.fellBack ? "flat" : form, ridge_bearing_deg: ridge } };
}
