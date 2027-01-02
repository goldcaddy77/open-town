// The `ribbon` recipe: a road surface along a centreline, with sidewalks and curbs either side,
// from recorded widths. A layer marked `walkable` also gives the walk its street graph.
import type { ChunkFeature, Projector, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { FOOT_M } from "../adapters/frame";
import { type Corner, type CornerOptions, findCornersSteps } from "../corner";
import { type CurbPiece, MIN_SEGMENT_M, ringCcw, splitCurb, triangulate } from "../driveway";
import { type Pt, segDistance } from "../ground";
import { wearPaving } from "../render/paving";
import { Buckets } from "../spatial";
import { BEND_M, CURB_HEIGHT_M, CURB_W_M, WAY_NODE_M, WAY_SINK_M, Way, type WayInput } from "../way";
import { geometrySteps } from "./slices";
import {
  type Built,
  defineSteppedRecipe,
  linesOf,
  num,
  type RecipeContext,
  type RecipeStep,
  type Walkway,
} from "./types";

/** Height of a curb where a driveway crosses it, metres. */
export const DROPPED_CURB_M = 0.02;

interface Strip {
  pos: number[];
  uv: number[];
  owners: number[];
}

/**
 * A stretch of one segment (fractions `t0` to `t1`, measured along the curb's inner edge). A cut made by a crossing road
 * is oblique: across the strip's `reach` it moves by `d0` at the start and `d1` at the end, so it follows the road's edge.
 */
interface Range {
  segment: number;
  t0: number;
  t1: number;
  d0?: number;
  d1?: number;
  reach?: number;
}

/**
 * The fraction along the segment at offset `off` where a stretch's start (`t`, skewed by `d`) or end lies, kept within
 * the segment: a cut may lie past its ends (the crossing road enters on the next segment).
 */
const skewT = (way: Way, r: Range, t: number, d: number | undefined, off: number) =>
  Math.min(
    1,
    Math.max(0, d && r.reach ? t + d * Math.min(1, Math.max(0, (Math.abs(off) - way.half) / r.reach)) : t),
  );

/**
 * The offsets (signed, strictly between `o0` and `o1`) where a skewed cut `t` + `d` crosses one of the `values` along the
 * segment (its ends, and its height bends): between them the cut is a straight line, so a strip or a face cut by it is exact.
 */
function skewBreaks(
  way: Way,
  r: Range,
  o0: number,
  o1: number,
  cuts: readonly { t: number; d: number | undefined }[],
  values: readonly number[],
): number[] {
  if (!r.reach) return [];
  const sign = o0 + o1 >= 0 ? 1 : -1;
  const out: number[] = [];
  for (const { t, d } of cuts) {
    if (!d) continue;
    for (const v of values) {
      const f = (v - t) / d;
      if (f <= 0 || f >= 1) continue;
      const o = sign * (way.half + r.reach * f);
      if (o > Math.min(o0, o1) + 1e-9 && o < Math.max(o0, o1) - 1e-9) out.push(o);
    }
  }
  return out;
}

/** A crossing road's curb lip stands this high over the way's surface: under the lowest road lift (1 cm), so it is never over a road. */
const CROSSING_LIP_M = 0.005;
/** A road's default crown on ground that has heights, metres: the middle is this much above the edges. */
export const CROWN_M = 0.06;
/** The crown's curve is followed to within this, metres: the road is cut across only as often as that needs. */
const CROWN_TOL_M = 0.02;
/**
 * Pieces across a crowned road surface: an even number (so the crest has a vertex), as few as keep the parabola
 * within `CROWN_TOL_M` (a parabola of height `c` cut in `n` pieces is off by `c / n²`). One where there is no crown.
 */
export function crownColumns(crown: number): number {
  if (!crown) return 1;
  return Math.max(2, 2 * Math.ceil(Math.sqrt(Math.abs(crown) / CROWN_TOL_M) / 2));
}
/** The cut ends of a corner's mouth lie this far inside the round, metres: under its surface, so they show no edge. */
const CORNER_LAP_M = 0.1;
/** A sidewalk's cut end reaches this far below the road that crosses it, so no gap shows under it, metres. */
const CROSSING_SINK_M = 0.1;

/** The way a road feature's line makes: its strip, the ground's give, and a straight line for a bridge. */
export function wayOf(
  f: ChunkFeature,
  spec: RenderSpec,
  line: [number, number][],
  base: (e: number, n: number) => number,
  crown: number,
  /** Where the line meets another piece of the street, or a road it ends on (see `roadWays`). */
  extra: Pick<WayInput, "endNormals" | "follow" | "over"> = {},
): Way {
  const width = num(f, spec, "width", "road.surface_width_m") ?? Number(spec.default_width_m ?? 7);
  const left = num(f, spec, "sidewalk_left", "road.sidewalk_left_m");
  const right = num(f, spec, "sidewalk_right", "road.sidewalk_right_m");
  const half = width / 2;
  const own = f.properties["road.crown_m"];
  const layer = f.properties["road.layer"];
  return new Way(
    {
      line,
      half,
      left: left ? half + CURB_W_M + left : half,
      right: right ? half + CURB_W_M + right : half,
      crown_m: typeof own === "number" && Number.isFinite(own) ? own : Number(spec.crown_m ?? crown),
      curb_m: Number(spec.curb_height_m ?? CURB_HEIGHT_M),
      straight: f.properties["road.bridge"] === true || (typeof layer === "number" && layer > 0),
      ...extra,
    },
    base,
  );
}

/** Which of four small lifts a road takes: by its street's name when it has one (one street, one lift), else by its place in the layer. */
function liftStep(f: ChunkFeature, i: number): number {
  const name = f.properties["road.name"];
  if (typeof name !== "string" || !name) return i % 4;
  let h = 0;
  for (let k = 0; k < name.length; k++) h = (Math.imul(h, 31) + name.charCodeAt(k)) >>> 0;
  return h % 4;
}

/** Two ends of one street's pieces that lie closer than this are one joint: the gap is closed, metres. */
export const JOIN_GAP_M = 0.5;
/** Two roads whose surfaces differ by more than this where they cross are an overpass: both stay whole, metres. */
export const OVERPASS_M = 0.5;

/** A node that lies this close (metres) to the straight line between the nodes either side of it is no bend. */
const STRAIGHT_RUN_M = 0.1;
/** A segment shorter than this (metres) keeps its nodes. */
const SHORT_SEGMENT_M = 3;
/** A turn of this many radians or less (3 degrees) at a node is no bend. */
const STRAIGHT_TURN_RAD = (3 * Math.PI) / 180;

/**
 * The line without the interior nodes of a straight run: a street surveyed with a node every few metres is cut into
 * segments too short to hold a round corner's tangent. A node goes only while the straight line to the next node keeps
 * within `STRAIGHT_RUN_M` of every node it passes, and only where that node and the nodes at both ends of the run turn by
 * `STRAIGHT_TURN_RAD` or less (a real bend keeps its nodes, so the segments either side of it meet as they did). The ends stay.
 */
export function straighten(line: readonly [number, number][]): [number, number][] {
  const turn = (k: number) => {
    const [a, b, c] = [line[k - 1]!, line[k]!, line[k + 1]!];
    const [u, v] = [
      [b[0] - a[0], b[1] - a[1]],
      [c[0] - b[0], c[1] - b[1]],
    ] as const;
    return Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]));
  };
  const gap = (k: number) => Math.hypot(line[k + 1]![0] - line[k]![0], line[k + 1]![1] - line[k]![1]);
  // A short segment is the line's own doing (a joint, a stub) and keeps both its nodes.
  const flat = (k: number) =>
    k <= 0 ||
    k >= line.length - 1 ||
    (turn(k) <= STRAIGHT_TURN_RAD && gap(k - 1) >= SHORT_SEGMENT_M && gap(k) >= SHORT_SEGMENT_M);
  const out: [number, number][] = [line[0]!];
  let from = 0;
  for (let k = 1; k + 1 < line.length; k++) {
    const [a, b] = [line[from]!, line[k + 1]!];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let worst = 0;
    for (let j = from + 1; j <= k; j++) {
      const p = line[j]!;
      worst = Math.max(
        worst,
        len
          ? Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / len
          : Math.hypot(p[0] - a[0], p[1] - a[1]),
      );
    }
    if (worst > STRAIGHT_RUN_M || !flat(k) || !flat(from) || !flat(k + 1)) {
      out.push(line[k]!);
      from = k;
    }
  }
  out.push(line.at(-1)!);
  return out;
}

/** The feature with each line straightened (`straighten`), so the whole roads and their cut pieces share one set of nodes. */
export function straightenFeature(f: ChunkFeature, frame: Projector): ChunkFeature {
  const g = f.geometry;
  if (g.type !== "LineString" && g.type !== "MultiLineString") return f;
  const local = linesOf(f, frame);
  const kept = local.map(straighten);
  // Nothing dropped: the feature stays as it came, so its coordinates do not pass through the projection and back.
  if (kept.every((l, k) => l.length === local[k]!.length)) return f;
  const lines = kept.map((l) => l.map(([e, n]) => frame.toLonLat(e, n, 0).slice(0, 2)));
  return {
    ...f,
    geometry:
      g.type === "LineString"
        ? { type: "LineString", coordinates: lines[0]! }
        : { type: "MultiLineString", coordinates: lines },
  } as ChunkFeature;
}

interface Entry {
  key: string;
  f: ChunkFeature;
  line: [number, number][];
}
type EndName = "start" | "end";

