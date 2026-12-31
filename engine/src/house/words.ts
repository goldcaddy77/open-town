// What the inspect panel says about one part of a described house: how its existence is known, and how
// its place is known when that is weaker. Pure: a part's provenance in, one sentence out.
import type { Method, Part } from "@opentown/contracts";
import { plainDate } from "../inspect";

export interface PartHow {
  p: readonly [Method, string, string | null, "own" | "plan", Method?];
  as_of?: string | undefined;
  /** The part's home is the mirror image of its plan only by assumption (an estimated mirror claim). */
  mirror_assumed?: boolean | undefined;
}

/** A method that is a guess: whatever the sentence says first, it must say estimated. */
export const isEstimate = (m: Method) => m === "estimated";

const OWN_WORDS: Record<Method, string> = {
  surveyed: "Surveyed",
  measured: "Measured",
  observed_photo: "Checked against a photo",
  seen: "Seen on site",
  recorded: "Recorded",
  reported: "Reported",
  derived: "From linked records",
  estimated: "Estimated",
};

export function partSentence(how: PartHow): string {
  const [method, , , origin, placed] = how.p;
  let s: string;
  if (isEstimate(method)) {
    // An estimate leads with the word, whoever it came from.
    s =
      origin === "plan" && how.mirror_assumed
        ? "Estimated: assumed to be the mirror image of its plan"
        : "Estimated";
  } else if (origin === "plan") {
    s = "From the shared plan, not yet checked on this home";
  } else {
    s = OWN_WORDS[method];
    if (method === "observed_photo" && how.as_of) s += `, ${plainDate(how.as_of)}`;
  }
  return placed && isEstimate(placed) && !isEstimate(method) ? `${s}, position estimated` : s;
}

/** True when anything about the part is a guess: its existence or its position. */
export const partEstimated = (how: PartHow): boolean =>
  isEstimate(how.p[0]) || (how.p[4] !== undefined && isEstimate(how.p[4]));

const KIND_WORDS: Record<string, string> = {
  garage_door: "Garage door",
  cross_gable: "Cross gable",
  number_plate: "Number plate",
  solar: "Solar panel",
};

export function partTitle(part: Part): string {
  const k = KIND_WORDS[part.kind] ?? part.kind.charAt(0).toUpperCase() + part.kind.slice(1);
  const side = "side" in part && part.side ? `, ${part.side}` : "";
  return `${k}${side}`;
}
