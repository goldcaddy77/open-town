// `opentown plan-candidates FILE`: proposes groups of look-alike homes as one plan. A pure scorer over footprint
// shape, width, depth, eave, peak and year; it prints, it writes no claim, and looking alike is never proof.
// A pair is "a match on the record" only when the numbers pass the record test (width within 2%, eave and peak
// within 15 cm, same number of floors); otherwise it is "only alike". Either way the proof still missing is listed.
import { readFileSync } from "node:fs";

type Pt = [number, number];

export interface HomeLook {
  id: string;
  /** Footprint ring in metres, closed or open. */
  ring: Pt[];
  eave_m: number | null;
  peak_m: number | null;
  floors: number | null;
  year: number | null;
  /** Bearing the front faces, degrees clockwise from north; sets which side of the footprint is the width. */
  front_bearing_deg?: number | null;
}

export const RECORD = { widthRel: 0.02, heightM: 0.15 } as const;
// Wider than RECORD, so a pair just outside the record bar still shows up as "only alike".
const ALIKE = { shapeIou: 0.9, depthRel: 0.05, widthRel: 0.1, heightM: 0.5, yearGap: 10 } as const;
const EPS = 1e-9;

export interface Measure {
  width_m: number;
  depth_m: number;
  /** Footprint sampled on a grid in its own width/depth frame, for comparing shapes. */
  cells: boolean[];
}

const GRID = 24;

function inside(ring: Pt[], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** Width, depth and shape of a footprint in the frame of its smallest enclosing rectangle. */
export function measure(h: HomeLook): Measure | null {
  const ring =
    h.ring.length > 1 && h.ring[0]![0] === h.ring.at(-1)![0] && h.ring[0]![1] === h.ring.at(-1)![1]
      ? h.ring.slice(0, -1)
      : h.ring;
  if (ring.length < 3) return null;
  let best: { area: number; ang: number; u0: number; u1: number; v0: number; v1: number } | null = null;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    let u0 = Infinity;
    let u1 = -Infinity;
    let v0 = Infinity;
    let v1 = -Infinity;
    for (const [x, y] of ring) {
      const u = x * c + y * s;
      const v = -x * s + y * c;
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (area > 0 && (!best || area < best.area - 1e-9)) best = { area, ang, u0, u1, v0, v1 };
  }
  if (!best) return null;
  const { ang, u0, u1, v0, v1 } = best;
  let wideU = u1 - u0 >= v1 - v0;
  if (h.front_bearing_deg != null) {
    // The width runs along the front wall: across the bearing the front faces.
    const along = ((h.front_bearing_deg + 90) * Math.PI) / 180;
    const wall = [Math.sin(along), Math.cos(along)];
    const uDot = Math.abs(Math.cos(ang) * wall[0]! + Math.sin(ang) * wall[1]!);
    wideU = uDot >= Math.SQRT1_2;
  }
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const wLen = wideU ? u1 - u0 : v1 - v0;
  const dLen = wideU ? v1 - v0 : u1 - u0;
  const cells: boolean[] = [];
  for (let j = 0; j < GRID; j++)
    for (let i = 0; i < GRID; i++) {
      const p = (i + 0.5) / GRID;
      const q = (j + 0.5) / GRID;
      const u = wideU ? u0 + p * wLen : u0 + q * dLen;
      const v = wideU ? v0 + q * dLen : v0 + p * wLen;
      cells.push(inside(ring, u * c - v * s, u * s + v * c));
    }
  return { width_m: wLen, depth_m: dLen, cells };
}

function iou(a: boolean[], b: boolean[]): number {
  let both = 0;
  let either = 0;
  for (let k = 0; k < a.length; k++) {
    if (a[k] && b[k]) both++;
    if (a[k] || b[k]) either++;
  }
  return either ? both / either : 0;
}

/** Shape agreement, 0 to 1. The frame of a footprint has no fixed direction, so the best of the four flips counts: a handed copy is the same plan. */
export function shapeAgreement(a: Measure, b: Measure): number {
  const at = (x: number, y: number) => b.cells[y * GRID + x]!;
  const flips = [
    (x: number, y: number) => at(x, y),
    (x: number, y: number) => at(GRID - 1 - x, y),
    (x: number, y: number) => at(x, GRID - 1 - y),
    (x: number, y: number) => at(GRID - 1 - x, GRID - 1 - y),
  ];
  return Math.max(
    ...flips.map((f) =>
      iou(
        a.cells,
        a.cells.map((_, k) => f(k % GRID, Math.floor(k / GRID))),
      ),
    ),
  );
}

export interface PairFigures {
  shape: number;
  width_m: [number, number];
  depth_m: [number, number];
  eave_m: [number | null, number | null];
  peak_m: [number | null, number | null];
  floors: [number | null, number | null];
  year: [number | null, number | null];
}

export interface Pair {
  a: string;
  b: string;
  verdict: "a match on the record" | "only alike";
  figures: PairFigures;
  /** Record tests the pair fails or cannot be tested on. */
  record_gaps: string[];
  /** Proof still missing, always including a person's word and a photo match. */
  missing: string[];
}

export interface Group {
  homes: string[];
  pairs: Pair[];
}

const relGap = (x: number, y: number) => Math.abs(x - y) / Math.max(x, y);
const known = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);
const gapM = (x: number | null | undefined, y: number | null | undefined) =>
  known(x) && known(y) ? Math.abs(x - y) : null;

