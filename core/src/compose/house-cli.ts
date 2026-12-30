// `opentown house check | compose | elevation | review | route | promote FILE`: the house composer on a JSON file,
// no database. `opentown house export` makes that file from a town (`house-export.ts`, called from cli.ts).
// File: { box, frames, own, plans, refs, mirrors, previous_plans? }; see docs/house.md.
import { readFileSync } from "node:fs";
import { CONFIDENCE, HouseFile, METHODS, PlanSize, SIDES } from "@opentown/contracts";
import { elevationSvg } from "./elevation";
import {
  checkPlanVersion,
  composeBuilding,
  type Evidence,
  needsLooking,
  planParts,
  promoteToPlan,
  routeFix,
} from "./house";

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

const USAGE =
  "usage: opentown house export --town ID --home LABEL [--out FILE]\n" +
  "       opentown house check|compose|elevation|review FILE [--side front|right|back|left]\n" +
  "       opentown house route FILE --home LABEL --part ID\n" +
  "       opentown house promote FILE --home LABEL --plan ID [--scope home|building] [--width M] [--depth M]\n" +
  "                              [--method M] [--confidence C] [--source-key K]\n";

const OPTIONS = [
  "--side",
  "--home",
  "--part",
  "--plan",
  "--scope",
  "--width",
  "--depth",
  "--method",
  "--confidence",
  "--source-key",
];
const opt = (rest: string[], name: string) => {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : undefined;
};
const fail = (msg: string) => ({ out: `${msg}\n`, code: 1 });
const json = (v: unknown) => ({ out: `${JSON.stringify(v, null, 2)}\n`, code: 0 });

/** The home's plan, refused with the name of what is missing. */
function planOf(f: HouseFile, home: string) {
  if (!f.frames[home]) return { error: `no home ${home} in the file` } as const;
  const id = f.refs[home]?.plan;
  if (!id) return { error: `home ${home} has no plan` } as const;
  const plan = f.plans[id];
  if (!plan) return { error: `no plan ${id} in the file (home ${home} points at it)` } as const;
  return { id, plan } as const;
}

/** `route`: where a wrong tap on an inherited part goes, as `routeFix` says. */
function route(f: HouseFile, home: string, part: string) {
  const p = planOf(f, home);
  if ("error" in p) return fail(p.error as string);
  if (!planParts(p.plan as never).has(part)) return fail(`no part ${part} in plan ${p.id}`);
  return json(routeFix(home, part, p.plan as never, f.own, f.refs, p.id));
}

/** `promote`: what `promoteToPlan` returns for a home. The evidence and size come from the file or the options. */
function promote(f: HouseFile, rest: string[], home: string, planId: string) {
  if (!f.frames[home]) return fail(`no home ${home} in the file`);
  if (f.plans[planId]) return fail(`plan ${planId} is already in the file`);
  const was = f.refs[home];
  const own = was ? f.plans[was.plan]?.size : undefined;
  const pick = <T extends string>(name: string, from: T | undefined, allowed: readonly T[]) => {
    const v = opt(rest, name) ?? from;
    if (v === undefined) return `missing ${name}`;
    return allowed.includes(v as T) ? (v as T) : `${name} ${v} is not one of ${allowed.join(", ")}`;
  };
  const method = pick("--method", was?.method, METHODS);
  const confidence = pick("--confidence", was?.confidence, CONFIDENCE);
  const num = (name: string, from: number | undefined) => {
    const v = opt(rest, name);
    return v === undefined ? (from ?? `missing ${name}`) : Number(v);
  };
  const scope = pick("--scope", own?.scope, ["home", "building"] as const);
  const width_m = num("--width", own?.width_m);
  const depth_m = num("--depth", own?.depth_m);
  const bad = [method, confidence, scope, width_m, depth_m].filter(
    (x): x is string => typeof x === "string" && (x.startsWith("missing") || x.startsWith("--")),
  );
  if (bad.length) return fail(`cannot promote: ${bad.join("; ")}`);
  const size = PlanSize.safeParse({ scope, width_m, depth_m });
  if (!size.success) return fail("cannot promote: --width and --depth must be positive numbers");
  const source_key = opt(rest, "--source-key") ?? was?.source_key ?? null;
  const evidence = { method, confidence, source_key } as Evidence;
  return json(promoteToPlan(home, f.own as never, size.data, evidence, planId));
}

export function run(sub: string | undefined, rest: string[]): { out: string; code: number } {
  const file = rest.find((a, idx) => !a.startsWith("--") && !OPTIONS.includes(rest[idx - 1] ?? ""));
  if (!file || !["check", "compose", "elevation", "review", "route", "promote"].includes(sub ?? ""))
    return { out: USAGE, code: 1 };
  const f = load(file);
  if (sub === "route" || sub === "promote") {
    const home = opt(rest, "--home");
    const need = sub === "route" ? opt(rest, "--part") : opt(rest, "--plan");
    if (!home || !need) return { out: USAGE, code: 1 };
    return sub === "route" ? route(f, home, need) : promote(f, rest, home, need);
  }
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