/**
 * Joins the pieces of one street (the same `road.name`) whose ends touch or lie within `JOIN_GAP_M`: both ends move to
 * the middle of the gap, and both take the one mitered normal there, so road, curb and sidewalk run on across the joint
 * with no wedge on the outside of a bend. A turn of more than a right angle is no continuation and is left alone.
 * Returns the normals by entry, and the ends that were joined.
 */
function* joinStreets(entries: Entry[]): Generator<
  RoadStep,
  {
    normals: Map<string, { start?: Pt; end?: Pt }>;
    joined: Set<string>;
  }
> {
  const normals = new Map<string, { start?: Pt; end?: Pt }>();
  const joined = new Set<string>();
  const byName = new Map<string, { e: Entry; at: EndName }[]>();
  for (const e of entries) {
    const name = e.f.properties["road.name"];
    if (typeof name !== "string" || !name || e.line.length < 2) continue;
    const list = byName.get(name) ?? [];
    list.push({ e, at: "start" }, { e, at: "end" });
    byName.set(name, list);
  }
  const endOf = (x: { e: Entry; at: EndName }) => (x.at === "start" ? x.e.line[0]! : x.e.line.at(-1)!);
  /** The vertex next to the end, inside the line. */
  const nextTo = (x: { e: Entry; at: EndName }) => (x.at === "start" ? x.e.line[1]! : x.e.line.at(-2)!);
  const unit = (a: Pt, b: Pt): Pt | null => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return len < 1e-9 ? null : [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  };
  for (const ends of byName.values()) {
    const pairs: { x: (typeof ends)[number]; y: (typeof ends)[number]; d: number }[] = [];
    // An end is compared only with the ends in its own neighbourhood, found by the buckets and taken in the order they were added.
    const place = new Map(ends.map((x, k) => [x, k]));
    const nearEnds = new Buckets<(typeof ends)[number]>();
    for (const x of ends) {
      const [px, py] = endOf(x);
      nearEnds.add(x, [px - JOIN_GAP_M, py - JOIN_GAP_M], [px + JOIN_GAP_M, py + JOIN_GAP_M]);
    }
    // A step ends inside the street once it has compared `ROAD_PAIRS_STEP` ends, however many pieces the street has.
    let compared = 0;
    for (let a = 0; a < ends.length; a++)
      for (const y of nearEnds.at(...endOf(ends[a]!))) {
        if (place.get(y)! <= a) continue;
        if (compared >= ROAD_PAIRS_STEP) {
          yield { name: "join streets", units: 1, pairs: compared };
          compared = 0;
        }
        compared++;
        const x = ends[a]!;
        if (x.e === y.e) continue;
        const d = Math.hypot(endOf(x)[0] - endOf(y)[0], endOf(x)[1] - endOf(y)[1]);
        if (d < JOIN_GAP_M) pairs.push({ x, y, d });
      }
    pairs.sort((p, q) => p.d - q.d);
    const used = new Set<string>();
    let joining = 0;
    for (const { x, y } of pairs) {
      if (++joining % ROAD_PAIRS_STEP === 0) yield { name: "join streets", units: 1, pairs: ROAD_PAIRS_STEP };
      const [kx, ky] = [`${x.e.key}:${x.at}`, `${y.e.key}:${y.at}`];
      if (used.has(kx) || used.has(ky)) continue;
      const [px, py] = [endOf(x), endOf(y)];
      // x runs into the joint, y runs out of it.
      const into = unit(nextTo(x), px);
      const out = unit(py, nextTo(y));
      const chord = unit(nextTo(x), nextTo(y));
      if (!into || !out || !chord || into[0] * out[0] + into[1] * out[1] < 0) continue;
      used.add(kx).add(ky);
      joined.add(kx).add(ky);
      const at: Pt = [(px[0] + py[0]) / 2, (px[1] + py[1]) / 2];
      for (const z of [x, y]) z.e.line[z.at === "start" ? 0 : z.e.line.length - 1] = [at[0], at[1]];
      const n: Pt = [-chord[1], chord[0]];
      // A line's own left normal: the joint's, or its opposite where the line runs against the street's way.
      const set = (z: typeof x, sign: 1 | -1) => {
        const own = normals.get(z.e.key) ?? {};
        own[z.at] = [n[0] * sign, n[1] * sign];
        normals.set(z.e.key, own);
      };
      set(x, x.at === "end" ? 1 : -1);
      set(y, y.at === "start" ? 1 : -1);
    }
    // One street's pieces are compared with each other; the page may take a turn after each street.
    yield { name: "join streets", units: 1, pairs: compared };
  }
  return { normals, joined };
}

/** Whether the roads' corners are rounded (`true`), or how: where a square's edges lie, which corners to make, and the driveways to keep them off. */
export type RoadCorners =
  | boolean
  | (Pick<CornerOptions, "driveways" | "lattice_m" | "wholeRoadCorners" | "report"> & {
      /** The lines were straightened already (`straightenFeature`), before they were cut: do not straighten again. */
      straightened?: boolean;
    });

/**
 * The ways of a layer's roads, by feature and line, so the ground and the strips draw from the same ones. Pieces of one
 * street that meet are joined (`joinStreets`), and a side street that ends on another road ends at that road's height.
 */
export function roadWays(
  features: readonly ChunkFeature[],
  spec: RenderSpec,
  frame: Projector,
  base: (e: number, n: number) => number,
  crown: number,
  corners: RoadCorners = true,
): Map<string, Way> {
  const steps = roadWaysSteps(features, spec, frame, base, crown, 8, corners);
  for (let r = steps.next(); ; r = steps.next()) if (r.done) return r.value;
}

/** One piece of `roadWaysSteps`: what it handled since the last one, so a caller can give the page a turn between. */
export interface RoadStep {
  name: string;
  /** Roads (or streets) handled. */
  units: number;
  /** Other roads this piece compared its roads with: the work of the steps that look at neighbours. */
  pairs?: number;
}

/** The most other roads a step of road joins or crossings compares before the page may take a turn. */
export const ROAD_PAIRS_STEP = 128;

/**
 * `roadWays` as a generator: it yields after each batch of `batch` roads (and each street it joins), so the caller can
 * give the page a turn between pieces and a long street never holds the page for all of it. Run to the end it gives the
 * same ways as `roadWays`, which drains it.
 */