/** Scores one pair; null when the pair does not look alike at all. */
export function scorePair(ha: HomeLook, hb: HomeLook, ma: Measure, mb: Measure): Pair | null {
  const shape = shapeAgreement(ma, mb);
  const yearGap = known(ha.year) && known(hb.year) ? Math.abs(ha.year - hb.year) : 0;
  if (
    shape < ALIKE.shapeIou ||
    relGap(ma.depth_m, mb.depth_m) > ALIKE.depthRel + EPS ||
    relGap(ma.width_m, mb.width_m) > ALIKE.widthRel + EPS ||
    yearGap > ALIKE.yearGap
  )
    return null;
  // Heights count against looking alike only when both are known.
  for (const [x, y] of [
    [ha.eave_m, hb.eave_m],
    [ha.peak_m, hb.peak_m],
  ] as const) {
    const g = gapM(x, y);
    if (g !== null && g > ALIKE.heightM + EPS) return null;
  }
  const figures: PairFigures = {
    shape: Math.round(shape * 1000) / 1000,
    width_m: [round2(ma.width_m), round2(mb.width_m)],
    depth_m: [round2(ma.depth_m), round2(mb.depth_m)],
    eave_m: [orNull(ha.eave_m), orNull(hb.eave_m)],
    peak_m: [orNull(ha.peak_m), orNull(hb.peak_m)],
    floors: [orNull(ha.floors), orNull(hb.floors)],
    year: [orNull(ha.year), orNull(hb.year)],
  };
  const gaps: string[] = [];
  const widthGap = relGap(ma.width_m, mb.width_m);
  if (widthGap > RECORD.widthRel + EPS)
    gaps.push(
      `width differs by ${(widthGap * 100).toFixed(1)}%, the record allows ${RECORD.widthRel * 100}%`,
    );
  for (const [name, x, y] of [
    ["eave", ha.eave_m, hb.eave_m],
    ["peak", ha.peak_m, hb.peak_m],
  ] as const) {
    const g = gapM(x, y);
    if (g === null) gaps.push(`${name} height is not on the record for both`);
    else if (g > RECORD.heightM + 1e-9)
      gaps.push(`${name} differs by ${Math.round(g * 100)} cm, the record allows ${RECORD.heightM * 100} cm`);
  }
  if (!known(ha.floors) || !known(hb.floors)) gaps.push("number of floors is not on the record for both");
  else if (ha.floors !== hb.floors) gaps.push(`floors differ (${ha.floors} and ${hb.floors})`);
  const onRecord = gaps.length === 0;
  return {
    a: ha.id,
    b: hb.id,
    verdict: onRecord ? "a match on the record" : "only alike",
    figures,
    record_gaps: gaps,
    missing: [
      "a person's word that they are the same build",
      "windows and doors that match in a photo we may use",
      ...gaps.map((g) => `on the record: ${g}`),
    ],
  };
}

