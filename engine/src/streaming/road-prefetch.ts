// The street ahead of a bike or a car. The tile library's `LoadRegionPlugin` loads whatever lies inside the regions
// it is given (spheres, rays, boxes), but it knows nothing of roads: a ray keeps going straight past a turn, and a
// stop or a street turned away from means nothing to it. This file works out where a rider can be within the next
// `LOOK_AHEAD_S` seconds along the road graph, turns and stops included, and hands the library one sphere for each
// stretch of that reach. The library still decides what to fetch, queues it and holds the bytes.
//
// Walking has no look-ahead: `lookAheadFor("walk")` is zero seconds and the reach is empty, so nothing extra is
// asked for. The viewer calls this for a rider who has said where they are (`map.lookAhead`); collision does not read
// `collisionFootprints` yet.
import { LoadRegionPlugin, SphereRegion } from "3d-tiles-renderer/plugins";
import * as THREE from "three";

/** A point on the map: metres east, metres north. */
export type MapPoint = readonly [number, number];

/** How far ahead a bike or a car looks, seconds. */
export const LOOK_AHEAD_S = 20;
/** The time a stop (a signal or a sign) is assumed to cost, seconds. */
export const STOP_DWELL_S = 4;
/** The gap between the points the reach is sampled at, metres. */
export const SAMPLE_GAP_M = 20;
/** How far from a road's node a stop point still belongs to it, metres. */
const STOP_SNAP_M = 6;
/** Road ends within this far of each other are one node, metres. */
const NODE_SNAP_M = 0.5;
/** Below this speed the rider is taken to be standing, and the reach goes both ways, metres a second. */
export const STANDING_MPS = 0.5;
/** The slowest a way of moving is looked ahead at, so a rider stopped at a light still has a street ahead, metres a second. */
export const MIN_REACH_MPS: Record<"bike" | "drive", number> = { bike: 4, drive: 8 };
/** Edges this much farther than the nearest still count as under the rider, so a junction offers every street, metres. */
const JUNCTION_SLACK_M = 3;
/** Samples in the same grid cell of this size are one, metres. */
const DEDUPE_M = 10;

export type Mode = "walk" | "bike" | "drive";

/** Seconds of look-ahead for a way of moving: none when walking. */
export const lookAheadFor = (mode: Mode): number => (mode === "walk" ? 0 : LOOK_AHEAD_S);

interface Node {
  at: MapPoint;
  /** Neighbour node ids. */
  next: number[];
  stop: boolean;
}

export class RoadGraph {
  readonly nodes: Node[] = [];
  private byKey = new Map<string, number>();

  /** `lines` are road centre lines; a node is made at every vertex, and lines that share a vertex cross there. */
  constructor(lines: readonly (readonly MapPoint[])[], stops: readonly MapPoint[] = []) {
    for (const line of lines) {
      let prev = -1;
      for (const p of line) {
        const id = this.nodeAt(p);
        if (prev >= 0 && prev !== id) {
          this.link(prev, id);
          this.link(id, prev);
        }
        prev = id;
      }
    }
    for (const s of stops) {
      const id = this.nearestNode(s, STOP_SNAP_M);
      if (id >= 0) {
        const node = this.nodes[id];
        if (node) node.stop = true;
      }
    }
  }

  private nodeAt(p: MapPoint): number {
    const key = `${Math.round(p[0] / NODE_SNAP_M)}_${Math.round(p[1] / NODE_SNAP_M)}`;
    let id = this.byKey.get(key);
    if (id === undefined) {
      id = this.nodes.length;
      this.nodes.push({ at: p, next: [], stop: false });
      this.byKey.set(key, id);
    }
    return id;
  }

  private link(a: number, b: number): void {
    const next = this.nodes[a]?.next;
    if (next && !next.includes(b)) next.push(b);
  }