export function* roadWaysSteps(
  features: readonly ChunkFeature[],
  spec: RenderSpec,
  frame: Projector,
  base: (e: number, n: number) => number,
  crown: number,
  batch = 8,
  corners: RoadCorners = true,
): Generator<RoadStep, Map<string, Way>> {
  /**
   * Runs `one` for each of `list`, yielding after every `batch` of them (and after the last) for what it did. `one`
   * is a generator that counts each other road it compares its own with (`count`) and yields there when the count
   * has reached `ROAD_PAIRS_STEP`: a step ends then, even inside one road, so no step compares more than that.
   */
  function* inPieces<T>(
    name: string,
    list: readonly T[],
    one: (item: T, count: () => Generator<void, void>) => Generator<void, void>,
  ): Generator<RoadStep, void> {
    let [units, pairs] = [0, 0];
    let compares = false;
    const flush = (): RoadStep => {
      const step: RoadStep = compares ? { name, units, pairs } : { name, units };
      [units, pairs, compares] = [0, 0, false];
      return step;
    };
    function* count(): Generator<void, void> {
      [pairs, compares] = [pairs + 1, true];
      if (pairs >= ROAD_PAIRS_STEP) yield;
    }
    for (const [k, item] of list.entries()) {
      const it = one(item, count);
      for (let r = it.next(); !r.done; r = it.next()) yield flush();
      units++;
      if (units >= batch || k === list.length - 1) yield flush();
    }
  }
  /** `inPieces` for work that compares nothing: a step is `batch` roads. */
  function* inBatches<T>(
    name: string,
    list: readonly T[],
    one: (item: T) => void,
  ): Generator<RoadStep, void> {
    yield* inPieces(name, list, function* (item) {
      one(item);
      yield* [];
    });
  }
  const entries: Entry[] = [];
  yield* inBatches("road lines", features, (f) => {
    linesOf(f, frame).forEach((line, k) => {
      entries.push({
        key: `${f.properties._id}#${k}`,
        f,
        line: (corners === false || (typeof corners === "object" && corners.straightened)
          ? (l: [number, number][]) => l
          : straighten)(line.map((p) => [p[0], p[1]] as [number, number])),
      });
    });
  });
  const { normals, joined } = yield* joinStreets(entries);
  const out = new Map<string, Way>();
  yield* inBatches("road ways", entries, (e) => {
    out.set(e.key, wayOf(e.f, spec, e.line, base, crown, { endNormals: normals.get(e.key) ?? {} }));
  });
  // A side street meets the road it ends on at one height: its surface follows that road's where it lies on it, unless that is an overpass.
  const all = [...out.values()];
  const keyOf = new Map<Way, string>([...out].map(([k, w]) => [w, k]));
  const endOn = new Set<string>();
  // The roads by the boxes they cover, in the order they were made: an end looks only at the roads whose box holds it.
  const near = new Buckets<Way>();
  for (const w of all) if (!w.straight && w.line.length >= 2) near.add(w, w.lo, w.hi);
  const follows = new Map<string, NonNullable<WayInput["follow"]>>();
  yield* inPieces("road joins", entries, function* (e, count) {
    const way = out.get(e.key)!;
    if (way.straight || way.line.length < 2) return;
    const follow: NonNullable<WayInput["follow"]> = {};
    for (const at of ["start", "end"] as const) {
      if (joined.has(`${e.key}:${at}`)) continue;
      const v = at === "start" ? way.line[0]! : way.line.at(-1)!;
      const own = way.surface(at === "start" ? 0 : way.total, 0);
      // In the order the roads were made, whatever the size of their boxes.
      for (const other of near.within(v, v)) {
        yield* count();
        if (other === way || other.straight || sameLevel(way, other)) continue;
        if (v[0] < other.lo[0] || v[0] > other.hi[0] || v[1] < other.lo[1] || v[1] > other.hi[1]) continue;
        const s = other.sample(v[0], v[1]);
        if (!s || s.w < 1 || Math.abs(s.target + WAY_SINK_M - own) > OVERPASS_M) continue;
        endOn.add(`${e.key}>${keyOf.get(other)}`);
        follow[at] = (x, y) => {
          if (x < other.lo[0] || x > other.hi[0] || y < other.lo[1] || y > other.hi[1]) return null;
          const h = other.under(x, y);
          return h && { h: h.h + WAY_SINK_M, crown: h.crown };
        };
        break;
      }
    }
    if (follow.start || follow.end) {
      follows.set(e.key, follow);
      out.set(e.key, wayOf(e.f, spec, e.line, base, crown, { endNormals: normals.get(e.key) ?? {}, follow }));
    }
  });
  // Roads that cross along their length (a cross junction, or streets that meet at a joint) share one height too. Of
  // two streets, the one that sorts later takes the one that sorts earlier; a street's own pieces are left alone, and
  // so is a road that ends on another (it has followed it above).
  const rank = (e: Entry) => {
    const name = e.f.properties["road.name"];
    return typeof name === "string" && name ? `n:${name}` : `k:${e.key}`;
  };
  const order = [...entries].sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0));
  // A road is compared only with the earlier roads whose box meets its own: found by the buckets, in the order of `order`.
  const placeOf = new Map(order.map((e, j) => [e.key, j]));
  const meet = new Buckets<Entry>();
  for (const e of order) {
    const w = out.get(e.key)!;
    if (!w.straight && w.line.length >= 2) meet.add(e, w.lo, w.hi);
  }
  yield* inPieces(
    "road crossings",
    order.map((e, j) => ({ e, j })),
    function* ({ e, j }, count) {
      const way = out.get(e.key)!;
      if (way.straight || way.line.length < 2) return;
      const under: Way[] = [];
      for (const o of meet.within(way.lo, way.hi)) {
        if (placeOf.get(o.key)! >= j) break;
        yield* count();
        if (rank(o) === rank(e) || endOn.has(`${e.key}>${o.key}`) || endOn.has(`${o.key}>${e.key}`)) continue;
        const other = out.get(o.key)!;
        if (other.straight || other.line.length < 2 || sameLevel(way, other)) continue;
        if (
          other.hi[0] < way.lo[0] ||
          other.lo[0] > way.hi[0] ||
          other.hi[1] < way.lo[1] ||
          other.lo[1] > way.hi[1]
        )
          continue;
        if (linesNear(way.line, other.line, way.half + other.half)) under.push(other);
      }
      if (!under.length) return;
      const over: NonNullable<WayInput["over"]> = {
        overpass_m: OVERPASS_M,
        roads: under.map((other) => (x: number, y: number) => {
          if (x < other.lo[0] || x > other.hi[0] || y < other.lo[1] || y > other.hi[1]) return null;
          const h = other.under(x, y);
          return h && { h: h.h + WAY_SINK_M, crown: h.crown };
        }),
      };
      out.set(
        e.key,
        wayOf(e.f, spec, e.line, base, crown, {
          endNormals: normals.get(e.key) ?? {},
          ...(follows.has(e.key) ? { follow: follows.get(e.key)! } : {}),
          over,
        }),
      );
    },
  );
  // Where two streets with sidewalks meet, the curb rounds the corner (`findCorners`): the last step, on the finished ways.
  if (corners !== false) {
    const nameOf = new Map(entries.map((e) => [e.key, String(e.f.properties["road.name"] ?? "")]));
    const steps = findCornersSteps(
      out,
      {
        overpass_m: OVERPASS_M,
        sameStreet: (a, b) => !!nameOf.get(a) && nameOf.get(a) === nameOf.get(b),
        ...(corners === true ? {} : corners),
      },
      batch,
    );
    for (let r = steps.next(); !r.done; r = steps.next()) yield { name: "road corners", units: r.value };
  }
  return out;
}

/** Runs `roadWaysSteps` to its end inside a recipe's steps, passing on one step for each of its own. */
function* drainRoadSteps(
  steps: Generator<RoadStep, Map<string, Way>>,
): Generator<RoadStep, Map<string, Way>> {
  for (let r = steps.next(); ; r = steps.next()) {
    if (r.done) return r.value;
    yield r.value;
  }
}

/** Whether both ways are flat and level at one height: neither can take anything from the other. */
function sameLevel(a: Way, b: Way): boolean {
  return a.level && b.level && Math.abs(a.surface(0, 0) - b.surface(0, 0)) < 1e-3;
}

/** Whether two polylines come within `d` of each other anywhere. */
function linesNear(a: readonly Pt[], b: readonly Pt[], d: number): boolean {
  for (let i = 0; i + 1 < a.length; i++)
    for (let k = 0; k + 1 < b.length; k++) {
      const [p, q, r, s] = [a[i]!, a[i + 1]!, b[k]!, b[k + 1]!];
      const cross = (u: Pt, v: Pt, w: Pt) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
      if (cross(p, q, r) * cross(p, q, s) < 0 && cross(r, s, p) * cross(r, s, q) < 0) return true;
      if (
        segDistance(p, r, s) < d ||
        segDistance(q, r, s) < d ||
        segDistance(r, p, q) < d ||
        segDistance(s, p, q) < d
      )
        return true;
    }
  return false;
}

const roadFootprints = new WeakMap<Way, Pt[][]>();
/** A table of ways by the boxes they cover, made once for each table `crossingRoads` is given. */
const crossingIndex = new WeakMap<ReadonlyMap<string, Way>, Buckets<[string, Way]>>();

/**
 * The surfaces of the other roads that cross this way's curb and sidewalk: where one does, the curb drops to its lip and
 * the sidewalk is open across that road's width. A crossing whose surfaces differ by more than `OVERPASS_M` is an
 * overpass and is left out, as is any bridge.
 */
function crossingRoads(key: string, way: Way, others: ReadonlyMap<string, Way>): Pt[][] {
  if (way.straight || way.line.length < 2 || (way.left <= way.half && way.right <= way.half)) return [];
  const out: Pt[][] = [];
  let index = crossingIndex.get(others);
  if (!index) {
    index = new Buckets<[string, Way]>();
    for (const [k, other] of others)
      if (!other.straight && other.line.length >= 2) index.add([k, other], other.lo, other.hi);
    crossingIndex.set(others, index);
  }
  // Only the roads whose box meets this one's, in the order of `others`.
  for (const [k, other] of index.within(way.lo, way.hi)) {
    if (k === key || other.straight || other.line.length < 2) continue;
    if (
      other.hi[0] < way.lo[0] ||
      other.lo[0] > way.hi[0] ||
      other.hi[1] < way.lo[1] ||
      other.lo[1] > way.hi[1]
    )
      continue;
    let rings = roadFootprints.get(other);
    if (!rings) roadFootprints.set(other, (rings = other.footprint(true)));
    let crossed = false;
    for (const side of [1, -1]) {
      if (side > 0 ? way.left <= way.half : way.right <= way.half) continue;
      for (const pc of splitCurb(way.line, side * (way.half + CURB_W_M / 2), rings, way.normals)) {
        if (!pc.dropped) continue;
        const [p, q] = [way.line[pc.segment]!, way.line[pc.segment + 1]!];
        const [np, nq] = [way.normals[pc.segment]!, way.normals[pc.segment + 1]!];
        const t = (pc.t0 + pc.t1) / 2;
        const off = side * (way.half + CURB_W_M / 2);
        const e = p[0] + np[0] * off + (q[0] + nq[0] * off - p[0] - np[0] * off) * t;
        const n = p[1] + np[1] * off + (q[1] + nq[1] * off - p[1] - np[1] * off) * t;
        const s = other.sample(e, n);
        if (!s) continue;
        if (
          Math.abs(
            s.target + WAY_SINK_M - way.surface(way.along(pc.segment, t), side * (way.half + CURB_W_M / 2)),
          ) <= OVERPASS_M
        )
          crossed = true;
      }
    }
    if (crossed) out.push(...rings);
  }
  return out;
}

/** A piece of one side's curb and sidewalk: `dropped` is the curb at its lip, `open` the sidewalk gone as well (a road crosses). */
interface SidePiece extends CurbPiece, Range {
  open: boolean;
}

/** A crossing road's mouth on one segment: its cut at the curb's inner edge (`t0`, `t1`) and how far each cut moves by the sidewalk's outer edge. */
interface Mouth {
  t0: number;
  t1: number;
  d0: number;
  d1: number;
}

/**
 * Where the line `a` to `b` (as `a + t (b - a)`) runs inside the convex rings, as stretches of `t` that may lie beyond
 * 0 and 1: a road that crosses at a vertex is seen from both segments.
 */
