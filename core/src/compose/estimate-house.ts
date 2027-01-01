// The house steps inside `estimate()`: home boxes, mirrors, guessed parts, then `composeBuilding`, then the
// doors of the composed house. Pure: claims and today's values in, estimates and one `House` out. Each output
// keeps its own method; a part that someone confirmed is never turned into an estimate here.
import {
  type Confidence,
  type FinishRole,
  HomeFrame,
  type House,
  MAX_RISER_M,
  type Method,
  type PlanSize,
  SIDES,
  spanToU,
} from "@opentown/contracts";
import { MAX_STEP_RISE_M, MIN_STEP_RISE_M } from "../estimators/entrances";
import { describedSides, estimateParts, type SeenParts } from "../estimators/parts";
import type { WindowLook } from "../estimators/window-rules";
import { type Candidate, pick } from "../resolve/pick";
import { buildingFrame, wallAt } from "./frame";
import { type Box, composeBuilding, issueOrder, type MirrorClaim, type PlanIn, type PlanRef } from "./house";
import { type PartsClaimIn, type Tier, tierOf } from "./merge";

/** The keys the house steps read; resolve loads their raw claims (never the estimator's own). */
export const HOUSE_CLAIM_KEYS = ["form.parts", "form.frame", "plan.ref", "plan.mirror"] as const;

/** One claim on a house key, as resolve loads it. */
export interface HouseClaimRow {
  entity_id: string;
  key: string;
  id: string;
  value: unknown;
  method: Method;
  confidence: Confidence;
  precedence: number;
  as_of: string | null;
  source_key: string | null;
}

/** A house plan the town has: its stable key (what `plan.ref` names), its claims and its size. */
export interface PlanSource {
  entity_id: string;
  stable_key: string;
  size?: PlanSize | null;
}

