// Estimators fill what no source gives, as claims with method `estimated` and confidence `low`.
// Generic rules only; every table and number comes from settings (core defaults, overridden by the
// town pack). A pick that needs variety is seeded by the entity's stable key, so it holds across
// releases. Measured values are never touched: an estimate is written only where nothing else is.
import {
  type Confidence,
  floorHeightM,
  House,
  hasBlocks,
  MAX_RISER_M,
  type Method,
  type Projector,
} from "@opentown/contracts";
import {
  doorsFromHouse,
  finishesFrom,
  type HomesValue,
  type HouseClaimRow,
  type HouseStepInput,
  homeIds,
  houseStep,
  type PlanSource,
} from "../compose/estimate-house";
import { buildingFrame, wallAt } from "../compose/frame";
import { publishedRing } from "../compose/published";
import {
  type Door,
  type DoorStyle,
  estimateDoors,
  estimateWalks,
  type NearRoad,
  nearestRoadIds,
  type WalkStyle,
} from "./entrances";
import { ringCentre } from "./front";
import { type AddressPoint, estimateHomes, type HomeRecord } from "./homes";
import { poleHeading } from "./poles";
import { type DropBuilding, dropSettings, estimateDrops, estimateWires, wireSettings } from "./wires";

export interface EstimateInput {
  settings: Record<string, unknown>;
  /** The town's frame; doors and walks are stored as longitude and latitude. */
  frame?: Projector;
  poles?: PoleInput[];
  /** Raw claims on the house keys (`form.parts`, `form.frame`, `plan.ref`, `plan.mirror`), buildings and plans alike. */
  house_claims?: HouseClaimRow[];
  /** The house plans the town has. */
  plans?: PlanSource[];
  buildings: {
    entity_id: string;
    stable_key: string;
    /** Exterior ring in local metres (east, north). */
    ring: [number, number][];
    /** True bearing the front faces: the footprint wall that looks toward the street, degrees. */
    front_bearing_deg: number | null;
    /** Raw true bearing from the building's middle to its nearest road centreline, measured in metres. */
    road_bearing_deg?: number | null;
    /** What stands and runs around the building, in local metres, for doors and walks. */
    site?: {
      others: [number, number][][];
      /** The things the `others` and `lots` outlines belong to, when known. */
      other_ids?: string[];
      roads: NearRoad[];
      lots?: [number, number][][];
      lot_ids?: string[];
    };
    /** Values resolved before estimating. */
    values: Record<string, unknown>;
    /** Colour and material values safe to publish inside `house`; falls back to `values`. */
    finish_values?: Record<string, unknown>;
    /** How each resolved value is known; a key missing here counts as derived. */
    methods?: Record<string, Method>;
    /** False for a building outside every published area: massing only, no homes, doors or walks. */
    in_published_area?: boolean;
    /** Per-home records linked to the building, address points inside it, and nearby ones. */
    homes?: {
      /** The things whose claims it was read from: the records and the address points inside. Neighbours that vote are added by the estimate. */
      thing_ids?: string[];
      records: HomeRecord[];
      inside: AddressPoint[];
      neighbours: AddressPoint[];
      source_id: string | null;
    };
  }[];
}

/** A pole (a point), with the roads around it in local metres. */
export interface PoleInput {
  entity_id: string;
  stable_key: string;
  at: [number, number];
  roads: NearRoad[];
  /** Values resolved before estimating; a stated heading is never replaced. */
  values: Record<string, unknown>;
}

/**
 * What an estimate was worked out from, named exactly. Empty on all three when it used nothing about
 * the thing: a usual value for the area.
 */
export interface EstimateInputs {
  /** Keys of the thing's own resolved claims it read. */
  keys: string[];
  /** Things whose outline it read (its own, the road beside it, a neighbour). */
  outlines: string[];
  /** Other things whose recorded claims it read. */
  things: string[];
}

const uniq = (xs: string[]) => [...new Set(xs)].sort();

export interface Estimate {
  entity_id: string;
  key: string;
  value: unknown;
  note: string;
  inputs: EstimateInputs;
  /** How the value is known; `estimated` when absent. A value composed from claims keeps what they say. */
  method?: Method;
  confidence?: Confidence;
  /** The source an estimate rests on, when it composes recorded values (for credit and licences). */
  source_id?: string | null;
}

interface Swatch {
  wall_material: string;
  wall_color: string;
  trim_color: string;
  roof_color: string;
  weight?: number;
}