function lineSpans(a: Pt, b: Pt, rings: readonly (readonly Pt[])[]): [number, number][] {
  const spans: [number, number][] = [];
  for (const ring of rings) {
    if (ring.length < 3) continue;
    let area = 0;
    for (let k = 0; k < ring.length; k++) {
      const [u, v] = [ring[k]!, ring[(k + 1) % ring.length]!];
      area += u[0] * v[1] - v[0] * u[1];
    }
    const sign = area < 0 ? -1 : 1;
    let [lo, hi] = [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
    for (let k = 0; k < ring.length && lo < hi; k++) {
      const [u, v] = [ring[k]!, ring[(k + 1) % ring.length]!];
      const [ex, ey] = [v[0] - u[0], v[1] - u[1]];
      // Inside is where the cross product of the edge with the way to the point is not negative.
      const c0 = sign * (ex * (a[1] - u[1]) - ey * (a[0] - u[0]));
      const c1 = sign * (ex * (b[1] - a[1]) - ey * (b[0] - a[0]));
      if (Math.abs(c1) < 1e-12) {
        if (c0 < 0) hi = lo;
      } else if (c1 > 0) lo = Math.max(lo, -c0 / c1);
      else hi = Math.min(hi, -c0 / c1);
    }
    if (hi - lo > 1e-9 && Number.isFinite(lo) && Number.isFinite(hi)) spans.push([lo, hi]);
  }
  spans.sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const sp of spans) {
    const last = out.at(-1);
    if (last && sp[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], sp[1]);
    else out.push([sp[0], sp[1]]);
  }
  return out;
}

/**
 * The mouths of the roads that cross segment `i` of the way's side `side`: where each crosses the curb's inner edge
 * (`near`) and the sidewalk's outer edge (`far`), each cut found along its whole line (a road that crosses at a vertex
 * shows on both segments) and paired with the one at the other edge that it overlaps.
 */
function mouthsOf(
  way: Way,
  i: number,
  side: number,
  reach: number,
  rings: readonly (readonly Pt[])[],
): Mouth[] {
  const [p, q] = [way.line[i]!, way.line[i + 1]!];
  const [np, nq] = [way.normals[i]!, way.normals[i + 1]!];
  const spans = (off: number) => {
    const o = side * off;
    return lineSpans([p[0] + np[0] * o, p[1] + np[1] * o], [q[0] + nq[0] * o, q[1] + nq[1] * o], rings);
  };
  const [near, far] = [spans(way.half), spans(way.half + reach)];
  const out: Mouth[] = [];
  const taken = new Set<[number, number]>();
  near.forEach((a) => {
    const b = far.find((x) => !taken.has(x) && x[0] < a[1] && a[0] < x[1]);
    if (b) taken.add(b);
    out.push(
      b ? { t0: a[0], t1: a[1], d0: b[0] - a[0], d1: b[1] - a[1] } : { t0: a[0], t1: a[1], d0: 0, d1: 0 },
    );
  });
  for (const b of far) if (!taken.has(b)) out.push({ t0: b[0], t1: b[1], d0: 0, d1: 0 });
  // Only a mouth that reaches this segment at one edge or the other is cut here.
  return out.filter(
    (m) =>
      Math.max(m.t1, m.t1 + m.d1) > 1e-9 &&
      Math.min(m.t0, m.t0 + m.d0) < 1 - 1e-9 &&
      (Math.min(m.t1, 1) - Math.max(m.t0, 0) > 1e-9 ||
        Math.min(m.t1 + m.d1, 1) - Math.max(m.t0 + m.d0, 0) > 1e-9),
  );
}

/**
 * The pieces of one side's curb line, cut at the driveways and at the roads that cross. A crossing road opens the
 * sidewalk and drops the curb over its whole width: its cut is where its edge crosses the curb's inner edge and the
 * sidewalk's outer edge, and the cut between them is a straight line (`d0`, `d1`), so a road that meets this one
 * at a slant leaves neither a gap nor a corner of curb standing in its mouth. A cut may lie beyond a segment's own
 * ends (`t0` below 0 or `t1` above 1): the piece is clipped to the segment, and the next segment holds the rest.
 */
function sidePieces(
  way: Way,
  side: number,
  driveways: readonly (readonly Pt[])[],
  crossing: readonly (readonly Pt[])[],
  walkWidth: number,
): SidePiece[] {
  const mid = side * (way.half + CURB_W_M / 2);
  const drives = splitCurb(way.line, mid, driveways, way.normals);
  // Where a corner rounds the curb, the mouth runs on past the crossing road's edge to where the round begins.
  const rounds = way.corners.flatMap((c) => [c.a, c.b]).filter((s) => s.way === way && s.side === side);
  if (!crossing.length && !rounds.length) return drives.map((pc) => ({ ...pc, open: false }));
  const reach = CURB_W_M + walkWidth;
  const clamp = (t: number) => Math.min(1, Math.max(0, t));
  const out: SidePiece[] = [];
  for (const segment of new Set(drives.map((pc) => pc.segment))) {
    const mouths = mouthsOf(way, segment, side, reach, crossing);
    // Each corner's round takes the mouth on, from the crossing road's edge to just past where the round begins (it
    // overlaps the round a little, so the cut ends of the strips lie under it).
    for (const r of rounds)
      if (r.segment === segment) {
        const len = Math.hypot(
          ...([
            way.line[segment + 1]![0] - way.line[segment]![0],
            way.line[segment + 1]![1] - way.line[segment]![1],
          ] as [number, number]),
        );
        const lap = CORNER_LAP_M / len;
        mouths.push(
          r.t > r.near
            ? { t0: r.near, d0: r.far - r.near, t1: r.t - lap, d1: 0 }
            : { t0: r.t + lap, d0: 0, t1: r.near, d1: r.far - r.near },
        );
      }
    // A driveway's cut that lies inside a mouth's oblique span would leave a piece folded back on itself: the mouth takes it.
    const inSkew = (t: number) =>
      mouths.some(
        (m) =>
          (t > Math.min(m.t0, m.t0 + m.d0) + 1e-9 && t < Math.max(m.t0, m.t0 + m.d0) - 1e-9) ||
          (t > Math.min(m.t1, m.t1 + m.d1) + 1e-9 && t < Math.max(m.t1, m.t1 + m.d1) - 1e-9),
      );
    // The cuts, in order along the segment: its ends (past any mouth's), each driveway's, and each mouth's two.
    const lo = Math.min(0, ...mouths.map((m) => Math.min(m.t0, m.t0 + m.d0))) - 1;
    const hi = Math.max(1, ...mouths.map((m) => Math.max(m.t1, m.t1 + m.d1))) + 1;
    const keys: { t: number; d: number; mouth: -1 | 0 | 1 }[] = [
      { t: lo, d: 0, mouth: 0 },
      { t: hi, d: 0, mouth: 0 },
    ];
    for (const pc of drives)
      if (pc.segment === segment)
        for (const t of [pc.t0, pc.t1]) if (t > 0 && t < 1 && !inSkew(t)) keys.push({ t, d: 0, mouth: 0 });
    for (const m of mouths) keys.push({ t: m.t0, d: m.d0, mouth: 1 }, { t: m.t1, d: m.d1, mouth: -1 });
    keys.sort((x, y) => x.t - y.t || x.mouth - y.mouth);
    let depth = 0;
    for (let k = 0; k + 1 < keys.length; k++) {
      depth += keys[k]!.mouth;
      const [{ t: t0, d: d0 }, { t: t1, d: d1 }] = [keys[k]!, keys[k + 1]!];
      // Nothing of the segment lies between the cuts, at either edge.
      if (clamp(t1) - clamp(t0) < 1e-9 && clamp(t1 + d1) - clamp(t0 + d0) < 1e-9) continue;
      const m = (clamp(t0) + clamp(t1)) / 2;
      const open = depth > 0;
      const dropped =
        open || drives.some((pc) => pc.segment === segment && pc.dropped && pc.t0 <= m && m <= pc.t1);
      const last = out.at(-1);
      if (last && last.segment === segment && last.dropped === dropped && last.open === open) {
        last.t1 = t1;
        last.d1 = d1;
      } else out.push({ segment, t0, t1, d0, d1, reach, dropped, open });
    }
  }
  return out;
}

/**
 * A strip between two offsets from a polyline (left positive), at height y above the way's surface, metres.
 * `only` limits it to stretches of segments (fractions t0..t1), cut from the same mitered quads as the whole
 * strip, so a piece stays flush with its neighbours. A crowned road is cut into columns across it.
 */