  nearestNode(p: MapPoint, within = Number.POSITIVE_INFINITY): number {
    let best = -1;
    let bestD = within;
    this.nodes.forEach((n, i) => {
      const d = Math.hypot(n.at[0] - p[0], n.at[1] - p[1]);
      if (d <= bestD) [best, bestD] = [i, d];
    });
    return best;
  }

  /** The edge nearest a point, as its two node ids and how far along it the point falls (0 to 1). */
  nearestEdge(p: MapPoint): { a: number; b: number; t: number } | null {
    return this.nearestEdges(p, 0)[0] ?? null;
  }

  /** The edges within `slackM` of as near as the nearest is, nearest first. */
  nearestEdges(p: MapPoint, slackM: number): { a: number; b: number; t: number }[] {
    const found: { a: number; b: number; t: number; d: number }[] = [];
    let nearest = Number.POSITIVE_INFINITY;
    this.nodes.forEach((na, a) => {
      for (const b of na.next) {
        if (b < a) continue;
        const nb = this.nodes[b];
        if (!nb) continue;
        const [ux, uy] = [nb.at[0] - na.at[0], nb.at[1] - na.at[1]];
        const t = Math.min(
          1,
          Math.max(0, ((p[0] - na.at[0]) * ux + (p[1] - na.at[1]) * uy) / (ux * ux + uy * uy || 1)),
        );
        const d = Math.hypot(na.at[0] + t * ux - p[0], na.at[1] + t * uy - p[1]);
        // Only edges that could still be within the slack of the nearest are kept.
        if (d > nearest + slackM) continue;
        if (d < nearest) nearest = d;
        found.push({ a, b, t, d });
      }
    });
    return found
      .filter((e) => e.d <= nearest + slackM)
      .sort((x, y) => x.d - y.d)
      .map(({ a, b, t }) => ({ a, b, t }));
  }
}

export interface ReachOptions {
  /** Seconds to look ahead; default `LOOK_AHEAD_S`. */
  horizonS?: number;
  stopDwellS?: number;
  sampleGapM?: number;
}

/**
 * Every point the rider can reach within the look-ahead, sampled along the roads. It starts on the nearest road and
 * goes the way the heading points (both ways when standing), branches at every junction, pays `stopDwellS` at a stop,
 * never turns back on itself, and ends at a dead end. A street behind the rider, or one turned away from, is not in it:
 * call again with the new heading and it is gone.
 */