function fnv(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function longAxisBearing(ring: [number, number][]): number {
  let best: { area: number; bearing: number } | null = null;
  const pts =
    ring.length > 1 && ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1]
      ? ring.slice(0, -1)
      : ring;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < 0.3) continue;
    const a = (q[0] - p[0]) / len;
    const c = (q[1] - p[1]) / len;
    const along = pts.map(([x, y]) => x * a + y * c);
    const across = pts.map(([x, y]) => y * a - x * c);
    const sa = Math.max(...along) - Math.min(...along);
    const sc = Math.max(...across) - Math.min(...across);
    if (!best || sa * sc < best.area - 1e-6) {
      const deg = (Math.atan2(a, c) * 180) / Math.PI + (sa >= sc ? 0 : 90);
      best = { area: sa * sc, bearing: Math.round((((deg % 180) + 180) % 180) * 10) / 10 };
    }
  }
  return best?.bearing ?? 0;
}

export type BuildingLook = "storefront" | "school" | "apartment" | "house";

/**
 * The look the town's property type asks for: the setting `estimate.look_by_type` maps the type's words (compared
 * without case or surrounding space) to a look. A type the setting does not name, or no type, gives null, so the
 * building keeps the house palette it has today.
 */
export function lookOfType(s: Record<string, unknown>, type: unknown): BuildingLook | null {
  if (typeof type !== "string") return null;
  const map = (s["estimate.look_by_type"] ?? {}) as Record<string, string>;
  const word = type.trim().toLowerCase();
  const hit = Object.entries(map).find(([k]) => k.trim().toLowerCase() === word)?.[1];
  return hit === "storefront" || hit === "school" || hit === "apartment" || hit === "house" ? hit : null;
}

/**
 * The finishes the palette gives a building: wall material and colour, trim and roof colour, from its stable key
 * and build year. A property type that maps to a look with its own swatches (`estimate.palette_by_look`) draws
 * from those instead of the house palette. Always a guess: it is never written as a claim.
 */
export function palettePick(
  s: Record<string, unknown>,
  stableKey: string,
  year: number | null,
  type?: unknown,
): Record<string, unknown> {
  const palette = (s["estimate.palette"] ?? []) as Swatch[];
  const byEra = (s["estimate.palette_by_era"] ?? []) as { until_year: number; palette: Swatch[] }[];
  const era = year !== null ? byEra.find((e) => year <= e.until_year)?.palette : undefined;
  const look = lookOfType(s, type);
  const own = look ? ((s["estimate.palette_by_look"] ?? {}) as Record<string, Swatch[]>)[look] : undefined;
  const swatches = own?.length ? own : era?.length ? era : palette;
  if (!swatches.length) return {};
  const total = swatches.reduce((t, w) => t + (w.weight ?? 1), 0);
  let r = (fnv(stableKey) / 4294967296) * total;
  let pick = swatches[0]!;
  for (const w of swatches) {
    r -= w.weight ?? 1;
    if (r < 0) {
      pick = w;
      break;
    }
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of [
    ["wall.material", pick.wall_material],
    ["wall.color", pick.wall_color],
    ["trim.color", pick.trim_color],
    ["roof.color", pick.roof_color],
  ] as const)
    if (value !== undefined && value !== null) out[key] = value;
  return out;
}