function strip(
  out: Strip,
  owner: number,
  way: Way,
  from: number,
  to: number,
  y: number,
  tile: number,
  only?: readonly Range[],
) {
  const line = way.line;
  if (line.length < 2) return;
  const normals = way.normals;
  const columns = from < 0 !== to < 0 ? crownColumns(way.crown_m) : 1;
  let along = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const p = line[i]!;
    const q = line[i + 1]!;
    const seg = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (seg < MIN_SEGMENT_M) continue;
    const np = normals[i]!;
    const nq = normals[i + 1]!;
    const ranges: Range[] = only ? only.filter((r) => r.segment === i) : [{ segment: i, t0: 0, t1: 1 }];
    const at = (t: number, off: number): [number, number] => {
      const ax = p[0] + np[0] * off;
      const ay = p[1] + np[1] * off;
      return [ax + (q[0] + nq[0] * off - ax) * t, ay + (q[1] + nq[1] * off - ay) * t];
    };
    // Always wind from the lower offset to the higher, so every strip faces up whichever side it is on.
    const [lo, hi] = from <= to ? [from, to] : [to, from];
    for (const range of ranges) {
      // Where the land is not level a long quad is cut into steps, each meeting the way's surface at its corners.
      // The first and last cut of a stretch may be oblique (a crossing road's edge), so a step is cut at the way's
      // bends across the widest the stretch reaches, and at each offset it lies between its own cuts and the stretch's.
      const first = [skewT(way, range, range.t0, range.d0, lo), skewT(way, range, range.t0, range.d0, hi)];
      const last = [skewT(way, range, range.t1, range.d1, lo), skewT(way, range, range.t1, range.d1, hi)];
      const [tmin, tmax] = [Math.min(...first), Math.max(...last)];
      const cuts = [tmin, ...way.bends(i, tmin, tmax), tmax];
      // Where an oblique cut meets a bend or the segment's end, across the strip, the strip is cut too.
      const breaks = skewBreaks(
        way,
        range,
        lo,
        hi,
        [
          { t: range.t0, d: range.d0 },
          { t: range.t1, d: range.d1 },
        ],
        [0, 1, ...cuts],
      );
      const offsets = [
        ...new Set([
          ...Array.from({ length: columns + 1 }, (_, c) => lo + ((hi - lo) * c) / columns),
          ...breaks,
        ]),
      ].sort((x, y) => x - y);
      for (let k = 0; k + 1 < cuts.length; k++) {
        const start = (o: number) => Math.max(cuts[k]!, skewT(way, range, range.t0, range.d0, o));
        const end = (o: number) =>
          Math.max(start(o), Math.min(cuts[k + 1]!, skewT(way, range, range.t1, range.d1, o)));
        for (let c = 0; c + 1 < offsets.length; c++) {
          const [o0, o1] = [offsets[c]!, offsets[c + 1]!];
          const [s0, e0, e1, s1] = [start(o0), end(o0), end(o1), start(o1)];
          // A step wholly outside the stretch at both offsets is empty.
          if (e0 - s0 < 1e-9 && e1 - s1 < 1e-9) continue;
          const pts = [
            [...at(s0, o0), s0, o0],
            [...at(e0, o0), e0, o0],
            [...at(e1, o1), e1, o1],
            [...at(s1, o1), s1, o1],
          ] as const;
          for (const j of [0, 1, 2, 0, 2, 3]) {
            const v = pts[j]!;
            // Three.js: x east, y up, z south.
            out.pos.push(v[0], y + way.surface(way.along(i, v[2]), v[3]), -v[1]);
            out.uv.push((along + seg * v[2]) / tile, v[3] / tile);
          }
          out.owners.push(owner, owner);
        }
      }
    }
    along += seg;
  }
}

/** The least a skirt reaches below a strip, metres: more than the ground's sag under a coarse piece beside it. */
const SKIRT_M = 0.5;
/** A skirt ends this far under the lowest ground it hides, metres. */
const SKIRT_BELOW_M = 0.1;
/**
 * Where around a skirt's corner the ground is looked at, as [metres out, angle in eighths of a turn]: a few samples
 * across the blend, where the land can fall away (the lookups are kept, so a corner's neighbours reuse them).
 */
const SKIRT_LOOK: readonly (readonly [number, number])[] = [
  [1.5, 0],
  [1.5, 2],
  [1.5, 4],
  [1.5, 6],
  [0.75, 1],
  [0.75, 3],
  [0.75, 5],
  [0.75, 7],
];

/** How far a skirt hanging from height `y` reaches when the lowest ground beside it is `low`. */
function depthFrom(low: number, y: number): number {
  return Math.max(SKIRT_M, y - low + SKIRT_BELOW_M);
}

/** The lowest ground around `(e, n)` that a skirt there must reach: nine height questions, so ask once per place. */
function skirtLow(ground: (e: number, n: number) => number, e: number, n: number): number {
  let low = ground(e, n);
  for (const [d, k] of SKIRT_LOOK) {
    const a = (k * Math.PI) / 4;
    low = Math.min(low, ground(e + Math.cos(a) * d, n + Math.sin(a) * d));
  }
  return low;
}

/**
 * The fractions strictly between `t0` and `t1` (a span `len` metres long) where `depth` leaves the straight run
 * between the cuts by more than `BEND_M`, looked at every `WAY_NODE_M`: none on shallow ground, so no triangle is added there.
 */
function depthCuts(t0: number, t1: number, len: number, depth: (t: number) => number): number[] {
  const steps = Math.ceil(((t1 - t0) * len) / WAY_NODE_M);
  if (steps < 2) return [];
  const ts = Array.from({ length: steps + 1 }, (_, k) => (k === steps ? t1 : t0 + ((t1 - t0) * k) / steps));
  const ds = ts.map(depth);
  const out: number[] = [];
  const split = (a: number, b: number) => {
    let worst = -1;
    let off = BEND_M;
    for (let k = a + 1; k < b; k++) {
      const line = ds[a]! + ((ds[b]! - ds[a]!) * (k - a)) / (b - a);
      if (Math.abs(ds[k]! - line) > off) {
        off = Math.abs(ds[k]! - line);
        worst = k;
      }
    }
    if (worst < 0) return;
    split(a, worst);
    out.push(ts[worst]!);
    split(worst, b);
  };
  split(0, steps);
  return out;
}

/**
 * A vertical face along the way at offset `off`, from `y0` to `y1` above the way's surface. `inward` faces the
 * centreline (a curb riser), otherwise away from it (a skirt, so the ground's open edge shows no gap).
 * `only` limits it to stretches of segments, as for `strip`.
 */
function wall(
  out: Strip,
  owner: number,
  way: Way,
  off: number,
  y0: number,
  y1: number,
  inward: boolean,
  only?: readonly Range[],
  /** For a skirt: the ground it hides, so it reaches down to it. */
  ground?: (e: number, n: number) => number,
) {
  const line = way.line;
  if (line.length < 2) return;
  const normals = way.normals;
  // Wound so the face looks to the right of the travel direction when `forward`.
  const forward = off > 0 === inward;
  for (let i = 0; i + 1 < line.length; i++) {
    const p = line[i]!;
    const q = line[i + 1]!;
    const seg = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (seg < MIN_SEGMENT_M) continue;
    const [np, nq] = [normals[i]!, normals[i + 1]!];
    const at = (t: number): [number, number] => {
      const ax = p[0] + np[0] * off;
      const ay = p[1] + np[1] * off;
      return [ax + (q[0] + nq[0] * off - ax) * t, ay + (q[1] + nq[1] * off - ay) * t];
    };
    const ranges: Range[] = only ? only.filter((r) => r.segment === i) : [{ segment: i, t0: 0, t1: 1 }];
    for (const range of ranges) {
      // A cut made by a crossing road is oblique: it lies where that road's edge crosses this offset.
      const [ta, tb] = [
        skewT(way, range, range.t0, range.d0, off),
        skewT(way, range, range.t1, range.d1, off),
      ];
      if (Math.abs(tb - ta) < 1e-9) continue;
      const bends = [ta, ...way.bends(i, ta, tb), tb];
      // Each cut is looked at by the span before it, the span after it and both quads beside it: ask the ground once.
      const lows = new Map<number, number>();
      const lowAt = (t: number) => {
        let low = lows.get(t);
        if (low === undefined) {
          const v = at(t);
          low = skirtLow(ground!, v[0], v[1]);
          lows.set(t, low);
        }
        return low;
      };
      // A skirt over falling ground is also cut where its depth leaves a straight run between two cuts.
      const cuts = ground
        ? bends.flatMap((t, k) =>
            k + 1 < bends.length
              ? [
                  t,
                  ...depthCuts(t, bends[k + 1]!, seg, (u) =>
                    depthFrom(lowAt(u), way.surface(way.along(i, u), off) + y1),
                  ),
                ]
              : [t],
          )
        : bends;
      for (let k = 0; k + 1 < cuts.length; k++) {
        const t0 = cuts[k]!;
        const t1 = cuts[k + 1]!;
        const [a, b] = [at(t0), at(t1)];
        const [sa, sb] = [way.surface(way.along(i, t0), off), way.surface(way.along(i, t1), off)];
        // A skirt hangs to the lowest ground beside it, however far down that is.
        const down = (t: number, sv: number) =>
          ground ? Math.min(y0, y1 - depthFrom(lowAt(t), sv + y1)) : y0;
        const lo: [number, number, number, number][] = [
          [a[0], sa + down(t0, sa), -a[1], way.along(i, t0)],
          [b[0], sb + down(t1, sb), -b[1], way.along(i, t1)],
        ];
        const hi: [number, number, number, number][] = [
          [b[0], sb + y1, -b[1], way.along(i, t1)],
          [a[0], sa + y1, -a[1], way.along(i, t0)],
        ];
        const quad = forward ? [...lo, ...hi] : [lo[1]!, lo[0]!, hi[1]!, hi[0]!];
        for (const j of [0, 1, 2, 0, 2, 3]) {
          out.pos.push(quad[j]![0], quad[j]![1], quad[j]![2]);
          // Metres along the way, as on the curb's top: a block's joint runs on down its face.
          out.uv.push(quad[j]![3], 0);
        }
        out.owners.push(owner, owner);
      }
    }
  }
}

/**
 * A flat face across a strip's width (offsets `o0` to `o1`) at fraction `t` of segment `i`, from `y0` to `y1` above
 * the way's surface, looking along the line when `forward`, back along it otherwise. Closes the step where a curb drops.
 */
