// composeBuilding: the pure step from claims to one `House`. Own entries, the plans the homes point at,
// the mirror and fit of each copy, the frames and the building box in; parts, provenance and issues out.
// No database and no clock: the same input gives the same output, whatever order the claims come in.
import { createHash } from "node:crypto";
import {
  dropHidden,
  FINISH_ROLES,
  type FinishRole,
  type HomeFrame,
  type House,
  type Method,
  methodRank,
  methodStrength,
  mirrorPart,
  type Part,
  type PartialPart,
  type PlanSize,
  SIDES,
  type Side,
} from "@opentown/contracts";
import { type MergedPart, mergeParts, type PartsClaimIn, type Tier, tierOf } from "./merge";

/** Evidence that a home is a copy of a plan, or that it is the mirror image. */
export interface Evidence {
  method: Method;
  confidence: "high" | "medium" | "low" | "disputed";
  source_key?: string | null;
}
export interface PlanRef extends Evidence {
  plan: string;
}
export interface MirrorClaim extends Evidence {
  mirror: boolean;
}
export interface PlanIn {
  /** Entries keyed by part id. */
  claims: PartsClaimIn[];
  size?: PlanSize | undefined;
}
/** The building box, and the finishes today's keys give (`wall.*`, `trim.color`, `roof.*`). */
export interface Box {
  width_m: number;
  depth_m: number;
  finishes?: Partial<Record<FinishRole, { color: string; material?: string; method?: Method }>>;
}

type Issue = House["issues"][number];
type HouseOut = House;

/** The hash an `agrees` entry names: the plan part as written in the plan, before mirror and fit. */
export function partHash(part: Part | PartialPart): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([, x]) => x !== undefined)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([k, x]) => [k, sort(x)]),
          )
        : v;
  return createHash("sha256")
    .update(JSON.stringify(sort(part)))
    .digest("hex")
    .slice(0, 16);
}

const isAgrees = (v: unknown): v is { agrees: string } =>
  !!v &&
  typeof v === "object" &&
  Object.keys(v).length === 1 &&
  typeof (v as { agrees?: unknown }).agrees === "string";

const FIT_LIMIT = 0.05;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Mirror one patch within a side of the plan's size. The merged plan part (`whole`) decides the side and the
 * width when it exists, so every claim of one part mirrors the same way; the patch's own fields are the fallback.
 */
function mirrorPatch(
  patch: PartialPart,
  whole: Part | undefined,
  planWidth: number,
  planDepth: number,
): PartialPart {
  const p = patch as Record<string, unknown>;
  const w0 = whole as { side?: Side; w?: number } | undefined;
  const side = w0?.side ?? (p.side as Side | undefined);
  const length = side === "left" || side === "right" ? planDepth : planWidth;
  if (typeof p.u !== "number") return mirrorPart({ ...patch }, length);
  const w = w0?.w ?? p.w;
  if (typeof w !== "number") return patch;
  const out = mirrorPart({ ...patch, w } as PartialPart, length) as Record<string, unknown>;
  if (typeof p.w === "number") out.w = p.w;
  else delete out.w;
  return out as PartialPart;
}

/** Part centres scale by copy width over plan width; sizes do not. Front and back only. */
function fitPatch(patch: PartialPart, ratio: number, whole: Part | undefined): PartialPart {
  const p = patch as Record<string, unknown>;
  const w0 = whole as { side?: Side; w?: number } | undefined;
  const side = w0?.side ?? (p.side as Side | undefined);
  if (ratio === 1 || typeof p.u !== "number" || (side !== "front" && side !== "back")) return patch;
  const w = w0?.w ?? (typeof p.w === "number" ? p.w : undefined);
  if (w === undefined) return patch;
  return { ...patch, u: (p.u + w / 2) * ratio - w / 2 } as PartialPart;
}

/** The one order issues are listed in. */
export const issueOrder = (a: Issue, b: Issue) =>
  cmp(a.home ?? "", b.home ?? "") ||
  cmp(a.id ?? "", b.id ?? "") ||
  cmp(a.code, b.code) ||
  cmp(a.message, b.message);

const sortClaims = (c: PartsClaimIn[]) => [...c].sort((a, b) => cmp(a.id, b.id));