export function estimate(input: EstimateInput): Estimate[] {
  const s = input.settings;
  const storey = num(s["estimate.storey_height_m"]) ?? 3;
  const minRise = num(s["estimate.gable_min_rise_m"]) ?? 1;
  const bay = num(s["estimate.window_bay_m"]) ?? 2.6;
  const defaultTop = num(s["estimate.default_height_m"]) ?? 7;
  const eaveShare = num(s["estimate.eave_share_of_height"]) ?? 0.72;
  const foundationSet = num(s["estimate.foundation_m"]) ?? 0.6;
  const byStyle = (s["estimate.roof_form_by_style"] ?? {}) as Record<string, string>;
  const out: Estimate[] = [];
  const ctx = houseContext(input);
  const dropTargets: DropBuilding[] = [];
  const dropIds = new Map<string, string>();

  for (const b of input.buildings) {
    const v = b.values;
    const mine = new Set<string>();
    // Own claims that were there before estimating; an estimate's inputs are traced through the earlier ones.
    const won = new Set(Object.keys(v));
    const via = new Map<string, EstimateInputs>();
    const from = (keys: string[], outlines: string[] = [], things: string[] = []): EstimateInputs => {
      const own: string[] = [];
      let o = [...outlines];
      let t = [...things];
      for (const k of keys) {
        const e = via.get(k);
        if (e) {
          own.push(...e.keys);
          o = [...o, ...e.outlines];
          t = [...t, ...e.things];
        } else if (won.has(k)) own.push(k);
      }
      return { keys: uniq(own), outlines: uniq(o), things: uniq(t) };
    };
    const add: Add = (key, value, note, source_id, how, inputs) => {
      if (v[key] === undefined && value !== undefined && value !== null) {
        out.push({
          entity_id: b.entity_id,
          key,
          value,
          note,
          inputs: inputs ?? from([]),
          ...(source_id ? { source_id } : {}),
          ...(how ?? {}),
        });
        via.set(key, inputs ?? from([]));
        v[key] = value;
        mine.add(key);
      }
    };
    const base = num(v["height.base_elevation_m"]) ?? 0;
    let top = num(v["height.top_elevation_m"]);
    const stories0 = num(v.stories);
    if (top === null) {
      top = base + (stories0 ? stories0 * storey + 1.5 : defaultTop);
      add(
        "height.top_elevation_m",
        Math.round(top * 100) / 100,
        "from storeys, or the default height",
        null,
        undefined,
        from(["height.base_elevation_m", "stories"]),
      );
    }
    let eave = num(v["height.eave_elevation_m"]);
    if (eave === null) {
      eave = base + (top - base) * eaveShare;
      add(
        "height.eave_elevation_m",
        Math.round(eave * 100) / 100,
        "a share of the measured height",
        null,
        undefined,
        from(["height.base_elevation_m", "height.top_elevation_m"]),
      );
    }
    // A low house with blocks sits lower, so its wall is tall enough for a door and windows (as the engine does).
    const foundation = floorHeightM(foundationSet, eave - base, hasBlocks(v["form.blocks"]));
    const style =
      typeof v["building.style"] === "string" ? byStyle[v["building.style"] as string] : undefined;
    add(
      "roof.form",
      style ?? (top - eave >= minRise ? "gable" : "flat"),
      style ? "from the assessor style" : "from ridge minus eave",
      null,
      undefined,
      style ? from(["building.style"]) : from(["height.top_elevation_m", "height.eave_elevation_m"]),
    );
    add(
      "roof.ridge_bearing_deg",
      longAxisBearing(b.ring),
      "long axis of the footprint",
      null,
      undefined,
      from([], [b.entity_id]),
    );
    add(
      "stories",
      Math.max(1, Math.round((eave - base - foundation) / storey)),
      "eave height over storey height",
      null,
      undefined,
      from(["height.base_elevation_m", "height.eave_elevation_m", "form.blocks"]),
    );
    if (b.front_bearing_deg !== null)
      add(
        "frame.front_bearing_deg",
        (Math.round(b.front_bearing_deg * 10) / 10) % 360,
        b.road_bearing_deg == null || b.road_bearing_deg === b.front_bearing_deg
          ? "toward the nearest road"
          : "the longest wall facing the nearest road",
        null,
        undefined,
        from([], [b.entity_id, ...nearestRoadIds(ringCentre(b.ring), b.site?.roads ?? [])]),
      );
    const detailed = b.in_published_area !== false;
    if (detailed && b.homes && (v["structure.kind"] ?? "building") === "building") {
      const { source_id, thing_ids: _things, ...rest } = b.homes;
      const voters = new Set<AddressPoint>();
      const h = estimateHomes(
        {
          ring: b.ring,
          front_bearing_deg: num(v["frame.front_bearing_deg"]),
          storeys: num(v.stories),
          ...rest,
        },
        voters,
      );
      if (h)
        add(
          "homes",
          h,
          "records and address points; arrangement and sides estimated",
          source_id,
          undefined,
          from(
            ["frame.front_bearing_deg", "stories"],
            [b.entity_id],
            [
              ...new Set([
                ...(b.homes.thing_ids ?? []),
                ...[...voters].flatMap((p) => (p.entity_id ? [p.entity_id] : [])),
              ]),
            ],
          ),
        );
    }
    // Guessed colours come before the house, which fills a home's missing finishes from them. A palette
    // pick is a pure function of the building's stable key, so the viewer recomputes it from that key: it
    // fills the house's finishes here but is never written as a claim.
    for (const [key, value] of Object.entries(
      palettePick(s, b.stable_key, num(v["built.year"]), v["building.style"]),
    ))
      if (v[key] === undefined) {
        v[key] = value;
        mine.add(key);
      }
    const houseRun = detailed && (v["structure.kind"] ?? "building") === "building";
    const houseInputs = !houseRun
      ? null
      : from(
          [...won, ...via.keys()].filter((k) => k !== "house"),
          [b.entity_id],
          (input.plans ?? [])
            .filter((p) =>
              (ctx.byEntity.get(b.entity_id) ?? []).some((c) =>
                JSON.stringify(c.value).includes(JSON.stringify(p.stable_key)),
              ),
            )
            .map((p) => p.entity_id),
        );
    const house = houseRun
      ? composeHouse(
          b,
          ctx,
          v,
          mine,
          foundation,
          out,
          { storey_m: storey, bay_m: bay, door: doorStyle(s) },
          houseInputs!,
        )
      : null;
    // A composed house is a claim of its own here: what it was worked out from carries to what reads it.
    if (house && houseInputs && !won.has("house")) via.set("house", houseInputs);
    if (detailed && input.frame && b.site && (v["structure.kind"] ?? "building") === "building")
      addEntrances(b, input.frame, s, add, house, from, foundation);
    const front = num(v["frame.front_bearing_deg"]);
    // A building marked not standing is not published, so nothing hangs from a pole to it.
    if (
      detailed &&
      (v["structure.kind"] ?? "building") === "building" &&
      v["building.standing"] !== false &&
      b.ring.length > 2
    ) {
      const baseElev = num(v["height.base_elevation_m"]) ?? 0;
      dropIds.set(`building:${b.stable_key}:`, b.entity_id);
      dropTargets.push({
        stable_key: b.stable_key,
        ring: b.ring,
        eave_h_m: Math.max(1, (num(v["height.eave_elevation_m"]) ?? baseElev + 3) - baseElev),
        attach: house && front !== null ? serviceAttach(house.house, b.ring, front, foundation) : null,
      });
    }
  }
  for (const p of input.poles ?? []) {
    if (num(p.values["pole.heading_deg"]) !== null) continue;
    const heading = poleHeading(p.at, p.roads);
    if (heading !== null)
      out.push({
        entity_id: p.entity_id,
        key: "pole.heading_deg",
        value: heading,
        note: "toward the nearest road",
        inputs: { keys: [], outlines: uniq([p.entity_id, ...nearestRoadIds(p.at, p.roads)]), things: [] },
      });
  }
  if (input.frame && input.poles?.length) {
    const frame = input.frame;
    const toGeo = (p: [number, number]): [number, number] => {
      const g = frame.toLonLat(p[0], p[1], 0);
      return [Math.round(g[0]! * 1e8) / 1e8, Math.round(g[1]! * 1e8) / 1e8];
    };
    const ws = wireSettings(s["estimate.wires"]);
    const spans = estimateWires(input.poles, ws, toGeo);
    const drops = estimateDrops(input.poles, dropTargets, ws, dropSettings(s["estimate.wires"]), toGeo);
    const joined = new Set(spans.keys());
    for (const [id, m] of drops) spans.set(id, { ...(spans.get(id) ?? {}), ...m });
    for (const p of input.poles) dropIds.set(`pole:${p.stable_key}:`, p.entity_id);
    const poleById = new Map(input.poles.map((p) => [p.entity_id, p]));
    for (const [entity_id, value] of spans) {
      const pole = poleById.get(entity_id);
      // The poles and buildings the spans reach are named by their keys: `<kind>:<key>:<wire kind>`.
      const reached = Object.keys(value as object).flatMap((k) =>
        [...dropIds].filter(([prefix]) => k.startsWith(prefix)).map(([, id]) => id),
      );
      const poles = reached.filter((id) => poleById.has(id));
      out.push({
        entity_id,
        inputs: {
          keys: pole && "pole.height_m" in pole.values ? ["pole.height_m"] : [],
          outlines: uniq([entity_id, ...reached, ...(pole ? nearestRoadIds(pole.at, pole.roads) : [])]),
          things: uniq(poles),
        },
        key: "wire.spans",
        value,
        note: joined.has(entity_id)
          ? drops.has(entity_id)
            ? "pole to the next pole along the same side of the road, and service drops to buildings"
            : "pole to the next pole along the same side of the road"
          : "service drops to buildings",
      });
    }
  }
  return out;
}

