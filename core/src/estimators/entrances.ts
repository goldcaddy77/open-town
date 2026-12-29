// Front doors and the walks from them to the sidewalk. Both start as estimates from the footprint,
// the street and the homes inside, and both are plain fields (door positions, door style, walk
// paths): a measured or photographed value under the same key replaces the estimate with no code
// change, and a walk estimated after a door is replaced starts from the replacement. All
// coordinates here are local metres (east, north); the caller converts to and from longitude and
// latitude at the boundary. Generic: no street, town or numbering scheme is named.

type Pt = [number, number];

export interface DoorStyle {
  material: string;
  color: string;
  width_m: number;
  height_m: number;
}

export interface WalkStyle {
  material: string;
  color: string;
  width_m: number;
}

/** A road near the building, with the widths that put the sidewalk's edge. */
export interface NearRoad {
  line: Pt[];
  surface_width_m: number | null;
  /** Sidewalk widths left and right of the line's direction; null when the road records none. */
  sidewalk_left_m: number | null;
  sidewalk_right_m: number | null;
}

export interface Door {
  /** Index into the building's homes, or null for a building with one front door and no homes. */
  home: number | null;
  e: number;
  n: number;
  /** True bearing the door faces. */
  bearing_deg: number;
  /** Steps up to the door; 0 when the floor is at ground level. */
  steps: number;
  rise_m: number;
}

export interface Walk {
  home: number | null;
  path: Pt[];
  /** False when the path had to stop short of the sidewalk (no clear way). */
  reaches_sidewalk: boolean;
}

export interface EntranceInput {
  ring: Pt[];
  front_bearing_deg: number | null;
  /** Homes of the building, each with its share of the front when side by side. */
  homes: { span: [number, number] | null }[];
  /** How the homes sit, when known: homes side by side with no sides known own no door. */
  arrangement?: string | null;
  /** Footprints of the buildings around; never walked through. */
  others: Pt[][];
  roads: NearRoad[];
  /** Lots of the neighbours, when a source gives them; otherwise the neighbours' reach is inferred. */
  lots?: Pt[][] | null;
  /** Width of a walk, metres: it keeps half of that clear of every other building and lot. */
  walk_width_m?: number;
  /** Doors from another source; when set the estimate keeps them and only walks are estimated. */
  doors?: Door[] | null;
  /** Height of the ground floor above the ground, metres. */
  foundation_m: number;
  step_rise_m?: number;
  default_surface_m?: number;
}

const RAD = Math.PI / 180;
const MIN_DOOR_GAP_M = 1.8;
export const MIN_STEP_RISE_M = 0.1;
export const MAX_STEP_RISE_M = 0.22;
const closed = (r: Pt[]) =>
  r.length > 1 && r[0]![0] === r.at(-1)![0] && r[0]![1] === r.at(-1)![1] ? r : [...r, r[0]!];

export function pointInRing(p: Pt, ring: Pt[]): boolean {
  const r = closed(ring);
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i]!;
    const [xj, yj] = r[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function nearOnSegment(p: Pt, a: Pt, b: Pt): { pt: Pt; d: number; t: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  const pt: Pt = [a[0] + dx * t, a[1] + dy * t];
  return { pt, d: Math.hypot(p[0] - pt[0], p[1] - pt[1]), t };
}

export function distToRing(p: Pt, ring: Pt[]): number {
  const r = closed(ring);
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i + 1 < r.length; i++) best = Math.min(best, nearOnSegment(p, r[i]!, r[i + 1]!).d);
  return best;
}

export function nearOnLine(p: Pt, line: Pt[]): { pt: Pt; d: number; tangent: Pt } | null {
  let best: { pt: Pt; d: number; tangent: Pt } | null = null;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i]!;
    const b = line[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-6) continue;
    const s = nearOnSegment(p, a, b);
    if (!best || s.d < best.d) best = { ...s, tangent: [(b[0] - a[0]) / len, (b[1] - a[1]) / len] };
  }
  return best;
}

/**
 * Where a line along the front's run, at a given spot, meets the wall nearest the street, and the
 * bearing that wall faces (its outward normal, which may differ from the facing on a turned house).
 */