interface HomeLike {
  number?: string;
  unit?: string | null;
  span: [number, number] | null;
}
export interface HomesValue {
  arrangement?: string;
  homes: HomeLike[];
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** A home's id in `<home>/<part id>` keys: its number (and unit), lowercase, with no slash. Unique per building. */
export function homeIds(homes: readonly HomeLike[]): string[] {
  const used = new Set<string>();
  return homes.map((h, i) => {
    let id = slug([h.number ?? "", h.unit ?? ""].filter(Boolean).join("-")) || `h${i + 1}`;
    while (used.has(id)) id = `${id}-${i + 1}`;
    used.add(id);
    return id;
  });
}

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const cand = (r: HouseClaimRow, value: unknown): Candidate => ({
  id: r.id,
  value,
  method: r.method,
  confidence: r.confidence,
  precedence: r.precedence,
  as_of: r.as_of,
  source_key: r.source_key,
});

/** Per entry key, the claim that wins it: the same ranking resolve uses. */
function entryWinners(rows: readonly HouseClaimRow[], key: string): Map<string, Candidate> {
  const by = new Map<string, Candidate[]>();
  for (const r of rows)
    if (r.key === key && isMap(r.value))
      for (const [k, v] of Object.entries(r.value)) {
        let l = by.get(k);
        if (!l) by.set(k, (l = []));
        l.push(cand(r, v));
      }
  const out = new Map<string, Candidate>();
  for (const [k, l] of by) out.set(k, pick(l)!);
  return out;
}

const partsClaims = (rows: readonly HouseClaimRow[], origin: "own" | "plan"): PartsClaimIn[] =>
  rows
    .filter((r) => r.key === "form.parts" && isMap(r.value))
    .map((r) => ({
      id: r.id,
      value: r.value as Record<string, unknown>,
      method: r.method,
      confidence: r.confidence,
      precedence: r.precedence,
      as_of: r.as_of,
      source_key: r.source_key,
      origin,
    }));

const EDGE = 1e-6;

/**
 * Each home's box and exposed sides from today's `homes` spans (which run right to left as seen from the
 * street) and the foundation height. A home at an end of a row shows that end; one in the middle shows
 * neither. Homes with no span (single, or stacked) take the whole front and show every side.
 */
export function estimateFrames(
  homes: HomesValue,
  ids: readonly string[],
  width_m: number,
  foundation_m: number,
): Record<string, HomeFrame> {
  const out: Record<string, HomeFrame> = {};
  homes.homes.forEach((h, i) => {
    const id = ids[i]!;
    if (homes.arrangement === "side_by_side" && h.span) {
      const { u0_m, width_m: w } = spanToU(h.span, width_m, "front");
      const exposed = SIDES.filter(
        (s) => (s !== "right" || h.span![0] <= EDGE) && (s !== "left" || h.span![1] >= 1 - EDGE),
      );
      out[id] = { u0_m: round(u0_m), width_m: round(w), first_floor_m: foundation_m, exposed };
    } else out[id] = { u0_m: 0, width_m: round(width_m), first_floor_m: foundation_m, exposed: [...SIDES] };
  });
  return out;
}

/**
 * Which hand a home is, from where its party wall is. A plan is drawn as the left-hand half of a pair (party
 * wall on its right, as seen from the street), so a home whose party wall is on its left is the mirror image.
 * A home with no party wall, or with one on both sides, has no evidence either way: nothing is written.
 */
export function estimateMirror(frame: HomeFrame): boolean | null {
  const left = frame.exposed.includes("left");
  const right = frame.exposed.includes("right");
  if (left && right) return null;
  if (!left && !right) return null;
  return !left;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

export interface HouseStepInput {
  ring: [number, number][];
  /** The outline as publishing writes it: the estimator judges its parts on this, every other part on `ring`. */
  published_ring?: [number, number][];
  /** The snapped front bearing, degrees. */
  front_bearing_deg: number;
  homes: HomesValue;
  /** Raw claims on this building. */
  claims: readonly HouseClaimRow[];
  /** Plans by stable key, with their claims. */
  plans: Readonly<Record<string, { claims: readonly HouseClaimRow[]; size?: PlanSize | null }>>;
  foundation_m: number;
  finishes?: Box["finishes"];
  /** Parts the estimator guesses (rung 7), keyed `<home>/<part id>`. */
  guessed?: readonly PartsClaimIn[];
  /** What the estimator needs to guess windows and a door per home; without it nothing is guessed. */
  guess?: {
    storeys: number;
    storey_m: number;
    /** Wall height above the first floor; estimated windows stay under it. */
    above_floor_m?: number;
    bay_m: number;
    /** Age, style and key for the window rules; without it every estimated window is the plain one. */
    look?: WindowLook;
    door: { width_m: number; height_m: number };
  };
}

export interface HouseStepOutput {
  ids: string[];
  /** Frames and mirrors the estimator writes: only the homes nothing else describes. */
  frameEstimates: Record<string, HomeFrame>;
  mirrorEstimates: Record<string, boolean>;
  /** Homes whose estimated front door fits nowhere on the wall: they get no door and no steps. */
  doorless: string[];
  /** Null when no part but a filled-in finish describes any home (the building keeps today's look). */
  house: House | null;
}

/** Everything `composeBuilding` is given for one building, as the house step works it out from the claims. */
export interface HouseParts {
  ids: string[];
  frameEstimates: Record<string, HomeFrame>;
  mirrorEstimates: Record<string, boolean>;
  own: PartsClaimIn[];
  plans: Record<string, PlanIn>;
  refs: Record<string, PlanRef>;
  mirrors: Record<string, MirrorClaim>;
  frames: Record<string, HomeFrame>;
  box: Box;
  issues: House["issues"];
  doorless: Set<string>;
}

/** The claims in, as `composeBuilding` takes them: frames, references, mirrors, plans and own entries. */
export function houseParts(input: HouseStepInput): HouseParts {
  const ids = homeIds(input.homes.homes);
  const f = buildingFrame(input.ring, input.front_bearing_deg);
  const issues: House["issues"] = [];

  // Frames: a claimed box wins per home; the estimate fills the homes nobody describes.
  const guess = estimateFrames(input.homes, ids, f.W, input.foundation_m);
  const framed = entryWinners(input.claims, "form.frame");
  const frames: Record<string, HomeFrame> = {};
  const frameEstimates: Record<string, HomeFrame> = {};
  for (const id of ids) {
    const w = framed.get(id);
    const parsed = w && w.value !== null ? HomeFrame.safeParse(w.value) : null;
    if (w && w.value !== null && !parsed?.success)
      issues.push({ code: "invalid_frame", home: id, message: `the box given for home ${id} is not valid` });
    if (parsed?.success) frames[id] = parsed.data;
    else {
      frames[id] = guess[id]!;
      frameEstimates[id] = guess[id]!;
    }
  }

  // Mirrors: a claimed one wins; a reference with none gets one from the party wall, as estimated.
  const refWins = entryWinners(input.claims, "plan.ref");
  const mirrorWins = entryWinners(input.claims, "plan.mirror");
  const refs: Record<string, PlanRef> = {};
  for (const [home, w] of refWins) {
    const plan = isMap(w.value) && typeof w.value.plan === "string" ? w.value.plan : null;
    if (plan) refs[home] = { plan, method: w.method, confidence: w.confidence, source_key: w.source_key };
  }
  const mirrors: Record<string, MirrorClaim> = {};
  for (const [home, w] of mirrorWins)
    if (typeof w.value === "boolean")
      mirrors[home] = {
        mirror: w.value,
        method: w.method,
        confidence: w.confidence,
        source_key: w.source_key,
      };
  const mirrorEstimates: Record<string, boolean> = {};
  for (const id of ids) {
    if (!refs[id] || mirrors[id]) continue;
    const m = estimateMirror(frames[id]!);
    if (m === null) continue;
    mirrorEstimates[id] = m;
    mirrors[id] = { mirror: m, method: "estimated", confidence: "low", source_key: null };
  }

  const plans: Record<string, PlanIn> = {};
  for (const [key, p] of Object.entries(input.plans))
    plans[key] = { claims: partsClaims(p.claims, "plan"), ...(p.size ? { size: p.size } : {}) };

  const ownClaims = partsClaims(input.claims, "own");
  const seen: SeenParts = { decks: new Map(), doors: new Map() };
  const described = describedSides(
    ownClaims,
    ids,
    // Each home's plan claims carry the cap `composeBuilding` gives them: the weaker of the reference's and
    // the mirror's tier, an absent mirror counting as a guess.
    Object.fromEntries(
      Object.entries(refs).map(([home, r]) => {
        const cap = Math.max(tierOf(r.method), mirrors[home] ? tierOf(mirrors[home].method) : 2) as Tier;
        return [home, (plans[r.plan]?.claims ?? []).map((c) => ({ ...c, cap }))] as const;
      }),
    ),
    frames,
    f.W,
    Object.fromEntries(Object.entries(mirrors).map(([home, m]) => [home, m.mirror])),
    seen,
  );
  const doorless = new Set<string>();
  const estimated = input.guess
    ? estimateParts({
        doorless,
        ids,
        frames,
        width_m: f.W,
        depth_m: f.D,
        described,
        seen,
        footprint: input.published_ring ? buildingFrame(input.published_ring, input.front_bearing_deg) : f,
        ...input.guess,
      })
    : [];
  const own = [...ownClaims, ...(input.guessed ?? []), ...estimated];
  const box: Box = {
    width_m: f.W,
    depth_m: f.D,
    ...(input.finishes ? { finishes: input.finishes } : {}),
  };
  return { ids, frameEstimates, mirrorEstimates, own, plans, refs, mirrors, frames, box, issues, doorless };
}

export function houseStep(input: HouseStepInput): HouseStepOutput {
  const { ids, frameEstimates, mirrorEstimates, own, plans, refs, mirrors, frames, box, issues, doorless } =
    houseParts(input);
  const house = composeBuilding(own, plans, refs, mirrors, frames, box);
  house.issues.push(...issues);
  house.issues.sort(issueOrder);
  return {
    ids,
    frameEstimates,
    mirrorEstimates,
    doorless: [...doorless],
    house: house.parts.some((p) => p.part.kind !== "finish") ? house : null,
  };
}

/** The finish roles today's keys give: `wall.*`, `trim.color`, `roof.*`. `how` says how each key is known. */
export function finishesFrom(
  v: Readonly<Record<string, unknown>>,
  how: (key: string) => Method,
): NonNullable<Box["finishes"]> {
  const out: NonNullable<Box["finishes"]> = {};
  const str = (k: string) => (typeof v[k] === "string" && v[k] ? (v[k] as string) : null);
  const set = (role: FinishRole, colorKey: string, materialKey?: string) => {
    const color = str(colorKey);
    if (!color) return;
    const material = materialKey ? str(materialKey) : null;
    out[role] = { color, ...(material ? { material } : {}), method: how(colorKey) };
  };
  set("wall", "wall.color", "wall.material");
  set("trim", "trim.color");
  set("roof", "roof.color", "roof.cover");
  return out;
}

/** A door of the composed house, in local metres, ready for the walk estimate. */
export interface HouseDoor {
  home: number;
  e: number;
  n: number;
  bearing_deg: number;
  steps: number;
  rise_m: number;
  /** True when the door's own claim is a guess (derived or estimated). */
  guessed: boolean;
}

const GUESS: readonly Method[] = ["derived", "estimated"];
const isGuess = (p: readonly (Method | string | null | undefined)[]) =>
  GUESS.includes(p[0] as Method) || (p[4] !== undefined && GUESS.includes(p[4] as Method));

/** The home whose front span holds building position `u`, when the homes carry boxes. */
function homeAt(house: House, u: number): string | undefined {
  return house.homes.find((h) => h.frame && u >= h.frame.u0_m && u <= h.frame.u0_m + h.frame.width_m)?.home;
}

/**
 * The front doors of a composed house as walk-ready doors: where the wall is at the door's middle (found by
 * the same ray the engine casts), which way it faces, and the steps up to it. The steps are the `steps`
 * part under the door; with none, the home's floor height over the ground as the estimator would count it.
 */
export function doorsFromHouse(
  house: House,
  ring: [number, number][],
  front_bearing_deg: number,
  ids: readonly string[],
  stepRiseAsked: number,
): HouseDoor[] {
  const stepRise = Math.min(MAX_STEP_RISE_M, Math.max(MIN_STEP_RISE_M, stepRiseAsked || MAX_RISER_M));
  const f = buildingFrame(ring, front_bearing_deg);
  const out: HouseDoor[] = [];
  const parts = house.parts;
  for (const pp of parts) {
    const d = pp.part;
    if (d.kind !== "door" || d.side !== "front") continue;
    // A door written for the whole building belongs to the home whose front span holds its middle (the first home otherwise).
    const owner = pp.home ?? homeAt(house, d.u + d.w / 2) ?? ids[0];
    if (owner === undefined) continue;
    const home = ids.indexOf(owner);
    if (home < 0) continue;
    const hit = wallAt(f, "front", d.u + d.w / 2);
    if (!hit) continue;
    const under = parts.find(
      (x) =>
        x.part.kind === "steps" &&
        (x.home ?? owner) === owner &&
        x.part.side === "front" &&
        Math.abs(x.part.u + x.part.w / 2 - (d.u + d.w / 2)) <= (x.part.w + d.w) / 2,
    );
    let rise = 0;
    let steps = 0;
    if (under && under.part.kind === "steps") {
      rise = under.part.rise_m;
      steps = rise >= 0.1 ? Math.ceil(rise / stepRise - 1e-9) : 0;
    } else {
      rise = Math.max(0, house.homes.find((h) => h.home === owner)?.frame?.first_floor_m ?? 0);
      steps = rise >= 0.1 ? Math.ceil(rise / stepRise - 1e-9) : 0;
    }
    const bearing = ((Math.atan2(hit.normal[0], hit.normal[1]) * 180) / Math.PI + 360) % 360;
    out.push({
      home,
      e: round(hit.p[0]),
      n: round(hit.p[1]),
      bearing_deg: Math.round(bearing * 10) / 10,
      steps,
      rise_m: steps ? round(rise) : 0,
      guessed: isGuess(pp.p) || (under ? isGuess(under.p) : false),
    });
  }
  return out.sort((a, b) => a.home - b.home || a.e - b.e || a.n - b.n);
}
