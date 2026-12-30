// A made house on files, no town and no database, for a tool that writes plans and descriptions.
//   bun engine/scripts/make-house.ts PLAN.json MADE.json OUT.json [--method M]   checks both and writes the finished `house.model`
//   bun engine/scripts/make-house.ts --schema                       prints both formats as JSON Schema
//   bun engine/scripts/make-house.ts --formats                      prints both formats as they are written, with what
//                                                                   each value means: for a reader that must fill one in
// MADE.json is a `house.description` claim (contracts/src/house.ts, HouseMade). The checks and the bytes are the ones
// publishing gives (core/src/publish/made.ts), whether or not the house is approved.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HouseMade, METHODS, PATTERNS, readModelClaim } from "@opentown/contracts";
import { z } from "zod";
import { compileModel } from "../src/compiler/model";
import { Description, Plan, readDescription, readPlan } from "../src/compiler/plan";

// `--method=M` and `--method M` are the same.
const args = process.argv
  .slice(2)
  .flatMap((a) => (a.startsWith("--method=") ? ["--method", a.slice(9)] : [a]));
const odd = args.find((a) => a.startsWith("--") && !["--method", "--schema", "--formats"].includes(a));
if (odd) throw new Error(`no option ${odd}`);
if (args[0] === "--formats") {
  // The source and not the JSON Schema: the schema loses every comment, and with them what a corner or a fraction is.
  console.log(readFileSync(join(import.meta.dir, "../src/compiler/plan.ts"), "utf8"));
  console.log(`// PATTERNS: ${PATTERNS.join(", ")}`);
} else if (args[0] === "--schema") {
  const of = (s: z.ZodType) => z.toJSONSchema(s, { io: "input", unrepresentable: "any" });
  console.log(JSON.stringify({ plan: of(Plan), description: of(Description) }));
} else {
  const [planFile, madeFile, out] = args;
  if (!planFile || !madeFile || !out)
    throw new Error(
      "usage: bun engine/scripts/make-house.ts PLAN.json MADE.json OUT.json | --schema | --formats",
    );
  const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));
  const plan = readPlan(read(planFile));
  const made = HouseMade.parse(read(madeFile));
  const d = readDescription(made.description);
  if (d.plan !== plan.id) throw new Error(`the description is for plan ${d.plan}, not ${plan.id}`);
  const method = z
    .enum(METHODS)
    .exclude(["seen"])
    .parse(args.includes("--method") ? args[args.indexOf("--method") + 1] : "observed_photo");
  const model = compileModel(plan, made.description, {
    at: made.at,
    front_bearing_deg: made.front_bearing_deg,
    method,
  });
  readModelClaim(model);
  writeFileSync(out, JSON.stringify(model));
}
