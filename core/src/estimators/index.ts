// Estimators fill what no source gives, as claims with method `estimated` and confidence `low`.
// Generic rules only; every table and number comes from settings (core defaults, overridden by the
// town pack). A pick that needs variety is seeded by the entity's stable key, so it holds across
// releases. Measured values are never touched: an estimate is written only where nothing else is.
import { type AddressPoint, estimateHomes, type HomeRecord } from "./homes";

export interface EstimateInput {
  settings: Record<string, unknown>;
  buildings: {
    entity_id: string;
    stable_key: string;
    /** Exterior ring in local metres (east, north). */
    ring: [number, number][];
    /** True bearing from the building to its nearest road centreline, degrees. */
    front_bearing_deg: number | null;
    /** Values resolved before estimating. */
    values: Record<string, unknown>;
    /** Per-home records linked to the building, address points inside it, and nearby ones. */
    homes?: {
      records: HomeRecord[];
      inside: AddressPoint[];
      neighbours: AddressPoint[];
      source_id: string | null;
    };
  }[];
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
      add("frame.front_bearing_deg", Math.round(b.front_bearing_deg * 10) / 10, "toward the nearest road");
    if (b.homes && (v["structure.kind"] ?? "building") === "building") {
      const { source_id, ...from } = b.homes;
      const h = estimateHomes({
        ring: b.ring,
        front_bearing_deg: num(v["frame.front_bearing_deg"]),
        storeys: num(v.stories),
        ...from,
      });
      if (h) add("homes", h, "records and address points; arrangement and sides estimated", source_id);
    }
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
    if (front !== null) {
      const len = frontEdge(b.ring, front);
      add(
        "openings.front",
        { windows_per_storey: Math.max(1, Math.round(len / bay)), door: true },
        "a window per bay, one door",
      );
    }
  }
  return out;
}