function wallPoint(ring: Pt[], f: Pt, u: Pt, c: number, minEdge: number): { p: Pt; bearing: number } | null {
  const r = closed(ring);
  let best: { p: Pt; edge: [Pt, Pt] } | null = null;
  let bestF = Number.NEGATIVE_INFINITY;
  for (let i = 0; i + 1 < r.length; i++) {
    const a = r[i]!;
    const b = r[i + 1]!;
    const ua = a[0] * u[0] + a[1] * u[1] - c;
    const ub = b[0] * u[0] + b[1] * u[1] - c;
    if (ua === ub || ua * ub > 0) continue;
    const t = ua / (ua - ub);
    const p: Pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const depth = p[0] * f[0] + p[1] * f[1];
    if (depth > bestF) {
      bestF = depth;
      best = { p, edge: [a, b] };
    }
  }
  if (!best) return null;
  const [a, b] = best.edge;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const facing = Math.atan2(f[0], f[1]) / RAD;
  if (len < minEdge) return { p: best.p, bearing: (facing + 360) % 360 };
  let nx = (b[1] - a[1]) / len;
  let ny = -(b[0] - a[0]) / len;
  if (nx * f[0] + ny * f[1] < 0) {
    nx = -nx;
    ny = -ny;
  }
  return { p: best.p, bearing: (Math.atan2(nx, ny) / RAD + 360) % 360 };
}

/** One door per home, on the wall facing the street, with the steps up from the ground. */
export function estimateDoors(input: EntranceInput): Door[] {
  if (input.front_bearing_deg === null || input.ring.length < 3) return [];
  const b = input.front_bearing_deg * RAD;
  const f: Pt = [Math.sin(b), Math.cos(b)];
  // The front's run, 90 degrees clockwise from the facing; the homes' shares are measured along it.
  const u: Pt = [Math.cos(b), -Math.sin(b)];
  const proj = input.ring.map(([e, n]) => e * u[0] + n * u[1]);
  const lo = Math.min(...proj);
  const hi = Math.max(...proj);
  const homesN = Math.max(1, input.homes.length);
  // Homes stacked behind one front can outnumber what the wall fits (a stoop is 1.6 m wide): then
  // they share the doors that fit, and a shared door belongs to no one home.
  const spanned = input.homes.some((h) => h.span);
  const k = spanned ? homesN : Math.min(homesN, Math.max(1, Math.floor((hi - lo) / MIN_DOOR_GAP_M)));
  const shared = k < homesN;
  // Side by side with no sides known (every span null): which door is which home is not known.
  const unknownSides = input.homes.length > 1 && !spanned && input.arrangement !== "stacked";
  const rise = Math.max(0, input.foundation_m);
  // A riser outside a walkable range (or not a number) would give no steps or hundreds: clamp it.
  const asked = Number.isFinite(input.step_rise_m) ? input.step_rise_m! : 0.18;
  const stepRise = Math.min(MAX_STEP_RISE_M, Math.max(MIN_STEP_RISE_M, asked));
  // A floor within a hand's breadth of the ground needs no step.
  const steps = rise >= 0.1 ? Math.ceil(rise / stepRise - 1e-9) : 0;
  const doors: Door[] = [];
  for (let i = 0; i < k; i++) {
    const span = spanned ? input.homes[i]?.span : null;
    const t = span ? (span[0] + span[1]) / 2 : (i + 0.5) / k;
    const wall = wallPoint(input.ring, f, u, lo + t * (hi - lo), 1);
    if (!wall) continue;
    doors.push({
      home: input.homes.length && !shared && !unknownSides ? i : null,
      e: round(wall.p[0]),
      n: round(wall.p[1]),
      bearing_deg: Math.round(wall.bearing * 10) / 10,
      steps,
      rise_m: steps ? round(rise) : 0,
    });
  }
  return doors;
}

const round = (x: number) => Math.round(x * 100) / 100;

/**
 * Window centres along the front's run, metres from its start, for a front with `count` evenly
 * spaced bays: a window is never put where a door is. A window that would overlap a door is moved
 * within its own bay to the nearest clear spot, and dropped when its bay has none.
 */
export function windowsClearOfDoors(
  ring: Pt[],
  frontBearingDeg: number,
  doors: { e: number; n: number }[],
  count: number,
  doorWidthM: number,
  windowWidthM = 0.9,
): { run_m: number; at_m: number[] } {
  const b = frontBearingDeg * RAD;
  const u: Pt = [Math.cos(b), -Math.sin(b)];
  const proj = ring.map(([e, n]) => e * u[0] + n * u[1]);
  const lo = Math.min(...proj);
  const run = Math.max(...proj) - lo;
  const at = doors.map((d) => d.e * u[0] + d.n * u[1] - lo);
  const clearance = (doorWidthM + windowWidthM) / 2 + 0.1;
  const clear = (x: number) => at.every((d) => Math.abs(x - d) >= clearance);
  const bay = count > 0 ? run / count : 0;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const centre = (i + 0.5) * bay;
    // How far the window may slide and still sit wholly inside its bay.
    const room = Math.max(0, bay / 2 - windowWidthM / 2 - 0.1);
    let best: number | null = null;
    for (let s = 0; s <= room + 1e-9; s += 0.05)
      for (const x of s === 0 ? [centre] : [centre - s, centre + s]) if (best === null && clear(x)) best = x;
    if (best !== null) out.push(round(best));
  }
  return { run_m: round(run), at_m: out };
}