function across(
  out: Strip,
  owner: number,
  way: Way,
  i: number,
  /** The fraction along segment `i`, or where it falls at each offset when the cut is oblique. */
  t: number | ((off: number) => number),
  o0: number,
  o1: number,
  y0: number,
  y1: number,
  forward: boolean,
  /** Reaches the face down to this ground, as a skirt does, so no gap shows under it however the road beneath it falls. */
  ground?: (e: number, n: number) => number,
) {
  const line = way.line;
  const normals = way.normals;
  const [p, q] = [line[i]!, line[i + 1]!];
  const [np, nq] = [normals[i]!, normals[i + 1]!];
  const tOf = typeof t === "function" ? t : () => t;
  const at = (off: number): [number, number] => {
    const ax = p[0] + np[0] * off;
    const ay = p[1] + np[1] * off;
    return [ax + (q[0] + nq[0] * off - ax) * tOf(off), ay + (q[1] + nq[1] * off - ay) * tOf(off)];
  };
  const [sa, sb] = [way.along(i, tOf(o0)), way.along(i, tOf(o1))];
  const [a, b] = [at(o0), at(o1)];
  const [ta, tb] = [way.surface(sa, o0) + y1, way.surface(sb, o1) + y1];
  const low = (v: [number, number], top: number, y: number) =>
    ground ? Math.min(y, top - depthFrom(skirtLow(ground, v[0], v[1]), top)) : y;
  const pts: [number, number, number][] = [
    [a[0], low(a, ta, way.surface(sa, o0) + y0), -a[1]],
    [b[0], low(b, tb, way.surface(sb, o1) + y0), -b[1]],
    [b[0], tb, -b[1]],
    [a[0], ta, -a[1]],
  ];
  // Wound by the face's own normal, so it looks the way it is asked to whichever side the offsets are on.
  const [ux, uy] = [q[0] - p[0], q[1] - p[1]];
  const n = [
    (pts[1]![1] - pts[0]![1]) * (pts[2]![2] - pts[0]![2]) -
      (pts[1]![2] - pts[0]![2]) * (pts[2]![1] - pts[0]![1]),
    (pts[1]![2] - pts[0]![2]) * (pts[2]![0] - pts[0]![0]) -
      (pts[1]![0] - pts[0]![0]) * (pts[2]![2] - pts[0]![2]),
    (pts[1]![0] - pts[0]![0]) * (pts[2]![1] - pts[0]![1]) -
      (pts[1]![1] - pts[0]![1]) * (pts[2]![0] - pts[0]![0]),
  ] as const;
  const looks = n[0] * ux - n[2] * uy > 0 === forward;
  const quad = looks ? pts : [pts[1]!, pts[0]!, pts[3]!, pts[2]!];
  for (const j of [0, 1, 2, 0, 2, 3]) out.pos.push(quad[j]![0], quad[j]![1], quad[j]![2]);
  for (let j = 0; j < 6; j++) out.uv.push(0, 0);
  out.owners.push(owner, owner);
}

/**
 * The face across a piece's cut at one end (`t0` or `t1`), over offsets `o0` to `o1`. An oblique cut is drawn only
 * where it lies inside its segment: where it runs along the segment's end, the next segment's piece carries on.
 */
function cutFace(
  out: Strip,
  owner: number,
  way: Way,
  pc: SidePiece,
  end: "t0" | "t1",
  o0: number,
  o1: number,
  y0: number,
  y1: number,
  forward: boolean,
  ground?: (e: number, n: number) => number,
) {
  const [t, d] = end === "t0" ? [pc.t0, pc.d0] : [pc.t1, pc.d1];
  const line = (o: number) => skewT(way, pc, t, d, o);
  const offsets = [
    o0,
    ...skewBreaks(way, pc, o0, o1, [{ t, d }], [0, 1, ...way.bends(pc.segment, 0, 1)]).sort(
      (a, b) => Math.abs(a) - Math.abs(b),
    ),
    o1,
  ];
  for (let k = 0; k + 1 < offsets.length; k++) {
    const [a, b] = [offsets[k]!, offsets[k + 1]!];
    const v = line((a + b) / 2);
    if (d && (v < 1e-9 || v > 1 - 1e-9)) continue;
    across(out, owner, way, pc.segment, line, a, b, y0, y1, forward, ground);
  }
}

/**
 * The face across the way's width at one end of its line, from the strip's top down to the ground beside it:
 * no gap shows under its edge. `top(mid)` is the height of the strip at an offset above the way's surface.
 */
function cap(
  out: Strip,
  owner: number,
  way: Way,
  atEnd: boolean,
  top: (off: number) => number,
  ground: (e: number, n: number) => number,
  /** A band that is not drawn at this end (a sidewalk a crossing road has taken) has no face either. */
  absent: (off: number) => boolean = () => false,
  /** Offsets where what `top` and `absent` say changes along the end (a slanted road covers only part of it). */
  extra: readonly number[] = [],
) {
  const line = way.line;
  if (line.length < 2) return;
  const normals = way.normals;
  const i = atEnd ? line.length - 1 : 0;
  const v = line[i]!;
  const nv = normals[i]!;
  const s = atEnd ? way.total : 0;
  const { half } = way;
  const cuts = [
    -way.right,
    -half,
    ...Array.from(
      { length: crownColumns(way.crown_m) - 1 },
      (_, k) => -half + ((k + 1) * 2 * half) / crownColumns(way.crown_m),
    ),
    half,
    way.left,
    // The curb and the sidewalk are two bands, for the curb may drop at the end.
    ...(way.left > half + CURB_W_M ? [half + CURB_W_M] : []),
    ...(way.right > half + CURB_W_M ? [-(half + CURB_W_M)] : []),
  ];
  const offs = [...new Set([...cuts, ...extra])].sort((a, b) => a - b);
  // Two bands share each offset between them: its ground is asked once.
  const lows = new Map<number, number>();
  const lowAt = (o: number, e: number, n: number) => {
    let low = lows.get(o);
    if (low === undefined) {
      low = skirtLow(ground, e, n);
      lows.set(o, low);
    }
    return low;
  };
  // The end at the start of the line faces back along it, the end at its finish faces on.
  for (let k = 0; k + 1 < offs.length; k++) {
    const [o0, o1] = [offs[k]!, offs[k + 1]!];
    const mid = (o0 + o1) / 2;
    if (absent(mid)) continue;
    const [e0, n0] = [v[0] + nv[0] * o0, v[1] + nv[1] * o0];
    const [e1, n1] = [v[0] + nv[0] * o1, v[1] + nv[1] * o1];
    const pa: [number, number, number] = [e0, way.surface(s, o0) + top(mid), -n0];
    const pb: [number, number, number] = [e1, way.surface(s, o1) + top(mid), -n1];
    const down = (low: number, y: number) => y - depthFrom(low, y);
    const la: [number, number, number] = [pa[0], down(lowAt(o0, e0, n0), pa[1]), pa[2]];
    const lb: [number, number, number] = [pb[0], down(lowAt(o1, e1, n1), pb[1]), pb[2]];
    // Going from o0 to o1 is travelling left across the line; wound that way the face looks backwards along it.
    const tri = atEnd ? [la, lb, pb, la, pb, pa] : [lb, la, pa, lb, pa, pb];
    for (const p of tri) out.pos.push(p[0], p[1], p[2]);
    for (let j = 0; j < 6; j++) out.uv.push(0, 0);
    out.owners.push(owner, owner);
  }
}

/** Pushes a triangle of a strip, wound so it faces `facing` (three.js axes). `v` holds (east, height, north). */
function face(
  out: Strip,
  owner: number,
  v: readonly [number, number, number][],
  tile: number,
  facing: readonly [number, number, number],
  uvs?: readonly (readonly [number, number])[],
) {
  const p = v.map((x): [number, number, number] => [x[0], x[1], -x[2]]);
  const [u, w] = [
    [p[1]![0] - p[0]![0], p[1]![1] - p[0]![1], p[1]![2] - p[0]![2]],
    [p[2]![0] - p[0]![0], p[2]![1] - p[0]![1], p[2]![2] - p[0]![2]],
  ] as const;
  const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]] as const;
  const order = n[0] * facing[0] + n[1] * facing[1] + n[2] * facing[2] >= 0 ? [0, 1, 2] : [0, 2, 1];
  for (const j of order) {
    out.pos.push(p[j]![0], p[j]![1], p[j]![2]);
    if (uvs) out.uv.push(uvs[j]![0], uvs[j]![1]);
    else out.uv.push(v[j]![0] / tile, v[j]![2] / tile);
  }
  out.owners.push(owner);
}