export function composeBuilding(
  own: readonly PartsClaimIn[],
  plans: Readonly<Record<string, PlanIn>>,
  refs: Readonly<Record<string, PlanRef>>,
  mirrors: Readonly<Record<string, MirrorClaim>>,
  frames: Readonly<Record<string, HomeFrame>>,
  box: Box,
): HouseOut {
  const issues: Issue[] = [];
  const outParts: HouseOut["parts"] = [];
  const homesOut: HouseOut["homes"] = [];
  const homeIds = Object.keys(frames).sort();
  const known = new Set(homeIds);

  // Entries naming a home the town no longer has are an issue, not a silent loss.
  const ownClaims = sortClaims([...own]);
  const stray = new Set<string>();
  for (const c of ownClaims)
    for (const k of Object.keys(c.value)) {
      const home = k.slice(0, Math.max(k.indexOf("/"), 0));
      if (!k.includes("/")) stray.add(`${k}`);
      else if (home !== "*" && !known.has(home)) stray.add(home);
    }
  for (const s of [...stray].sort())
    issues.push({
      code: "unknown_home",
      home: s,
      message: `claims name home ${s}, which the town does not have`,
    });
  for (const h of [...new Set([...Object.keys(refs), ...Object.keys(mirrors)])].sort())
    if (!known.has(h) && !stray.has(h))
      issues.push({
        code: "unknown_home",
        home: h,
        message: `plan claim names home ${h}, which the town does not have`,
      });

  // A finish never lives on a plan.
  const planClaims: Record<string, PartsClaimIn[]> = {};
  for (const id of Object.keys(plans).sort()) {
    const kept: PartsClaimIn[] = [];
    for (const c of sortClaims(plans[id]!.claims)) {
      const value: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(c.value)) {
        if (v && typeof v === "object" && (v as { kind?: string }).kind === "finish")
          issues.push({
            code: "finish_on_plan",
            id: k,
            message: `plan ${id} carries a finish at ${k}; colours belong to a home`,
          });
        else value[k] = v;
      }
      kept.push({ ...c, value });
    }
    planClaims[id] = kept;
  }
  // Each plan merged on its own, in plan space: the hash and the missing `w` come from here.
  const planMerged: Record<string, Map<string, Part>> = {};
  for (const id of Object.keys(planClaims)) {
    const r = mergeParts(planClaims[id]!.map((c) => ({ ...c, origin: "plan" as const })));
    planMerged[id] = new Map(r.parts.map((p) => [p.key, p.part]));
    // A plan nobody points at is still checked, so a bad part on it does not pass unseen.
    if (!Object.entries(refs).some(([h, x]) => x.plan === id && known.has(h)))
      for (const i of r.issues)
        issues.push({
          code: i.code,
          id: i.key,
          message: `plan ${id}: ${i.message}`,
          ...(i.confirmed ? { confirmed: true } : {}),
        });
  }

  // Whole-building entries, once.
  const wholeClaims = ownClaims
    .map((c) => ({
      ...c,
      value: Object.fromEntries(
        Object.entries(c.value)
          .filter(([k]) => k.startsWith("*/"))
          .map(([k, v]) => [k.slice(2), v]),
      ),
    }))
    .filter((c) => Object.keys(c.value).length);
  if (wholeClaims.length) {
    const r = mergeParts(wholeClaims);
    for (const i of r.issues)
      issues.push({
        code: i.code,
        id: i.key,
        message: i.message,
        ...(i.confirmed ? { confirmed: true } : {}),
      });
    for (const mp of r.parts)
      outParts.push({ part: mp.part, p: mp.p, ...(mp.as_of ? { as_of: mp.as_of } : {}) });
  }

  for (const home of homeIds) {
    const frame = frames[home]!;
    const ref = refs[home];
    const planDef = ref ? plans[ref.plan] : undefined;
    if (ref && !planDef)
      issues.push({
        code: "unknown_plan",
        home,
        message: `home ${home} points at plan ${ref.plan}, which does not exist`,
      });
    const plan = ref && planDef ? ref.plan : null;
    const mc = mirrors[home];
    const mirror = plan ? (mc?.mirror ?? false) : false;
    // A plan's fields are capped at the weaker of the reference's and the mirror's tier; an absent mirror
    // claim is an assumption, so it counts as a guess.
    const cap: Tier = plan ? (Math.max(tierOf(ref!.method), mc ? tierOf(mc.method) : 2) as Tier) : 2;
    const size = planDef?.size;
    const planWidth = size?.width_m ?? frame.width_m;
    const ratio = size ? frame.width_m / planWidth : 1;
    const fit: "good" | "poor" | null =
      plan && size ? (Math.abs(frame.width_m - planWidth) / planWidth > FIT_LIMIT ? "poor" : "good") : null;
    if (fit === "poor")
      issues.push({
        code: "fit_poor",
        home,
        message: `home ${home} is more than 5% off its plan's width, which is evidence against sameness`,
      });

    const claims: PartsClaimIn[] = [];
    for (const c of ownClaims) {
      const value: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(c.value))
        if (k.startsWith(`${home}/`)) value[k.slice(home.length + 1)] = v;
      if (Object.keys(value).length) claims.push({ ...c, value });
    }
    // `agrees` counts only from a confirmed own claim.
    const agreed = new Map<string, { hash: string; claim: PartsClaimIn }[]>();
    for (const c of claims)
      for (const [k, v] of Object.entries(c.value))
        if (isAgrees(v)) {
          if (tierOf(c.method) === 0) agreed.set(k, [...(agreed.get(k) ?? []), { hash: v.agrees, claim: c }]);
          else
            issues.push({
              code: "agrees_not_confirmed",
              home,
              id: k,
              message: `agrees on ${k} is not a confirmed claim`,
            });
          delete c.value[k];
        }
    if (plan && planDef) {
      const merged = planMerged[plan]!;
      for (const pc of planClaims[plan]!) {
        const value: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(pc.value)) {
          if (v === null || isAgrees(v) || typeof v !== "object") {
            value[k] = v;
            continue;
          }
          let patch = v as PartialPart;
          if (mirror) patch = mirrorPatch(patch, merged.get(k), planWidth, size?.depth_m ?? box.depth_m);
          value[k] = fitPatch(patch, ratio, merged.get(k));
        }
        claims.push({ ...pc, value, origin: "plan", cap });
      }
    }
    const r = mergeParts(claims);
    for (const i of r.issues)
      issues.push({
        code: i.code,
        home,
        id: i.key,
        message: i.message,
        ...(i.confirmed ? { confirmed: true } : {}),
      });

    // Checked here: the hash must still match the plan part, or the plan has moved on.
    const checked: string[] = [];
    for (const k of [...agreed.keys()].sort()) {
      const now = planMerged[plan ?? ""]?.get(k);
      const hit = now
        ? agreed
            .get(k)!
            .filter((a) => a.hash === partHash(now))
            .sort(
              (a, b) =>
                methodStrength(a.claim.method) - methodStrength(b.claim.method) ||
                (a.claim.as_of
                  ? b.claim.as_of
                    ? cmp(b.claim.as_of, a.claim.as_of)
                    : -1
                  : b.claim.as_of
                    ? 1
                    : 0) ||
                b.claim.precedence - a.claim.precedence,
            )[0]
        : undefined;
      if (hit) {
        checked.push(k);
        // A plan part checked on this home is this home's own: it carries the check's method and day.
        const mp = r.parts.find((x) => x.key === k);
        if (mp && mp.p[3] === "plan") {
          const c = hit.claim;
          // Placement stays only where it is weaker than the check that now leads the part.
          const carried = mp.p[4] ?? (mirror && mc && tierOf(mc.method) === 2 ? "estimated" : undefined);
          const placed = carried && methodStrength(carried) > methodStrength(c.method) ? carried : undefined;
          mp.p = [
            c.method,
            c.confidence,
            c.source_key,
            "own",
            ...(placed ? [placed] : []),
          ] as MergedPart["p"];
          if (c.as_of && (c.method === "observed_photo" || c.method === "seen")) mp.as_of = c.as_of;
          else delete mp.as_of;
        }
      } else
        issues.push({
          code: "plan_changed_after_check",
          home,
          id: k,
          message: now
            ? `plan part ${k} changed after it was checked on home ${home}`
            : `plan part ${k} is gone since it was checked on home ${home}`,
        });
    }

    const { kept, issues: hidden } = dropHidden(
      r.parts.map((mp) => ({ ...mp, id: mp.part.id, side: (mp.part as { side?: Side }).side })),
      frame.exposed,
    );
    for (const h of hidden) {
      const mp = r.parts.find((x) => x.part.id === h.id);
      issues.push({
        code: h.code,
        home,
        id: h.id,
        message: h.message,
        ...(mp && tierOf(mp.p[0]) === 0 ? { confirmed: true } : {}),
      });
    }
    // Finishes the home does not state come from today's values.
    const stated = new Set(kept.flatMap((mp) => (mp.part.kind === "finish" ? [mp.part.role] : [])));
    const filled: MergedPart[] = [];
    for (const role of FINISH_ROLES) {
      const d = box.finishes?.[role];
      if (!d || stated.has(role)) continue;
      filled.push({
        key: `finish.${role}`,
        part: {
          kind: "finish",
          id: `finish.${role}`,
          role,
          color: d.color,
          ...(d.material ? { material: d.material } : {}),
        },
        p: [d.method ?? "derived", "medium", null, "own"],
      });
    }
    for (const mp of [...kept, ...filled])
      outParts.push({
        home,
        part: toBuildingFrame(mp.part, frame, box),
        p: mp.p,
        ...("as_of" in mp && mp.as_of ? { as_of: mp.as_of as string } : {}),
      });
    homesOut.push({
      home,
      plan,
      mirror,
      fit,
      ...(plan && mc && mc.mirror && tierOf(mc.method) === 2 ? { mirror_assumed: true } : {}),
      checked,
      exposed: SIDES.filter((s) => frame.exposed.includes(s)),
      frame: { u0_m: frame.u0_m, width_m: frame.width_m, first_floor_m: frame.first_floor_m },
    });
  }

  issues.sort(issueOrder);
  outParts.sort(
    (a, b) => cmp(a.home ?? "", b.home ?? "") || cmp(a.part.kind, b.part.kind) || cmp(a.part.id, b.part.id),
  );
  return {
    v: 1,
    box: { width_m: box.width_m, depth_m: box.depth_m },
    homes: homesOut,
    parts: outParts,
    issues,
  };
}