/**
 * Walks from the doors to the sidewalk's edge. A walk is a straight run, shifted along the street
 * until it clears every other building and stays on its own side: inside the lot when one is given,
 * otherwise nearer to this building than to any neighbour beside it.
 */
export function estimateWalks(input: EntranceInput, doors: Door[]): Walk[] {
  const surface = input.default_surface_m ?? 7;
  const others = input.others;
  const lots = input.lots ?? [];
  const half = (input.walk_width_m ?? 1) / 2;
  const walks: Walk[] = [];
  for (const d of doors) {
    const facing = d.bearing_deg * RAD;
    const f: Pt = [Math.sin(facing), Math.cos(facing)];
    const reach = d.steps ? d.steps * 0.28 + 0.1 : 0.4;
    const start: Pt = [d.e + f[0] * reach, d.n + f[1] * reach];
    // The road whose line passes nearest the base of the stoop.
    let road: NearRoad | null = null;
    let near: ReturnType<typeof nearOnLine> = null;
    for (const r of input.roads) {
      const n = nearOnLine(start, r.line);
      if (n && (!near || n.d < near.d)) {
        road = r;
        near = n;
      }
    }
    const door: Pt = [d.e, d.n];
    if (!road || !near) {
      walks.push({ home: d.home, path: [door, start], reaches_sidewalk: false });
      continue;
    }
    // The sidewalk on the house's side of the road: a recorded road without one has none.
    const onLeft = near.tangent[0] * (start[1] - near.pt[1]) - near.tangent[1] * (start[0] - near.pt[0]) > 0;
    const recorded = onLeft ? road.sidewalk_left_m : road.sidewalk_right_m;
    // The road recipe draws no sidewalk where none is recorded, so the walk does not reach for one.
    const edge = (road.surface_width_m ?? surface) / 2 + (recorded ?? 0);
    // The neighbours that could own the ground beside this walk: any not wholly beyond the street.
    const frontLimit = Math.max(start[0] * f[0] + start[1] * f[1], near.pt[0] * f[0] + near.pt[1] * f[1]);
    const beside = others.filter((o) => o.some((p) => p[0] * f[0] + p[1] * f[1] <= frontLimit));
    const clear = (p: Pt, fromStart: boolean): boolean => {
      // The whole strip stays clear: half its width, and a hand's breadth more.
      if (others.some((o) => pointInRing(p, o) || distToRing(p, o) < half + 0.1)) return false;
      if (!fromStart && pointInRing(p, input.ring)) return false;
      // A neighbour's lot is never entered; the public strip between a lot and the sidewalk is open.
      if (lots.length) return !lots.some((l) => pointInRing(p, l) || distToRing(p, l) < half + 0.05);
      const own = distToRing(p, input.ring);
      return beside.every((o) => own <= distToRing(p, o));
    };
    const valid = (a: Pt, b: Pt): number => {
      // How far along a to b stays clear, as a share of the run.
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const n = Math.max(1, Math.ceil(len / 0.25));
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        if (!clear([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], t * len < 0.5))
          return i === 0 ? 0 : (i - 1) / n;
      }
      return 1;
    };
    // The sidewalk edge on the house's side of the road, shifted along the street.
    const away: Pt =
      near.d > 1e-6 ? [(start[0] - near.pt[0]) / near.d, (start[1] - near.pt[1]) / near.d] : [-f[0], -f[1]];
    const targetAt = (shift: number): Pt => [
      near!.pt[0] + near!.tangent[0] * shift + away[0] * edge,
      near!.pt[1] + near!.tangent[1] * shift + away[1] * edge,
    ];
    let best: { path: Pt[]; share: number; reaches: boolean } | null = null;
    if (near.d <= edge) {
      // The door is already on the sidewalk's side of its edge: the stoop is the whole walk.
      // The stub from the door to the bottom of the stoop keeps its width clear too, not only its end.
      const ok = valid(door, start) >= 1;
      best = { path: ok ? [door, start] : [door], share: 1, reaches: ok };
    } else {
      for (const shift of [0, 1.5, -1.5, 3, -3, 4.5, -4.5, 6, -6]) {
        const target = targetAt(shift);
        const share = valid(start, target);
        if (share >= 1) {
          best = { path: [door, start, target], share, reaches: true };
          break;
        }
        // Keep the longest clear run in case no way is clear.
        if (!best || share > best.share) {
          const cut: Pt = [
            start[0] + (target[0] - start[0]) * share,
            start[1] + (target[1] - start[1]) * share,
          ];
          best = { path: share > 0 ? [door, start, cut] : [door], share, reaches: false };
        }
      }
    }
    walks.push({
      home: d.home,
      path: best!.path.map(([e, n]) => [round(e), round(n)] as Pt),
      reaches_sidewalk: best!.reaches,
    });
  }
  return walks;
}