/** The corner where two streets' sidewalks meet, drawn once: the road under it, the round curb with its ramp, the sidewalk, and the faces. */
function drawCorner(
  roadStrip: Strip,
  walkStrip: Strip,
  curbStrip: Strip,
  owner: number,
  c: Corner,
  lifts: readonly [number, number],
  curbHeight: number,
  ground: ((e: number, n: number) => number) | undefined,
) {
  const lift = (u: number) => lifts[0] + (lifts[1] - lifts[0]) * u;
  const us = c.us;
  const h = c.arcs.map((arc) => arc.map((p, k) => c.heightAt(p, us[k]!)));
  const drop = (k: number) => DROPPED_CURB_M + c.rise(us[k]!) * (curbHeight - DROPPED_CURB_M);
  const up = [0, 1, 0] as const;
  type V = [number, number, number];
  // The strips' uv at a corner follows the round, not the compass: along is the arc length from its start (so the curb's
  // blocks and the slabs' joints cross squarely), across is the distance from the centre (so they run with the curb).
  const arcLength = (j: number) => {
    const s = [0];
    const arc = c.arcs[j]!;
    for (let k = 1; k < arc.length; k++)
      s.push(s[k - 1]! + Math.hypot(arc[k]![0] - arc[k - 1]![0], arc[k]![1] - arc[k - 1]![1]));
    return s;
  };
  const alongCurb = arcLength(0);
  const alongWalk = arcLength(1);
  const radius = (j: number, k: number) =>
    Math.hypot(c.arcs[j]![k]![0] - c.centre[0], c.arcs[j]![k]![1] - c.centre[1]);
  const at = (j: number, k: number, y: number): V => [c.arcs[j]![k]![0], y, c.arcs[j]![k]![1]];
  // The road under the corner, at the lip: its edge along each street's road edge is that street's own surface (the
  // step down from the road's edge is drawn there), from where the crossing road's mouth ends to where the round begins.
  const heights = new Map<Pt, number>();
  const edgeOf = (side: Corner["a"]): Pt[] => {
    const { way, segment } = side;
    const [t0, t1] = [side.near, side.t];
    const ts = [
      t0,
      ...way.bends(segment, Math.min(t0, t1), Math.max(t0, t1)).sort((p, q) => (t1 > t0 ? p - q : q - p)),
      t1,
    ];
    return ts.map((t, k) => {
      const [line, off] = [way.line, side.side * way.half];
      const [p, q] = [line[segment]!, line[segment + 1]!];
      const [np, nq] = [way.normals[segment]!, way.normals[segment + 1]!];
      const pt: Pt =
        k === ts.length - 1
          ? c.arcs[0]![side === c.a ? 0 : c.arcs[0]!.length - 1]!
          : [
              p[0] + (q[0] - p[0]) * t + (np[0] + (nq[0] - np[0]) * t) * off,
              p[1] + (q[1] - p[1]) * t + (np[1] + (nq[1] - np[1]) * t) * off,
            ];
      heights.set(pt, way.surface(way.along(segment, t), off) + CROSSING_LIP_M);
      return pt;
    });
  };
  const [edgeA, edgeB] = [edgeOf(c.a), edgeOf(c.b)];
  const fan: Pt[] = [...edgeA];
  for (let k = 1; k + 1 < us.length; k++) {
    const p = c.arcs[0]![k]!;
    heights.set(p, h[0]![k]! + CROSSING_LIP_M);
    fan.push(p);
  }
  fan.push(...edgeB.reverse());
  const ring = ringCcw(fan);
  const vertex = (p: Pt): V => [p[0], heights.get(p) ?? c.surfaceAt(p) + CROSSING_LIP_M, p[1]];
  for (const [a, b, d] of triangulate(fan))
    face(roadStrip, owner, [vertex(ring[a]!), vertex(ring[b]!), vertex(ring[d]!)], 6, up);
  for (let k = 0; k + 1 < us.length; k++) {
    const out = (j: number, inward: boolean): V => {
      const [p, q] = [c.arcs[j]![k]!, c.arcs[j]![k + 1]!];
      const d = [(p[0] + q[0]) / 2 - c.centre[0], (p[1] + q[1]) / 2 - c.centre[1]];
      const len = Math.hypot(d[0]!, d[1]!) || 1;
      const s = inward ? -1 : 1;
      return [(s * d[0]!) / len, 0, (-s * d[1]!) / len];
    };
    const quad = (
      strip: Strip,
      tile: number,
      j0: number,
      y0: (k: number) => number,
      j1: number,
      y1: (k: number) => number,
      along: readonly number[],
      scale: number,
    ) => {
      const [a, b, d, e] = [
        at(j0, k, y0(k)),
        at(j0, k + 1, y0(k + 1)),
        at(j1, k + 1, y1(k + 1)),
        at(j1, k, y1(k)),
      ];
      const uv = (j: number, i: number): [number, number] => [along[i]! / scale, radius(j, i) / scale];
      const [ua, ub, ud, ue] = [uv(j0, k), uv(j0, k + 1), uv(j1, k + 1), uv(j1, k)];
      face(strip, owner, [a, b, d], tile, up, [ua, ub, ud]);
      face(strip, owner, [a, d, e], tile, up, [ua, ud, ue]);
    };
    const curbY = (j: number) => (i: number) => h[j]![i]! + drop(i) + lift(us[i]!);
    const walkY = (j: number) => (i: number) => h[j]![i]! + curbHeight + lift(us[i]!);
    quad(curbStrip, 1, 0, curbY(0), 1, curbY(1), alongCurb, 1);
    quad(walkStrip, 1.5, 1, walkY(1), 2, walkY(2), alongWalk, 1.5);
    // A wall along an arc from `low` to `high`, facing out from the centre or in to it.
    const wall = (j: number, low: (i: number) => number, high: (i: number) => number, inward: boolean) => {
      if (Math.abs(high(k) - low(k)) < 1e-6 && Math.abs(high(k + 1) - low(k + 1)) < 1e-6) return;
      const [a, b, d, e] = [
        at(j, k, low(k)),
        at(j, k + 1, low(k + 1)),
        at(j, k + 1, high(k + 1)),
        at(j, k, high(k)),
      ];
      const f = out(j, inward);
      const uv = (along: number): [number, number] => [along, 0];
      const [ua, ub] = [uv(alongCurb[k]!), uv(alongCurb[k + 1]!)];
      face(curbStrip, owner, [a, b, d], 1, f, [ua, ub, ub]);
      face(curbStrip, owner, [a, d, e], 1, f, [ua, ub, ua]);
    };
    // The curb's face above the road, the step up to the sidewalk where the curb is lower, and the skirt that reaches the ground.
    wall(0, (i) => h[0]![i]! + CROSSING_LIP_M, curbY(0), false);
    wall(1, curbY(1), walkY(1), false);
    if (ground)
      wall(
        2,
        (i) => {
          const top = walkY(2)(i);
          const p = c.arcs[2]![i]!;
          return top - depthFrom(skirtLow(ground, p[0], p[1]), top);
        },
        walkY(2),
        true,
      );
  }
}

function* meshOf(
  s: Strip,
  material: THREE.Material,
  pickables: Built["pickables"],
  group: THREE.Group,
  surface: string,
): Generator<RecipeStep, void> {
  if (!s.pos.length) return;
  const g = yield* geometrySteps(
    { position: { values: s.pos, size: 3 }, uv: { values: s.uv, size: 2 }, color: { values: 1, size: 3 } },
    s.pos.length / 9,
  );
  const mesh = new THREE.Mesh(g, material);
  mesh.receiveShadow = true;
  group.add(mesh);
  const own = s.owners;
  pickables.push({ mesh, owner: (f) => own[f] ?? -1, surface });
}