const orNull = (x: number | null | undefined) => (known(x) ? x : null);
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Groups of two or more homes joined by alike pairs, each group with every alike pair inside it. Homes with no usable footprint are skipped. */
export function planCandidates(homes: HomeLook[]): Group[] {
  const seen = new Set<string>();
  const items = homes.flatMap((h) => {
    if (seen.has(h.id)) throw new Error(`home ${h.id} is listed twice`);
    seen.add(h.id);
    const m = measure(h);
    return m ? [{ h, m }] : [];
  });
  const parent = items.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const pairs: { i: number; pair: Pair }[] = [];
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++) {
      const p = scorePair(items[i]!.h, items[j]!.h, items[i]!.m, items[j]!.m);
      if (!p) continue;
      pairs.push({ i, pair: p });
      parent[find(i)] = find(j);
    }
  const byRoot = new Map<number, Group>();
  for (const { i, pair } of pairs) {
    const root = find(i);
    const g = byRoot.get(root) ?? { homes: [], pairs: [] };
    g.pairs.push(pair);
    byRoot.set(root, g);
  }
  for (const g of byRoot.values()) g.homes = [...new Set(g.pairs.flatMap((p) => [p.a, p.b]))].sort();
  return [...byRoot.values()].sort((x, y) => x.homes[0]!.localeCompare(y.homes[0]!));
}

export function renderGroups(groups: Group[]): string {
  if (!groups.length) return "no look-alike homes\n";
  const lines: string[] = [];
  groups.forEach((g, n) => {
    lines.push(`group ${n + 1}: ${g.homes.join(", ")}`);
    for (const p of g.pairs) {
      const f = p.figures;
      const show = (v: (number | null)[]) => v.map((x) => x ?? "?").join(" / ");
      lines.push(`  ${p.a} and ${p.b}: ${p.verdict}`);
      lines.push(
        `    shape ${f.shape}, width ${f.width_m.join(" / ")} m, depth ${f.depth_m.join(" / ")} m, eave ${show(f.eave_m)} m, peak ${show(f.peak_m)} m, floors ${show(f.floors)}, year ${show(f.year)}`,
      );
      lines.push(`    still missing: ${p.missing.join("; ")}`);
    }
  });
  return `${lines.join("\n")}\n`;
}

const numOrNull = (v: unknown, what: string, id: string): number | null => {
  if (v == null) return null;
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`home ${id}: ${what} is not a number`);
  return v;
};

/** One home from JSON: omitted fields become null (absent from the record); a malformed one is refused. */
function parseHome(v: unknown, n: number): HomeLook {
  const o = (v ?? {}) as Record<string, unknown>;
  if (typeof o.id !== "string" || !o.id) throw new Error(`home ${n + 1}: id must be a non-empty string`);
  const id = o.id;
  const ring = o.ring;
  if (
    !Array.isArray(ring) ||
    !ring.every(
      (p) =>
        Array.isArray(p) && p.length === 2 && p.every((c) => typeof c === "number" && Number.isFinite(c)),
    )
  )
    throw new Error(`home ${id}: ring must be a list of [x, y] numbers`);
  return {
    id,
    ring: ring as Pt[],
    eave_m: numOrNull(o.eave_m, "eave_m", id),
    peak_m: numOrNull(o.peak_m, "peak_m", id),
    floors: numOrNull(o.floors, "floors", id),
    year: numOrNull(o.year, "year", id),
    front_bearing_deg: numOrNull(o.front_bearing_deg, "front_bearing_deg", id),
  };
}

/** `opentown plan-candidates FILE [--json]`: FILE is a JSON array of `HomeLook`. Prints, writes nothing. */
export function runPlanCandidates(args: string[]): { out: string; code: number } {
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) return { out: "usage: opentown plan-candidates FILE [--json]\n", code: 1 };
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(raw)) throw new Error("expected a JSON array of homes");
    const homes = raw.map(parseHome);
    return {
      out: args.includes("--json")
        ? `${JSON.stringify(planCandidates(homes), null, 2)}\n`
        : renderGroups(planCandidates(homes)),
      code: 0,
    };
  } catch (e) {
    return { out: `${(e as Error).message}\n`, code: 1 };
  }
}
