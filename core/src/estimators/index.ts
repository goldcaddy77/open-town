// Estimators fill what no source gives, as claims with method `estimated` and confidence `low`.
// Generic rules only; every table and number comes from settings (core defaults, overridden by the
// town pack). A pick that needs variety is seeded by the entity's stable key, so it holds across
// releases. Measured values are never touched: an estimate is written only where nothing else is.
import type { Projector } from "@opentown/contracts";
import {
  type Door,
  type DoorStyle,
  estimateDoors,
  estimateWalks,
  type NearRoad,
  type WalkStyle,
  windowsClearOfDoors,
} from "./entrances";
import { type AddressPoint, estimateHomes, type HomeRecord } from "./homes";
import { poleHeading } from "./poles";
import { estimateWires, wireSettings } from "./wires";

export interface EstimateInput {
  settings: Record<string, unknown>;
  /** The town's frame; doors and walks are stored as longitude and latitude. */
  frame?: Projector;
  poles?: PoleInput[];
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
    site?: { others: [number, number][][]; roads: NearRoad[]; lots?: [number, number][][] };
    /** Values resolved before estimating. */
    values: Record<string, unknown>;
    /** False for a building outside every published area: massing only, no homes, doors or walks. */
    in_published_area?: boolean;
    /** Per-home records linked to the building, address points inside it, and nearby ones. */
    homes?: {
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

export interface Estimate {
  entity_id: string;
  key: string;
  value: unknown;
  note: string;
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

/** Length of the footprint edge facing the given bearing most squarely, metres. */
function frontEdge(ring: [number, number][], bearing: number): number {
  const b = (bearing * Math.PI) / 180;
  const dir: [number, number] = [Math.sin(b), Math.cos(b)];
  let best = 0;
  let bestLen = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[i + 1]!;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < 0.5) continue;
    // Outward normal either way; the facing is the absolute alignment.
    const n: [number, number] = [(q[1] - p[1]) / len, -(q[0] - p[0]) / len];
    const facing = Math.abs(n[0] * dir[0] + n[1] * dir[1]) * Math.min(1, len / 4);
    if (facing > best) {
      best = facing;
      bestLen = len;
    }
  }
  return bestLen;
}

export function estimate(input: EstimateInput): Estimate[] {
  const s = input.settings;
  const storey = num(s["estimate.storey_height_m"]) ?? 3;
  const minRise = num(s["estimate.gable_min_rise_m"]) ?? 1;
  const bay = num(s["estimate.window_bay_m"]) ?? 2.6;
  const defaultTop = num(s["estimate.default_height_m"]) ?? 7;
  const eaveShare = num(s["estimate.eave_share_of_height"]) ?? 0.72;
  const foundation = num(s["estimate.foundation_m"]) ?? 0.6;
  const byStyle = (s["estimate.roof_form_by_style"] ?? {}) as Record<string, string>;
  const palette = (s["estimate.palette"] ?? []) as Swatch[];
  const byEra = (s["estimate.palette_by_era"] ?? []) as { until_year: number; palette: Swatch[] }[];
  const out: Estimate[] = [];

  for (const b of input.buildings) {
    const v = b.values;
    const add = (key: string, value: unknown, note: string, source_id?: string | null) => {
      if (v[key] === undefined && value !== undefined && value !== null) {
        out.push({ entity_id: b.entity_id, key, value, note, ...(source_id ? { source_id } : {}) });
        v[key] = value;
      }
    };
    const base = num(v["height.base_elevation_m"]) ?? 0;
    let top = num(v["height.top_elevation_m"]);
    const stories0 = num(v.stories);
    if (top === null) {
      top = base + (stories0 ? stories0 * storey + 1.5 : defaultTop);
      add("height.top_elevation_m", Math.round(top * 100) / 100, "from storeys, or the default height");
    }
    let eave = num(v["height.eave_elevation_m"]);
    if (eave === null) {
      eave = base + (top - base) * eaveShare;
      add("height.eave_elevation_m", Math.round(eave * 100) / 100, "a share of the measured height");
    }
    const style =
      typeof v["building.style"] === "string" ? byStyle[v["building.style"] as string] : undefined;
    add(
      "roof.form",
      style ?? (top - eave >= minRise ? "gable" : "flat"),
      style ? "from the assessor style" : "from ridge minus eave",
    );
    add("roof.ridge_bearing_deg", longAxisBearing(b.ring), "long axis of the footprint");
    add(
      "stories",
      Math.max(1, Math.round((eave - base - foundation) / storey)),
      "eave height over storey height",
    );
    if (b.front_bearing_deg !== null)
      add(
        "frame.front_bearing_deg",
        (Math.round(b.front_bearing_deg * 10) / 10) % 360,
        b.road_bearing_deg == null || b.road_bearing_deg === b.front_bearing_deg
          ? "toward the nearest road"
          : "the longest wall facing the nearest road",
      );
    const detailed = b.in_published_area !== false;
    if (detailed && b.homes && (v["structure.kind"] ?? "building") === "building") {
      const { source_id, ...from } = b.homes;
      const h = estimateHomes({
        ring: b.ring,
        front_bearing_deg: num(v["frame.front_bearing_deg"]),
        storeys: num(v.stories),
        ...from,
      });
      if (h) add("homes", h, "records and address points; arrangement and sides estimated", source_id);
    }
    let doors: Door[] = [];
    if (detailed && input.frame && b.site && (v["structure.kind"] ?? "building") === "building")
      doors = addEntrances(b, input.frame, s, add);
    const year = num(v["built.year"]);
    const era = year !== null ? byEra.find((e) => year <= e.until_year)?.palette : undefined;
    const swatches = era?.length ? era : palette;
    if (swatches.length) {
      const total = swatches.reduce((t, w) => t + (w.weight ?? 1), 0);
      let r = (fnv(b.stable_key) / 4294967296) * total;
      let pick = swatches[0]!;
      for (const w of swatches) {
        r -= w.weight ?? 1;
        if (r < 0) {
          pick = w;
          break;
        }
      }
      add("wall.material", pick.wall_material, "palette pick");
      add("wall.color", pick.wall_color, "palette pick");
      add("trim.color", pick.trim_color, "palette pick");
      add("roof.color", pick.roof_color, "palette pick");
    }
    const front = num(v["frame.front_bearing_deg"]);
    if (detailed && front !== null) {
      const len = frontEdge(b.ring, front);
      const bays = Math.max(1, Math.round(len / bay));
      // A door never covers part of a window: the window moves aside, or goes.
      const doorWidth = Math.max(
        0,
        Number((s["estimate.door"] as { width_m?: number } | undefined)?.width_m) || DEFAULT_DOOR.width_m,
      );
      const w = windowsClearOfDoors(b.ring, front, doors, bays, doorWidth);
      add(
        "openings.front",
        { windows_per_storey: bays, windows_at_m: w.at_m, door: true },
        doors.length ? "a window per bay that is clear of the doors, one door" : "a window per bay, one door",
      );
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
      });
  }
  if (input.frame && input.poles?.length) {
    const frame = input.frame;
    const spans = estimateWires(input.poles, wireSettings(s["estimate.wires"]), (p) => {
      const g = frame.toLonLat(p[0], p[1], 0);
      return [Math.round(g[0]! * 1e8) / 1e8, Math.round(g[1]! * 1e8) / 1e8];
    });
    for (const [entity_id, value] of spans)
      out.push({
        entity_id,
        key: "wire.spans",
        value,
        note: "pole to the next pole along the same side of the road",
      });
  }
  return out;
}

type Add = (key: string, value: unknown, note: string, source_id?: string | null) => void;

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
    foundation_m: num(s["estimate.foundation_m"]) ?? 0.6,
    step_rise_m: num(s["estimate.step_rise_m"]) ?? 0.18,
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
    doors = estimateDoors(input);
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
        "on the wall facing the street, one per home",
      );
  }
  if (!doors.length) return [];
  const style = (s["estimate.door"] ?? {}) as Partial<DoorStyle>;
  add("door.style", { ...DEFAULT_DOOR, ...style }, "a plain wooden door");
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
    );
  }
  return doors;
}