/** Where the house description puts its `service attach` fixture: a point on the real wall and a height. */
function serviceAttach(
  house: House,
  ring: [number, number][],
  front: number,
  foundation: number,
): { at: [number, number]; h_m: number } | null {
  const f = buildingFrame(ring, front);
  for (const pp of house.parts) {
    const d = pp.part;
    if (d.kind !== "fixture" || d.type !== "service_attach") continue;
    // `v` is measured up from the first floor, which the wire heights (above the ground) do not know.
    const floor =
      house.homes.find((h) => h.home === pp.home)?.frame?.first_floor_m ??
      house.homes[0]?.frame?.first_floor_m ??
      foundation;
    const hit = wallAt(f, d.side, d.u + d.w / 2);
    if (hit) return { at: [hit.p[0], hit.p[1]], h_m: Math.max(0.5, floor + d.v + d.h / 2) };
  }
  return null;
}

type Add = (
  key: string,
  value: unknown,
  note: string,
  source_id?: string | null,
  how?: { method: Method; confidence: Confidence },
  inputs?: EstimateInputs,
) => void;

export interface HouseContext {
  byEntity: Map<string, HouseClaimRow[]>;
  plans: Record<string, { claims: HouseClaimRow[]; size?: PlanSource["size"] }>;
  /** The town's projection: with it the outline is judged as publishing will round it. */
  frame?: Projector;
}

