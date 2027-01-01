// Wires between utility poles: consecutive poles along one side of a road are joined, none across
// the road and none more than the reach apart. Pure; the wire set and sag come from the
// `estimate.wires` setting. Each span is an entry on the pole it leaves, keyed
// `<to kind>:<to key>:<wire kind>`, with absolute end points so the drawing needs no lookups.
import type { NearRoad } from "./entrances";

type Pt = [number, number];

export interface WireKind {
  kind: "primary" | "secondary" | "neutral" | "communication" | "service_drop" | "guy";
  /** Conductors drawn together for this kind. */
  n: number;
  /** How far below the pole top the wire attaches, metres. */
  below_top_m: number;
  /** Sag at mid-span as a share of the span length. */
  sag_share: number;
}

export interface WireSettings {
  max_gap_m: number;
  default_pole_height_m: number;
  wires: WireKind[];
}

export const DEFAULT_WIRES: WireSettings = {
  max_gap_m: 60,
  default_pole_height_m: 9,
  wires: [
    { kind: "primary", n: 3, below_top_m: 0.8, sag_share: 0.02 },
    { kind: "neutral", n: 1, below_top_m: 1.5, sag_share: 0.02 },
    { kind: "communication", n: 1, below_top_m: 2.7, sag_share: 0.025 },
  ],
};

export interface WirePole {
  entity_id: string;
  /** The pole's key in its kind, which spans are keyed by so a private pack can override or remove one. */
  stable_key: string;
  at: Pt;
  roads: Pick<NearRoad, "line">[];
  values: Record<string, unknown>;
}