/** A home's `u` on front and back moves into the building frame; left and right run the whole depth. */
function toBuildingFrame(part: Part, frame: HomeFrame, box: Box): Part {
  const p = part as Record<string, unknown>;
  if (typeof p.u !== "number") return part;
  if (p.side === "front") return { ...part, u: p.u + frame.u0_m } as Part;
  if (p.side === "back") return { ...part, u: p.u + (box.width_m - frame.u0_m - frame.width_m) } as Part;
  return part;
}

/** Plan versions only grow: an id the previous version had must still be there, as a part or as a `null`. */
export function checkPlanVersion(previous: PlanIn | undefined, next: PlanIn): Issue[] {
  const issues: Issue[] = [];
  for (const c of next.claims)
    for (const [k, v] of Object.entries(c.value))
      if (v && typeof v === "object" && (v as { kind?: string }).kind === "finish")
        issues.push({ code: "finish_on_plan", id: k, message: `plan carries a finish at ${k}` });
  if (previous) {
    const has = new Set(next.claims.flatMap((c) => Object.keys(c.value)));
    const had = new Set(previous.claims.flatMap((c) => Object.keys(c.value)));
    for (const id of [...had].sort())
      if (!has.has(id))
        issues.push({
          code: "plan_id_dropped",
          id,
          message: `plan part ${id} existed in the previous version and is gone; write it as null to remove it`,
        });
  }
  return issues;
}