export function houseContext(input: EstimateInput): HouseContext {
  const byEntity = new Map<string, HouseClaimRow[]>();
  for (const c of input.house_claims ?? []) {
    let l = byEntity.get(c.entity_id);
    if (!l) byEntity.set(c.entity_id, (l = []));
    l.push(c);
  }
  const plans: HouseContext["plans"] = {};
  for (const p of input.plans ?? [])
    plans[p.stable_key] = { claims: byEntity.get(p.entity_id) ?? [], size: p.size ?? null };
  return { byEntity, plans, ...(input.frame ? { frame: input.frame } : {}) };
}

/** A composed house and the home ids its doors are indexed by. */
interface HouseRun {
  house: House;
  ids: string[];
  /** True when the building has no `homes` value: its one home is `main`, and its doors name no home. */
  implicit: boolean;
  /** Homes whose estimated door fits nowhere: no door of theirs is drawn, so no steps lead to a blank wall. */
  doorless?: readonly string[];
}

/** The one home of a building whose records name none. */
const MAIN_HOME: HomesValue = { arrangement: "single", homes: [{ number: "main", unit: null, span: null }] };

/** The house step's input for one building from its resolved values; null when it has no front or no homes. */
export function houseStepInput(
  b: EstimateInput["buildings"][number],
  ctx: HouseContext,
  v: Record<string, unknown>,
  mine: ReadonlySet<string>,
  foundation: number,
  guess: { storey_m: number; bay_m: number; door: { width_m: number; height_m: number } },
): { input: HouseStepInput; ids: string[]; implicit: boolean } | null {
  const front = num(v["frame.front_bearing_deg"]);
  const recorded = v.homes as HomesValue | undefined;
  const claims = ctx.byEntity.get(b.entity_id) ?? [];
  const implicit = !recorded?.homes?.length;
  // A building whose records name no home still has one: the estimator describes it too.
  const homes = implicit ? MAIN_HOME : recorded;
  if (front === null || !homes) return null;
  // The colours this run guessed (`mine`) join the recorded ones; a recorded colour is never replaced.
  const finishVals: Record<string, unknown> = b.finish_values
    ? { ...b.finish_values, ...Object.fromEntries([...mine].map((k) => [k, v[k]])) }
    : v;
  const eave = num(v["height.eave_elevation_m"]);
  const eaveAbove = eave === null ? null : eave - (num(v["height.base_elevation_m"]) ?? 0) - foundation;
  return {
    ids: homeIds(homes.homes),
    implicit,
    input: {
      ring: b.ring,
      ...(ctx.frame ? { published_ring: publishedRing(b.ring, ctx.frame) } : {}),
      front_bearing_deg: front,
      homes,
      claims,
      plans: ctx.plans,
      foundation_m: foundation,
      guess: {
        ...guess,
        look: {
          year: num(v["built.year"]),
          style: typeof v["building.style"] === "string" ? (v["building.style"] as string) : null,
          key: b.stable_key,
        },
        storeys: num(v.stories) ?? 1,
        ...(eaveAbove !== null ? { above_floor_m: eaveAbove } : {}),
      },
      finishes: finishesFrom(finishVals, (k) => (mine.has(k) ? "estimated" : (b.methods?.[k] ?? "derived"))),
    },
  };
}

