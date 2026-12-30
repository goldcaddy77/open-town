// A house made from data becomes the building's finished house model at publish. The plan and the description
// are the pack's source: they never reach the release, only the finished file does.
import { type ChunkFeature, HouseMade, houseSource, type Method } from "@opentown/contracts";
import { compileModel } from "../../../engine/src/compiler/model";
import { readDescription, readPlan } from "../../../engine/src/compiler/plan";

export const PLAN_KEY = "house.plan";
export const MADE_KEY = "house.description";

/**
 * Reads a building's `house.plan` and `house.description` claims off its published values, takes them out, and, when
 * the description is approved, writes the finished house as its `house.model` (replacing a finished file the pack
 * also claimed). A description that is not approved is checked when read and then set aside: it never replaces a
 * finished house. Throws, naming the building, on anything the compiler cannot draw.
 */
export function makeHouse(props: ChunkFeature["properties"]): "made" | "model" | "estimate" {
  const plan = props[PLAN_KEY];
  const raw = props[MADE_KEY];
  const lead = props._p?.[MADE_KEY] as [Method, ...unknown[]] | undefined;
  delete props[PLAN_KEY];
  delete props[MADE_KEY];
  if (props._p) {
    delete props._p[PLAN_KEY];
    delete props._p[MADE_KEY];
  }
  const model = props["house.model"] !== undefined;
  if (raw === undefined && plan === undefined) return houseSource({ model, made: false, approved: false });
  try {
    if (plan === undefined) throw new Error("it has a description and no plan");
    if (raw === undefined) throw new Error("it has a plan and no description");
    const made = HouseMade.parse(raw);
    const p = readPlan(plan);
    const d = readDescription(made.description);
    if (d.plan !== p.id) throw new Error(`the description is for plan ${d.plan}, not ${p.id}`);
    const source = houseSource({ model, made: true, approved: made.approved });
    if (source !== "made") return source;
    const method = lead?.[0] && lead[0] !== "seen" ? lead[0] : "derived";
    props["house.model"] = compileModel(p, made.description, {
      at: made.at,
      front_bearing_deg: made.front_bearing_deg,
      method,
    });
    if (props._p && lead) props._p["house.model"] = lead as never;
    return "made";
  } catch (e) {
    throw new Error(`house.description of ${props._id}: ${e instanceof Error ? e.message : e}`);
  }
}