export const ribbon = defineSteppedRecipe({
  name: "ribbon",
  *steps(
    features: ChunkFeature[],
    spec: RenderSpec,
    ctx: RecipeContext,
  ): Generator<number | RecipeStep, Built> {
    const road: Strip = { pos: [], uv: [], owners: [] };
    const walk: Strip = { pos: [], uv: [], owners: [] };
    const curb: Strip = { pos: [], uv: [], owners: [] };
    // Risers between the road and its curbs, and skirts under the strip's open edge in the ground: one mesh with the curbs.
    const riser = curb;
    const walkways: Walkway[] = [];
    // Street, curb and walk follow their own smooth height (`Way`), set from the base ground: a driveway cut's floor is not the street.
    const base = ctx.baseHeight ?? ctx.groundHeight;
    const curbHeight = Number(spec.curb_height_m ?? CURB_HEIGHT_M);
    const ground = ctx.groundHeight;
    // The lift of each road this call draws: a corner carries on from both streets' own, so it meets each where it ends.
    const callLifts = new Map<string, number>();
    for (const [i, f] of features.entries())
      for (const k of linesOf(f, ctx.frame).keys())
        callLifts.set(`${f.properties._id}#${k}`, 0.01 + liftStep(f, i) * 0.003);
    // The roads this layer's strips are cut against: the town's ways, or this layer's own where it was given none.
    let table: ReadonlyMap<string, Way>;
    if (ctx.ways?.size) table = ctx.ways;
    else
      table = yield* drainRoadSteps(
        roadWaysSteps(features, spec, ctx.frame, base, 0, 8, { driveways: ctx.driveways ?? [] }),
      );
    for (const [i, f] of features.entries()) {
      // Overlapping strips at junctions: a per-road lift keeps them from fighting for the same pixels.
      // Pieces of one street share a lift, so those that meet hold the same height along their joint.
      const lift = 0.01 + liftStep(f, i) * 0.003;
      linesOf(f, ctx.frame).forEach((raw, k) => {
        const key = `${f.properties._id}#${k}`;
        const given = ctx.ways?.get(key);
        const way = given ?? table.get(key) ?? wayOf(f, spec, raw, base, 0);
        const line = way.line as [number, number][];
        // The ground is open under a way it was given: the strip's edges are closed with faces, so no sky shows through.
        // A bridge leaves the land under it alone, so it has no hole to close and no skirt down to the ground.
        const open = !!given && !way.straight;
        const { half } = way;
        const left = num(f, spec, "sidewalk_left", "road.sidewalk_left_m");
        const right = num(f, spec, "sidewalk_right", "road.sidewalk_right_m");
        const sidesPieces: Record<"left" | "right", SidePiece[]> = { left: [], right: [] };
        // The piece that lies at the line's end at offset `off` (a slanted road covers only part of the end), if any.
        const endPieceAt = (off: number, atEnd: boolean): SidePiece | undefined => {
          const all = off > 0 ? sidesPieces.left : sidesPieces.right;
          const segment = atEnd ? (all.at(-1)?.segment ?? -1) : (all[0]?.segment ?? -1);
          return all.find((pc) => {
            if (pc.segment !== segment) return false;
            const [a, b] = [skewT(way, pc, pc.t0, pc.d0, off), skewT(way, pc, pc.t1, pc.d1, off)];
            return atEnd ? a < 1 - 1e-9 && b >= 1 - 1e-9 : b > 1e-9 && a <= 1e-9;
          });
        };
        const openAt = (off: number, atEnd: boolean) => !!endPieceAt(off, atEnd)?.open;
        // Roads that cross this one's curb and sidewalk: the curb drops and the sidewalk is open across their width.
        const crossing = crossingRoads(key, way, table);
        // Over a crossing road the lip lies under every road strip's lift, so the crossing road's surface covers it
        // whichever of the two roads lifts more: no curb shows across a road.
        const crossingLip = CROSSING_LIP_M;
        strip(road, i, way, -half, half, lift, 6);
        for (const [side, w] of [
          [1, left],
          [-1, right],
        ] as const) {
          if (!w) continue;
          // The curb drops (to a 2 cm lip) only where a driveway outline or a crossing road crosses it.
          const pieces = sidePieces(way, side, ctx.driveways ?? [], crossing, w);
          const sideName = side > 0 ? "left" : "right";
          // The road's edge steps down to a corner's road right up to where the round begins, a little past the mouth's end.
          const roundCuts = way.corners
            .flatMap((c) => [c.a, c.b])
            .filter((r) => r.way === way && r.side === side);
          const lapped = (list: SidePiece[]): SidePiece[] =>
            list.map((pc) => {
              const out = { ...pc };
              const len = Math.hypot(
                way.line[pc.segment + 1]![0] - way.line[pc.segment]![0],
                way.line[pc.segment + 1]![1] - way.line[pc.segment]![1],
              );
              const lap = CORNER_LAP_M / len;
              for (const r of roundCuts) {
                if (r.segment !== pc.segment) continue;
                if (r.t > r.near && Math.abs(pc.t1 - (r.t - lap)) < 1e-9) out.t1 = r.t;
                if (r.t < r.near && Math.abs(pc.t0 - (r.t + lap)) < 1e-9) out.t0 = r.t;
              }
              return out;
            });
          sidesPieces[sideName] = pieces;
          const anyOpen = pieces.some((pc) => pc.open);
          // Where a road crosses, the sidewalk is not there: only what is left is drawn, and the walk's far edge is skirted only there.
          const walkPieces = anyOpen ? pieces.filter((pc) => !pc.open) : undefined;
          // The curb is full height, dropped to its lip at a driveway, or at a crossing road's lip (under the crossing road).
          const kinds = [
            { has: (pc: SidePiece) => !pc.dropped, top: curbHeight + lift },
            { has: (pc: SidePiece) => pc.dropped && !pc.open, top: DROPPED_CURB_M + lift },
            { has: (pc: SidePiece) => pc.open, top: crossingLip },
          ];
          // The crossing lip lies under a road: it is drawn as road, so no pale curb colour shows if it stands
          // above the crossing road's surface where the two roads' heights differ a little.
          for (const kind of kinds)
            if (kind.top < lift)
              strip(
                road,
                i,
                way,
                side * half,
                side * (half + CURB_W_M),
                kind.top,
                6,
                pieces.filter(kind.has),
              );
            else
              strip(
                curb,
                i,
                way,
                side * half,
                side * (half + CURB_W_M),
                kind.top,
                1,
                pieces.filter(kind.has),
              );
          strip(
            walk,
            i,
            way,
            side * (half + CURB_W_M),
            side * (half + CURB_W_M + w),
            curbHeight + lift,
            1.5,
            walkPieces,
          );
          // The curb's face: it stands above the road, with or without ground heights.
          for (const kind of kinds)
            if (kind.top < lift)
              // Across a crossing road the road's own edge steps down to the lip: it is road, so where the crossing road
              // lifts less it shows as asphalt, never as a pale curb-coloured sliver on the road.
              wall(road, i, way, side * half, kind.top, lift, false, lapped(pieces.filter(kind.has)));
            else wall(riser, i, way, side * half, lift, kind.top, true, pieces.filter(kind.has));
          // Where the curb drops and a sidewalk is still there, the walk's inner edge stands above it.
          wall(
            riser,
            i,
            way,
            side * (half + CURB_W_M),
            DROPPED_CURB_M + lift,
            curbHeight + lift,
            true,
            pieces.filter((pc) => pc.dropped && !pc.open),
          );
          // Where a crossing road has taken the sidewalk, the curb's outer edge ends at a face down to that road.
          wall(
            road,
            i,
            way,
            side * (half + CURB_W_M),
            -CROSSING_SINK_M,
            crossingLip,
            false,
            pieces.filter((pc) => pc.open),
            open ? ground : undefined,
          );
          // And both ends of the drop: the curb steps up across its width, so no hole shows as tall as the curb.
          pieces.forEach((pc, j) => {
            const [before, after] = [pieces[j - 1], pieces[j + 1]];
            if (pc.dropped) {
              const [o0, o1] = [side * half, side * (half + CURB_W_M)];
              const lip = pc.open ? crossingLip : DROPPED_CURB_M + lift;
              if (before && !before.dropped)
                cutFace(riser, i, way, pc, "t0", o0, o1, lip, curbHeight + lift, true);
              if (after && !after.dropped)
                cutFace(riser, i, way, pc, "t1", o0, o1, lip, curbHeight + lift, false);
            }
            if (pc.open) {
              // The sidewalk's cut ends: a face across its width from the ground up to its top, as a skirt reaches.
              const [o0, o1] = [side * (half + CURB_W_M), side * (half + CURB_W_M + w)];
              const low = -CROSSING_SINK_M;
              const top = curbHeight + lift;
              if (before && !before.open)
                cutFace(riser, i, way, pc, "t0", o0, o1, low, top, true, open ? ground : undefined);
              if (after && !after.open)
                cutFace(riser, i, way, pc, "t1", o0, o1, low, top, false, open ? ground : undefined);
            }
          });
          if (open)
            wall(
              riser,
              i,
              way,
              side * (half + CURB_W_M + w),
              curbHeight + lift - SKIRT_M,
              curbHeight + lift,
              false,
              walkPieces,
              ground,
            );
        }
        if (open) {
          for (const [side, w] of [
            [1, left],
            [-1, right],
          ] as const)
            if (!w) wall(riser, i, way, side * half, lift - SKIRT_M, lift, false, undefined, ground);
          for (const atEnd of [false, true]) {
            // The end that meets the street's next piece is no end: the two share one edge.
            if (atEnd ? way.joinedEnd : way.joinedStart) continue;
            const top = (off: number) => {
              const w = off > 0 ? left : right;
              if (!w || Math.abs(off) <= half) return lift;
              if (openAt(off, atEnd) && Math.abs(off) < half + CURB_W_M) return crossingLip;
              const dropped = !!endPieceAt(off, atEnd)?.dropped;
              return dropped && Math.abs(off) < half + CURB_W_M ? DROPPED_CURB_M + lift : curbHeight + lift;
            };
            const gone = (off: number) => Math.abs(off) > half + CURB_W_M && openAt(off, atEnd);
            // Where an oblique cut meets the end, across each side, what the end shows changes.
            const where = [left, right].flatMap((w, k) => {
              if (!w) return [];
              const sign = k ? -1 : 1;
              const all = sidesPieces[k ? "right" : "left"];
              const segment = atEnd ? (all.at(-1)?.segment ?? -1) : (all[0]?.segment ?? -1);
              return all
                .filter((pc) => pc.segment === segment && pc.open)
                .flatMap((pc) =>
                  skewBreaks(
                    way,
                    pc,
                    sign * half,
                    sign * (half + CURB_W_M + w),
                    [
                      { t: pc.t0, d: pc.d0 },
                      { t: pc.t1, d: pc.d1 },
                    ],
                    [atEnd ? 1 : 0],
                  ),
                );
            });
            cap(riser, i, way, atEnd, top, ground, gone, where);
          }
        }
        // A corner is drawn once: by the street that sorts first, or by this one when the first is not among this call's roads.
        for (const c of way.corners)
          if (c.a.key === key || (c.b.key === key && !callLifts.has(c.a.key)))
            drawCorner(
              road,
              walk,
              curb,
              i,
              c,
              [callLifts.get(c.a.key) ?? 0.01, callLifts.get(c.b.key) ?? 0.01],
              curbHeight,
              open ? ground : undefined,
            );
        if (spec.walkable)
          walkways.push({ id: f.properties._id, name: String(f.properties["road.name"] ?? ""), line });
      });
      // The strips are joined into their meshes only after the last road: the page may take a turn between roads.
      yield 1;
    }
    const group = new THREE.Group();
    group.name = "ribbon";
    const pickables: Built["pickables"] = [];
    const m = ctx.materials;
    const scaled = (name: string, fallback: string, tile: number) => {
      const base = m[name];
      if (!base) return new THREE.MeshLambertMaterial({ color: fallback });
      // The carried textures repeat every `w` engine units; the strip UVs above are in metres per tile.
      const mat = base.mat.clone() as THREE.MeshLambertMaterial;
      if (mat.map) {
        mat.map = mat.map.clone();
        mat.map.repeat.set(tile / (base.w * FOOT_M), tile / (base.h * FOOT_M));
        mat.map.needsUpdate = true;
        // This copy belongs to these roads alone, so a near street frees it when it leaves.
        mat.map.userData.owned = true;
      }
      return mat;
    };
    yield* meshOf(road, wearPaving(scaled("pave", "#5d5f61", 6), "road"), pickables, group, "road");
    yield* meshOf(walk, wearPaving(scaled("walk", "#c2bbae", 1.5), "sidewalk"), pickables, group, "sidewalk");
    yield* meshOf(
      curb,
      wearPaving(new THREE.MeshLambertMaterial({ color: "#b9b3a8", vertexColors: true }), "curb"),
      pickables,
      group,
      "curb",
    );
    return { object: group, pickables, features, walkways };
  },
});