/** The settings the house step guesses from: storey height, window bay, door size and foundation height. */
export function houseGuess(s: Record<string, unknown>) {
  return {
    foundation: num(s["estimate.foundation_m"]) ?? 0.6,
    guess: {
      storey_m: num(s["estimate.storey_height_m"]) ?? 3,
      bay_m: num(s["estimate.window_bay_m"]) ?? 2.6,
      door: doorStyle(s),
    },
  };
}

/**
 * Home boxes, mirrors, then `composeBuilding`, each its own output with its own method. Every side no other
 * source describes gets estimated windows and a door; a `house` value another source gives (a person saw it
 * whole) is kept as it is.
 */
function composeHouse(
  b: EstimateInput["buildings"][number],
  ctx: HouseContext,
  v: Record<string, unknown>,
  mine: ReadonlySet<string>,
  foundation: number,
  out: Estimate[],
  guess: { storey_m: number; bay_m: number; door: { width_m: number; height_m: number } },
  inputs: EstimateInputs,
): HouseRun | null {
  const prepared = houseStepInput(b, ctx, v, mine, foundation, guess);
  if (!prepared) return null;
  const { ids, implicit } = prepared;
  if (v.house !== undefined) {
    const given = House.safeParse(v.house);
    return given.success ? { house: given.data, ids, implicit } : null;
  }
  const r = houseStep(prepared.input);
  const push = (key: string, value: unknown, note: string) =>
    out.push({ entity_id: b.entity_id, key, value, note, inputs });
  if (Object.keys(r.frameEstimates).length)
    push("form.frame", r.frameEstimates, "from the homes' spans and the foundation height");
  if (Object.keys(r.mirrorEstimates).length)
    push("plan.mirror", r.mirrorEstimates, "from which side the party wall is on");
  if (!r.house) return null;
  const guessedOnly = r.house.parts.every((p) => p.p[0] === "estimated");
  out.push({
    entity_id: b.entity_id,
    key: "house",
    value: r.house,
    note: `composed from ${r.house.parts.length} parts of the home claims and their plans`,
    inputs,
    method: guessedOnly ? "estimated" : "derived",
    confidence: guessedOnly ? "low" : "medium",
  });
  v.house = r.house;
  return { house: r.house, ids, implicit, doorless: r.doorless };
}

/** The door's size, from the `estimate.door` setting. */
function doorStyle(s: Record<string, unknown>): { width_m: number; height_m: number } {
  const d = (s["estimate.door"] ?? {}) as Partial<DoorStyle>;
  return {
    width_m: Math.max(0.5, Number(d.width_m) || DEFAULT_DOOR.width_m),
    height_m: Math.max(1.5, Number(d.height_m) || DEFAULT_DOOR.height_m),
  };
}

const DEFAULT_DOOR: DoorStyle = { material: "wood", color: "#7a5a3c", width_m: 1, height_m: 2.1 };
const DEFAULT_WALK: WalkStyle = { material: "concrete", color: "#c9c9c4", width_m: 1 };

/** A published door: where it is (longitude, latitude), which way it faces, and its steps. */
export interface PublishedDoor {
  home: number | null;
  position: [number, number];
  bearing_deg: number;
  steps: number;
  rise_m: number;
}

/**
 * Door positions, door style and walk paths, each its own field. A field that already has a value
 * (measured, photographed, or corrected) is kept, and a walk is estimated from the doors as they
 * stand, so replacing a door moves its walk too.
 */