export interface Span {
  to: [number, number];
  from_h_m: number;
  to_h_m: number;
  sag_m: number;
  kind: WireKind["kind"];
  n: number;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const r2 = (x: number) => Math.round(x * 100) / 100;

/** The stated settings over the defaults; a malformed setting falls back to the default. */
export function wireSettings(raw: unknown): WireSettings {
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<WireSettings>;
  const wires = Array.isArray(s.wires)
    ? s.wires.filter(
        (w): w is WireKind =>
          !!w &&
          typeof w.kind === "string" &&
          num(w.n) !== null &&
          num(w.below_top_m) !== null &&
          num(w.sag_share) !== null,
      )
    : DEFAULT_WIRES.wires;
  return {
    max_gap_m: num(s.max_gap_m) ?? DEFAULT_WIRES.max_gap_m,
    default_pole_height_m: num(s.default_pole_height_m) ?? DEFAULT_WIRES.default_pole_height_m,
    wires,
  };
}

/** Height of a span at fraction t along it: the chord less a parabola whose deepest point is `sag` below it. */
export function spanHeight(fromH: number, toH: number, sag: number, t: number): number {
  return fromH + (toH - fromH) * t - 4 * sag * t * (1 - t);
}

/** A pole carries utility lines unless it says it does not, or is a lamp post (a light pole that is not a utility pole) that does not say it does. */
function carriesWires(p: WirePole): boolean {
  const u = p.values["pole.utility"];
  if (typeof u === "boolean") return u;
  const kind = p.values["pole.kind"];
  // A utility pole with a street light on it still carries wires; a light pole that is not one does not.
  return !(typeof kind === "string" && /light/i.test(kind) && !/utility/i.test(kind));
}

/** The nearest road segment to a point: its road, the position along the road, and the side (+1 left, -1 right). */
function nearest(at: Pt, roads: Pick<NearRoad, "line">[]) {
  let best: { d: number; road: string; along: number; side: number } | null = null;
  for (const r of roads) {
    let run = 0;
    for (let i = 0; i + 1 < r.line.length; i++) {
      const a = r.line[i]!;
      const b = r.line[i + 1]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      const t =
        len === 0 ? 0 : Math.max(0, Math.min(1, ((at[0] - a[0]) * dx + (at[1] - a[1]) * dy) / (len * len)));
      const d = Math.hypot(a[0] + dx * t - at[0], a[1] + dy * t - at[1]);
      if (!best || d < best.d) {
        const cross = dx * (at[1] - a[1]) - dy * (at[0] - a[0]);
        best = { d, road: JSON.stringify(r.line), along: run + t * len, side: cross >= 0 ? 1 : -1 };
      }
      run += len;
    }
  }
  return best;
}

/** Spans per pole entity: only poles that have at least one span leaving them appear. */
export function estimateWires(
  poles: WirePole[],
  settings: WireSettings,
  toGeo: (p: Pt) => [number, number],
): Map<string, Record<string, Span>> {
  if (!settings.wires.length) return new Map();
  const groups = new Map<string, { pole: WirePole; along: number }[]>();
  for (const pole of poles) {
    if (!carriesWires(pole)) continue;
    const n = nearest(pole.at, pole.roads);
    if (!n || n.d < 1e-6) continue;
    const key = `${n.road}|${n.side}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    g.push({ pole, along: n.along });
  }
  const out = new Map<string, Record<string, Span>>();
  for (const g of groups.values()) {
    g.sort((a, b) => a.along - b.along || (a.pole.entity_id < b.pole.entity_id ? -1 : 1));
    for (let i = 0; i + 1 < g.length; i++) {
      const a = g[i]!.pole;
      const b = g[i + 1]!.pole;
      const len = Math.hypot(b.at[0] - a.at[0], b.at[1] - a.at[1]);
      if (len > settings.max_gap_m || len < 1e-6) continue;
      const ha = num(a.values["pole.height_m"]) ?? settings.default_pole_height_m;
      const hb = num(b.values["pole.height_m"]) ?? settings.default_pole_height_m;
      const spans: Record<string, Span> = out.get(a.entity_id) ?? {};
      for (const w of settings.wires)
        spans[`pole:${b.stable_key}:${w.kind}`] = {
          to: toGeo(b.at),
          from_h_m: r2(Math.max(0.5, ha - w.below_top_m)),
          to_h_m: r2(Math.max(0.5, hb - w.below_top_m)),
          sag_m: r2(len * w.sag_share),
          kind: w.kind,
          n: w.n,
        };
      out.set(a.entity_id, spans);
    }
  }
  return out;
}

/** The drop from a pole to a building, from the `estimate.wires` setting's `drop` entry. */
export interface DropSettings {
  /** The farthest a building's attach point may be from the pole that serves it, metres. */
  max_m: number;
  /** The larger limit for a building with no wire-carrying pole inside `max_m`: its nearest one serves it up to here, metres. */
  far_max_m: number;
  /** How far below the pole top the line leaves, metres. */
  below_top_m: number;
  /** Sag at mid-span as a share of the span length. */
  sag_share: number;
  /** How far below the eave the line reaches the corner when the house gives no attach fixture, metres. */
  below_eave_m: number;
}

export const DEFAULT_DROP: DropSettings = {
  max_m: 40,
  far_max_m: 60,
  below_top_m: 2,
  sag_share: 0.03,
  below_eave_m: 0.3,
};

export function dropSettings(raw: unknown): DropSettings {
  const s = (raw && typeof raw === "object" ? (raw as { drop?: unknown }).drop : null) as
    | Partial<DropSettings>
    | null
    | undefined;
  const pos = (v: unknown, d: number) => (num(v) !== null && (v as number) >= 0 ? (v as number) : d);
  return {
    max_m: pos(s?.max_m, DEFAULT_DROP.max_m),
    far_max_m: Math.max(pos(s?.max_m, DEFAULT_DROP.max_m), pos(s?.far_max_m, DEFAULT_DROP.far_max_m)),
    below_top_m: pos(s?.below_top_m, DEFAULT_DROP.below_top_m),
    sag_share: pos(s?.sag_share, DEFAULT_DROP.sag_share),
    below_eave_m: pos(s?.below_eave_m, DEFAULT_DROP.below_eave_m),
  };
}

/** A triangle in local metres: east, north, up. */
export type Tri = [[number, number, number], [number, number, number], [number, number, number]];

/** A wire's end must lie this near something that is drawn, metres. */
export const END_REACH_M = 1;

export interface DropBuilding {
  stable_key: string;
  /** Exterior ring in local metres (east, north). */
  ring: [number, number][];
  /** Height of the eave above the ground, metres. */
  eave_h_m: number;
  /** Where the house description puts its `service attach` fixture, when it has one. */
  attach?: { at: Pt; h_m: number } | null;
  /** The triangles of the building's finished model, when it has one (empty when none could be read). What is drawn is then the model. */
  model?: readonly Tri[] | null;
}

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** A fraction along an edge; a triangle with coincident or collinear corners has none, so it stays at the start. */
const ratio = (n: number, d: number) => (d === 0 ? 0 : n / d);

/** The point of a triangle nearest `p`. */
export function nearestOnTriangle(t: Tri, p: V3): V3 {
  const [a, b, c] = t;
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const at = (u: V3, k: number, v: V3): V3 => [u[0] + v[0] * k, u[1] + v[1] * k, u[2] + v[2] * k];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(a, ratio(d1, d1 - d3), ab);
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(a, ratio(d2, d2 - d6), ac);
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return at(b, ratio(d4 - d3, d4 - d3 + (d5 - d6)), sub(c, b));
  const sum = va + vb + vc;
  if (sum === 0) return a;
  const den = 1 / sum;
  return at(at(a, vb * den, ab), vc * den, ac);
}

/** A wire ends no lower than this when the model has a wall that high, metres: over a fence, under the lowest eave. */
const WIRE_LOW_M = 2;

/**
 * The point of a finished model's own wall or eave nearest where the wire would come from: walls (steep
 * triangles) first, any triangle when it has no wall, and a point high enough to hang a wire on before a low one, so
 * that a wall in the yard or a small roof over a garage door does not take it. `from` is the pole (east, north) and the height the old end
 * had. Null when the model has no triangle.
 */
export function endOnModel(tris: readonly Tri[], from: Pt, h_m: number): { at: Pt; h_m: number } | null {
  const steep = tris.filter(([a, b, c]) => {
    const n = cross(sub(b, a), sub(c, a));
    const len = Math.hypot(n[0], n[1], n[2]);
    return len > 1e-9 && Math.abs(n[2]) / len < 0.5;
  });
  const q: V3 = [from[0], from[1], h_m];
  const nearest = (from: readonly Tri[], low: number) => {
    let best: { p: V3; d: number } | null = null;
    for (const t of from) {
      const p = nearestOnTriangle(t, q);
      // A wire does not end underground, or on a triangle that has no point.
      if (!p.every(Number.isFinite) || p[2] < low) continue;
      const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      if (!best || d < best.d) best = { p, d };
    }
    return best;
  };
  const best = nearest(steep, WIRE_LOW_M) ?? nearest(steep, 0.5) ?? nearest(tris, 0.5);
  return best ? { at: [best.p[0], best.p[1]], h_m: best.p[2] } : null;
}

/** True when a point (east, north, up) lies within `END_REACH_M` of a triangle. */
function nearTriangles(tris: readonly Tri[], at: Pt, h: number): boolean {
  return tris.some((t) => {
    const p = nearestOnTriangle(t, [at[0], at[1], h]);
    return Math.hypot(p[0] - at[0], p[1] - at[1], p[2] - h) <= END_REACH_M;
  });
}

/** The ring corner nearest a point: the street-side corner when the point is a pole on the street. */
function nearestCorner(ring: [number, number][], to: Pt): Pt | null {
  let best: Pt | null = null;
  let bd = Infinity;
  for (const p of ring) {
    const d = Math.hypot(p[0] - to[0], p[1] - to[1]);
    // An exact tie goes to the smaller coordinates, so where the ring starts never decides it.
    if (d < bd || (d === bd && best && (p[0] < best[0] || (p[0] === best[0] && p[1] < best[1])))) {
      bd = d;
      best = p;
    }
  }
  return best;
}

export interface Drops {
  spans: Map<string, Record<string, Span>>;
  /** Buildings with a pole to serve them but no point within reach of what is drawn: no wire is drawn, they are listed. */
  unwired: string[];
  /** Buildings whose nearest wire-carrying pole is past `far_max_m`: no wire is drawn, they are listed. */
  too_far: string[];
}

/**
 * One service drop per building, from the nearest utility pole. It ends on what is drawn: a point on the finished
 * model's own wall or eave when the building has one, else the house's `service attach` fixture, else the corner
 * of the footprint nearest that pole, just under the eave. A house whose finished model gives no point within
 * `END_REACH_M` of a drawn triangle gets no wire and is listed. A building whose nearest such pole is past `max_m`
 * is still served up to `far_max_m`; past that it gets none and is listed in `too_far`. Entry key `building:<building key>:service_drop`,
 * so a seen span (or a `null`) under the same key replaces it.
 */
export function planDrops(
  poles: WirePole[],
  buildings: DropBuilding[],
  settings: WireSettings,
  drop: DropSettings,
  toGeo: (p: Pt) => [number, number],
): Drops {
  const spans = new Map<string, Record<string, Span>>();
  const unwired: string[] = [];
  const too_far: string[] = [];
  const carriers = poles.filter(carriesWires);
  if (!carriers.length) return { spans, unwired, too_far };
  for (const b of buildings) {
    // Each pole with the end it would serve; the shortest drop wins, whatever vertex the ring starts at.
    let pole: WirePole | null = null;
    let end: Pt | null = null;
    let endH = 0;
    let pd = Infinity;
    for (const p of carriers) {
      let e: Pt | null;
      let h: number;
      const top = num(p.values["pole.height_m"]) ?? settings.default_pole_height_m;
      const model = b.model ? endOnModel(b.model, p.at, Math.max(0.5, top - drop.below_top_m)) : null;
      if (model) {
        e = model.at;
        h = model.h_m;
      } else {
        e = b.attach ? b.attach.at : nearestCorner(b.ring, p.at);
        h = b.attach ? b.attach.h_m : b.eave_h_m - drop.below_eave_m;
        // The finished model is what is drawn: a point that is not near it ends in the air.
        if (e && b.model && !nearTriangles(b.model, e, h)) e = null;
      }
      if (!e) continue;
      const d = Math.hypot(p.at[0] - e[0], p.at[1] - e[1]);
      if (d < pd || (d === pd && pole && p.entity_id < pole.entity_id)) {
        pd = d;
        pole = p;
        end = e;
        endH = h;
      }
    }
    if (!pole || !end) {
      if (b.model) unwired.push(b.stable_key);
      continue;
    }
    const len = Math.hypot(end[0] - pole.at[0], end[1] - pole.at[1]);
    // The nearest carrier serves the building: inside `max_m` as ever, else up to the larger limit.
    if (len > Math.max(drop.max_m, drop.far_max_m)) {
      too_far.push(b.stable_key);
      continue;
    }
    if (len < 1e-6) continue;
    const top = num(pole.values["pole.height_m"]) ?? settings.default_pole_height_m;
    const own = spans.get(pole.entity_id) ?? {};
    own[`building:${b.stable_key}:service_drop`] = {
      to: toGeo(end),
      from_h_m: r2(Math.max(0.5, top - drop.below_top_m)),
      to_h_m: r2(Math.max(0.5, endH)),
      sag_m: r2(len * drop.sag_share),
      kind: "service_drop",
      n: 1,
    };
    spans.set(pole.entity_id, own);
  }
  return { spans, unwired: unwired.sort(), too_far: too_far.sort() };
}

export function estimateDrops(
  poles: WirePole[],
  buildings: DropBuilding[],
  settings: WireSettings,
  drop: DropSettings,
  toGeo: (p: Pt) => [number, number],
): Map<string, Record<string, Span>> {
  return planDrops(poles, buildings, settings, drop, toGeo).spans;
}
