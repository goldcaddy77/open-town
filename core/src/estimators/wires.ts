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

/** A pole carries utility lines unless it says it does not, or is a lamp post that does not say it does. */
function carriesWires(p: WirePole): boolean {
  const u = p.values["pole.utility"];
  if (typeof u === "boolean") return u;
  const kind = p.values["pole.kind"];
  return !(typeof kind === "string" && /light/i.test(kind));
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