function addEntrances(
  b: EstimateInput["buildings"][number],
  frame: Projector,
  s: Record<string, unknown>,
  add: Add,
  house: HouseRun | null,
  from: (keys: string[], outlines?: string[], things?: string[]) => EstimateInputs,
  foundation: number,
): Door[] {
  const v = b.values;
  const site = b.site!;
  const homesValue = v.homes as
    | { homes?: { span: [number, number] | null }[]; arrangement?: string }
    | undefined;
  const homes = homesValue?.homes ?? [];
  const toLocal = (p: [number, number]): [number, number] =>
    frame.toLocal(p[0], p[1], 0).slice(0, 2) as [number, number];
  const toGeo = (p: [number, number]): [number, number] => {
    const g = frame.toLonLat(p[0], p[1], 0);
    return [Math.round(g[0]! * 1e8) / 1e8, Math.round(g[1]! * 1e8) / 1e8];
  };
  // The outlines the doors and the walk are placed among: the building, the roads, the other buildings and lots around.
  const around = uniq([
    b.entity_id,
    ...site.roads.flatMap((r) => (r.entity_id ? [r.entity_id] : [])),
    ...(site.other_ids ?? []),
    ...(site.lot_ids ?? []),
  ]);
  const input = {
    ring: b.ring,
    front_bearing_deg: num(v["frame.front_bearing_deg"]),
    homes,
    arrangement: homesValue?.arrangement ?? null,
    others: site.others,
    roads: site.roads,
    lots: site.lots,
    walk_width_m: Math.max(
      0.3,
      Number((s["estimate.walk"] as WalkStyle | undefined)?.width_m) || DEFAULT_WALK.width_m,
    ),
    foundation_m: foundation,
    step_rise_m: num(s["estimate.step_rise_m"]) ?? MAX_RISER_M,
    default_surface_m: num(s["estimate.road_surface_m"]) ?? 7,
  };
  let doors: Door[];
  const given = v["door.positions"];
  if (Array.isArray(given)) {
    doors = (given as PublishedDoor[])
      .filter(
        (d) =>
          d &&
          Array.isArray(d.position) &&
          Number.isFinite(d.position[0]) &&
          Number.isFinite(d.position[1]) &&
          Number.isFinite(d.bearing_deg),
      )
      .map((d) => {
        const [e, n] = toLocal(d.position);
        return {
          home: d.home ?? null,
          e,
          n,
          bearing_deg: d.bearing_deg,
          steps: d.steps ?? 0,
          rise_m: d.rise_m ?? 0,
        };
      });
  } else {
    const estimated = estimateDoors(input);
    // The composed house's front doors replace the estimated door of their home; a home with none keeps its estimate.
    const front = num(v["frame.front_bearing_deg"]);
    const described =
      house && front !== null ? doorsFromHouse(house.house, b.ring, front, house.ids, input.step_rise_m) : [];
    const covered = new Set(described.map((d) => d.home));
    const none = new Set(house?.doorless ?? []);
    const rest = estimated.filter((d) =>
      d.home === null
        ? !described.length && !none.size
        : !covered.has(d.home) && !(house && none.has(house.ids[d.home] ?? "")),
    );
    doors = [
      ...described.map(({ guessed: _g, home, ...d }) => ({ ...d, home: house?.implicit ? null : home })),
      ...rest,
    ];
    const guessed = rest.length > 0 || described.some((d) => d.guessed);
    if (doors.length)
      add(
        "door.positions",
        doors.map(
          (d): PublishedDoor => ({
            home: d.home,
            position: toGeo([d.e, d.n]),
            bearing_deg: d.bearing_deg,
            steps: d.steps,
            rise_m: d.rise_m,
          }),
        ),
        described.length
          ? "the composed house's front doors, and the street wall for any home without one"
          : "on the wall facing the street, one per home",
        null,
        described.length
          ? { method: guessed ? "estimated" : "derived", confidence: guessed ? "low" : "medium" }
          : undefined,
        from(["frame.front_bearing_deg", "homes", "house"], [b.entity_id]),
      );
  }
  if (!doors.length) return [];
  const style = (s["estimate.door"] ?? {}) as Partial<DoorStyle>;
  add("door.style", { ...DEFAULT_DOOR, ...style }, "a plain wooden door", null, undefined, from([]));
  const walkStyle = { ...DEFAULT_WALK, ...((s["estimate.walk"] ?? {}) as Partial<WalkStyle>) };
  if (v["front_walk.paths"] === undefined) {
    const walks = estimateWalks(input, doors);
    add(
      "front_walk.paths",
      walks.map((w) => ({
        home: w.home,
        path: w.path.map(toGeo),
        reaches_sidewalk: w.reaches_sidewalk,
        ...walkStyle,
      })),
      "from each door straight to the sidewalk, clear of other buildings",
      null,
      undefined,
      from(["door.positions", "frame.front_bearing_deg"], around),
    );
  }
  return doors;
}