export function reachAhead(
  graph: RoadGraph,
  at: MapPoint,
  heading: MapPoint | undefined,
  speedMps: number,
  o: ReachOptions = {},
): MapPoint[] {
  const horizon = o.horizonS ?? LOOK_AHEAD_S;
  const dwell = o.stopDwellS ?? STOP_DWELL_S;
  const gap = o.sampleGapM ?? SAMPLE_GAP_M;
  const edges = graph.nearestEdges(at, JUNCTION_SLACK_M);
  if (edges.length === 0 || horizon <= 0 || speedMps <= 0) return [];
  const out: MapPoint[] = [];
  const seen = new Set<string>();
  const push = (p: MapPoint): void => {
    const k = `${Math.round(p[0] / DEDUPE_M)}_${Math.round(p[1] / DEDUPE_M)}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(p);
  };
  // The best time left on arriving at a node from another: a road reached sooner is walked once.
  const best = new Map<string, number>();
  const walk = (from: MapPoint, fromId: number, toId: number, left: number): void => {
    const to = graph.nodes[toId];
    if (!to) return;
    const len = Math.hypot(to.at[0] - from[0], to.at[1] - from[1]);
    const t = len / speedMps;
    const n = len > 0 ? Math.floor(Math.min(len, left * speedMps) / gap) : 0;
    for (let i = 1; i <= n; i++) {
      const f = (i * gap) / len;
      push([from[0] + f * (to.at[0] - from[0]), from[1] + f * (to.at[1] - from[1])]);
    }
    if (t >= left) {
      const f = Math.min(1, (left * speedMps) / len);
      push([from[0] + f * (to.at[0] - from[0]), from[1] + f * (to.at[1] - from[1])]);
      return;
    }
    push(to.at);
    const after = left - t - (to.stop ? dwell : 0);
    if (after <= 0) return;
    const key = `${fromId}>${toId}`;
    if ((best.get(key) ?? -1) >= after) return;
    best.set(key, after);
    for (const nx of to.next) if (nx !== fromId) walk(to.at, toId, nx, after);
  };
  for (const edge of edges) {
    const A = graph.nodes[edge.a]?.at;
    const B = graph.nodes[edge.b]?.at;
    if (!A || !B) continue;
    const here: MapPoint = [A[0] + edge.t * (B[0] - A[0]), A[1] + edge.t * (B[1] - A[1])];
    push(here);
    const [ux, uy] = [B[0] - A[0], B[1] - A[1]];
    const along = heading ? ux * heading[0] + uy * heading[1] : 0;
    const standing = !heading || speedMps < STANDING_MPS || Math.abs(along) < 1e-6;
    if (standing || along > 0) walk(here, edge.a, edge.b, horizon);
    if (standing || along < 0) walk(here, edge.b, edge.a, horizon);
  }
  return out;
}

/**
 * Spheres for the library: one at each sample, wide enough to overlap the next. The tiles they touch are the ones to
 * have ready. They are in the tile set's own frame (east, north, height above sea level), which is the frame the library
 * tests a tile's box in: the engine turns only the tiles' group into the scene's frame. `heightM` is the height the
 * spheres are centred at, above sea level.
 */
export function regionsOf(
  samples: readonly MapPoint[],
  radiusM: number,
  heightM: number,
  errorTarget = 4,
): SphereRegion[] {
  return samples.map(
    (p) =>
      new SphereRegion({
        errorTarget,
        sphere: new THREE.Sphere(new THREE.Vector3(p[0], p[1], heightM), radiusM),
      }),
  );
}

/**
 * Keeps the library's regions equal to the reach of the moment. Each call drops the spheres of the last reach and adds
 * the new ones, so a street the rider turned away from stops being asked for, and the library lets its tiles go.
 */
export class RoadLookAhead {
  readonly plugin = new LoadRegionPlugin();
  private active: SphereRegion[] = [];
  /** The spheres now given to the library. */
  get regions(): readonly SphereRegion[] {
    return this.active;
  }
  constructor(
    /** The roads the reach runs along: replaced when more of the town's outlines have come in. */
    public graph: RoadGraph,
    private radiusM: number,
  ) {}

  /** The reach for this moment, and the spheres now in the library's plugin. Walking clears them. */
  update(
    mode: Mode,
    at: MapPoint,
    heading: MapPoint | undefined,
    speedMps: number,
    heightM: number,
  ): MapPoint[] {
    for (const r of this.active) this.plugin.removeRegion(r);
    // A rider at a stop still looks ahead at the slowest pace of the way of moving.
    const pace = mode === "walk" ? speedMps : Math.max(speedMps, MIN_REACH_MPS[mode]);
    const reach = reachAhead(this.graph, at, speedMps < STANDING_MPS ? undefined : heading, pace, {
      horizonS: lookAheadFor(mode),
    });
    this.active = regionsOf(reach, this.radiusM, heightM);
    for (const r of this.active) this.plugin.addRegion(r);
    return reach;
  }
}

/** One square's building footprints at each level of detail; a level not loaded yet is absent. */
export interface ChunkBuildings<F> {
  lod0?: readonly F[];
  lod1?: readonly F[];
}

/**
 * The footprints collision uses: each square's own (level 0), or its level 1 outline while level 0 is not there yet,
 * so a fast rider never rides through a house that has not finished loading.
 */
export function collisionFootprints<F>(chunks: Iterable<ChunkBuildings<F>>): F[] {
  const out: F[] = [];
  for (const c of chunks) out.push(...(c.lod0 ?? c.lod1 ?? []));
  return out;
}