/** A plan merged on its own, in plan space: entry key to part. */
export function planParts(plan: PlanIn): Map<string, Part> {
  const r = mergeParts(sortClaims(plan.claims).map((c) => ({ ...c, origin: "plan" as const })));
  return new Map(r.parts.map((p) => [p.key, p.part]));
}

export type FixRoute =
  | { to: "plan" }
  | { to: "exception"; home: string; part: string; pairs: [string, string][] };

/**
 * Where a "wrong" tap on an inherited part goes. `plan` is the plan the tapped home points at, `home` the
 * tapped home. If no other copy of the plan has checked the part with the value now in the plan, the fix goes
 * to the plan and every copy gets it. If another copy has, the fix is an exception on this home and each
 * pair (this home, the copy that checked the old value) is listed, because the two now disagree.
 */
export function routeFix(
  home: string,
  part: string,
  plan: PlanIn,
  own: readonly PartsClaimIn[],
  refs: Readonly<Record<string, { plan: string }>>,
  planId: string,
): FixRoute {
  const now = planParts(plan).get(part);
  const checkers = new Set<string>();
  if (now) {
    const hash = partHash(now);
    for (const c of own) {
      if (tierOf(c.method) !== 0) continue;
      for (const [k, v] of Object.entries(c.value)) {
        const i = k.indexOf("/");
        if (i < 0 || k.slice(i + 1) !== part || !isAgrees(v) || v.agrees !== hash) continue;
        const other = k.slice(0, i);
        if (other !== home && refs[other]?.plan === planId) checkers.add(other);
      }
    }
  }
  if (!checkers.size) return { to: "plan" };
  return {
    to: "exception",
    home,
    part,
    pairs: [...checkers].sort().map((o) => [home, o] as [string, string]),
  };
}

export interface Promoted {
  /** The plan: size and one claim per source claim, in plan space. */
  plan: PlanIn;
  /** The home's own claims with the promoted entries replaced by `agrees`. */
  own: PartsClaimIn[];
  ref: PlanRef;
  mirror: MirrorClaim;
}

