// `opentown house check | compose | elevation | review FILE`: the house composer on a JSON file, no database.
// File: { box, frames, own, plans, refs, mirrors, previous_plans? }; see docs/house.md.
import { readFileSync } from "node:fs";
import { HouseFile, SIDES } from "@opentown/contracts";
import { elevationSvg } from "./elevation";
import { checkPlanVersion, composeBuilding, needsLooking } from "./house";

/** Issues that fail `check`; the rest (party wall, poor fit, plan changed) are shown and left to a person. */
const BLOCKING = new Set([
  "finish_on_plan",
  "plan_id_dropped",
  "invalid_part",
  "conflict",
  "unknown_plan",
  "unknown_home",
]);

export function load(path: string): HouseFile {
  return HouseFile.parse(JSON.parse(readFileSync(path, "utf8")));
}

export function compose(f: HouseFile) {
  return composeBuilding(
    f.own,
    f.plans,
    f.refs as never,
    f.mirrors as never,
    f.frames as never,
    f.box as never,
  );
}

export function check(f: HouseFile) {
  const house = compose(f);
  // composeBuilding already reports a finish on a plan; only the version check adds the rest.
  const versions = Object.entries(f.plans).flatMap(([id, p]) =>
    checkPlanVersion(f.previous_plans[id], p as never)
      .filter((i) => i.code !== "finish_on_plan")
      .map((i) => ({ ...i, message: `plan ${id}: ${i.message}` })),
  );
  const issues = [...versions, ...house.issues];
  return { ok: !issues.some((i) => BLOCKING.has(i.code)), issues };
}

export function run(sub: string | undefined, rest: string[]): { out: string; code: number } {
  const file = rest.find((a, idx) => !a.startsWith("--") && rest[idx - 1] !== "--side");
  if (!file || !["check", "compose", "elevation", "review"].includes(sub ?? ""))
    return {
      out: "usage: opentown house check|compose|elevation|review FILE [--side front|right|back|left]\n",
      code: 1,
    };
  const f = load(file);
  if (sub === "check") {
    const r = check(f);
    return { out: `${JSON.stringify(r, null, 2)}\n`, code: r.ok ? 0 : 1 };
  }
  const house = compose(f);
  // The homes to look at again, first and machine-readable: `{ "review": [{ home, concerns: [{ code, parts }] }] }`.
  if (sub === "review")
    return { out: `${JSON.stringify({ review: needsLooking(house) }, null, 2)}\n`, code: 0 };
  if (sub === "compose") return { out: `${JSON.stringify(house, null, 2)}\n`, code: 0 };
  const i = rest.indexOf("--side");
  const side = (i >= 0 ? rest[i + 1] : "front") as (typeof SIDES)[number];
  if (!SIDES.includes(side)) return { out: `no side ${side}\n`, code: 1 };
  return { out: elevationSvg(house, side), code: 0 };
}