/**
 * Promote a checked home to a plan. The home's confirmed part entries become the plan's claims (same method,
 * confidence, source and day), and the home keeps an `agrees` entry for each with the hash of the plan part,
 * carrying the check's own evidence. The home points at the new plan, not mirrored, on the given evidence.
 * Entries that are not confirmed, are `null`, are finishes or are already `agrees` stay on the home.
 */
export function promoteToPlan(
  home: string,
  own: readonly PartsClaimIn[],
  size: PlanSize,
  evidence: Evidence,
  planId: string,
): Promoted {
  const prefix = `${home}/`;
  const promoted = new Set<string>();
  const planClaims: PartsClaimIn[] = [];
  const kept: PartsClaimIn[] = [];
  // Only entries the home's confirmed claims resolve to a whole part are lifted: a removed entry or a partial
  // patch with no complete base beneath it stays on the home.
  const confirmed: PartsClaimIn[] = [];
  for (const c of sortClaims([...own])) {
    if (tierOf(c.method) !== 0) continue;
    const value: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(c.value)) {
      if (!k.startsWith(prefix) || isAgrees(v)) continue;
      if (v && typeof v === "object" && (v as { kind?: string }).kind === "finish") continue;
      value[k.slice(prefix.length)] = v;
    }
    if (Object.keys(value).length) confirmed.push({ ...c, value, origin: "plan" });
  }
  const whole = new Set(mergeParts(confirmed).parts.map((p) => p.key));
  for (const c of sortClaims([...own])) {
    const rest: Record<string, unknown> = {};
    const lift: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(c.value)) {
      const key = k.startsWith(prefix) ? k.slice(prefix.length) : null;
      const part = v && typeof v === "object" && !isAgrees(v) ? (v as { kind?: string }) : null;
      if (
        key &&
        whole.has(key) &&
        tierOf(c.method) === 0 &&
        (v === null || (part && part.kind !== "finish"))
      ) {
        lift[key] = v;
        promoted.add(key);
      } else rest[k] = v;
    }
    if (Object.keys(lift).length)
      planClaims.push({ ...c, id: `${planId}:${c.id}`, value: lift, origin: "plan" });
    if (Object.keys(rest).length) kept.push({ ...c, value: rest });
  }
  const plan: PlanIn = { claims: planClaims, size };
  const merged = mergeParts(planClaims);
  const parts = new Map(merged.parts.map((p) => [p.key, p]));
  // One `agrees` claim per distinct check, so each key keeps the method and day of the claim that leads it.
  const groups = new Map<string, PartsClaimIn>();
  for (const key of [...promoted].sort()) {
    const mp = parts.get(key);
    if (!mp) continue;
    const [method, confidence, source_key] = mp.p;
    const as_of = mp.as_of ?? null;
    const gk = JSON.stringify([method, confidence, source_key, as_of]);
    let g = groups.get(gk);
    if (!g)
      groups.set(
        gk,
        (g = {
          id: `${planId}:agrees:${groups.size}`,
          value: {},
          method,
          confidence,
          precedence: 100,
          as_of,
          source_key,
          origin: "own",
        }),
      );
    g.value[`${prefix}${key}`] = { agrees: partHash(mp.part) };
  }
  return {
    plan,
    own: [...kept, ...groups.values()],
    ref: { plan: planId, ...evidence },
    mirror: { mirror: false, ...evidence },
  };
}

export interface Looking {
  home: string;
  /** Codes in this order: `plan_changed_after_check`, then `fit_poor`. */
  concerns: { code: "plan_changed_after_check" | "fit_poor"; parts: string[] }[];
}

/**
 * The homes that need looking at again: a plan part changed after a copy checked it, or the copy's width is
 * off its plan. Each lists the parts concerned: the changed ones, or for a poor fit the parts the home inherits.
 */
export function needsLooking(house: House): Looking[] {
  const codes = ["plan_changed_after_check", "fit_poor"] as const;
  const out: Looking[] = [];
  for (const home of [...new Set(house.issues.flatMap((i) => (i.home ? [i.home] : [])))].sort()) {
    const concerns: Looking["concerns"] = [];
    for (const code of codes) {
      const hits = house.issues.filter((i) => i.home === home && i.code === code);
      if (!hits.length) continue;
      const parts =
        code === "fit_poor"
          ? house.parts.filter((x) => x.home === home && x.p[3] === "plan").map((x) => x.part.id)
          : hits.flatMap((i) => (i.id ? [i.id] : []));
      concerns.push({ code, parts: [...new Set(parts)].sort() });
    }
    if (concerns.length) out.push({ home, concerns });
  }
  return out;
}
