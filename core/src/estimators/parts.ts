// Guessed parts for homes nobody has described: a window per bay per storey on each exposed side that no
// other source marks as described, and the one door on the front. Pure: boxes in, one estimator claim out.
// Each home is estimated on its own, from its own box and its own exposed sides; nothing is copied or mirrored
// from a neighbour. Every part is written as an `estimated` claim, so a tap on it says so.
import { type HomeFrame, mergePatches, mirrorSide, SIDES, type Side } from "@opentown/contracts";
import { type BuildingFrame, cornerUs, fitsWall, wallAt } from "../compose/frame";
import { normalizeEntry, type PartsClaimIn, rung, type Tier } from "../compose/merge";
import { type Candidate, pick } from "../resolve/pick";
import { barsOf, type WindowLook, wallWindows } from "./window-rules";

/**
 * Bars the sashes of one home may draw in all, each two triangles on every device. A home of up to
 * `FEW_WINDOWS` windows gets `SASH_BARS_MAX`; every window past that takes `BARS_PER_EXTRA_WINDOW` off, because
 * a big house already spends most of the phone limit on its walls and windows.
 */
const SASH_BARS_MAX = 60;
const FEW_WINDOWS = 27;
const BARS_PER_EXTRA_WINDOW = 3;
/** The sashes a home falls back to, heaviest first, when the one its period gives draws too many bars. */
const LIGHTER_SASHES: readonly (string | undefined)[] = ["1/1", undefined];
/** The narrowest unit of a paired window, metres. */
const MIN_UNIT_W_M = 0.5;

export interface PartsInput {
  /** Home ids, in the order of the `homes` value. */
  ids: readonly string[];
  frames: Readonly<Record<string, HomeFrame>>;
  /** The building box in metres. */
  width_m: number;
  depth_m: number;
  storeys: number;
  storey_m: number;
  /** Wall height above the first floor, when known: windows stay under it. */
  above_floor_m?: number;
  bay_m: number;
  /** What the window rules read (age, style, key); without it every window is the plain one. */
  look?: WindowLook;
  door: { width_m: number; height_m: number };
  /** Sides another source marks as described, per home id. */
  described: ReadonlyMap<string, ReadonlySet<Side>>;
  /**
   * The real footprint, framed as the engine frames it. With it, a part the engine would refuse (across a corner
   * or jog) slides along its side to the nearest straight stretch that holds it; without it, boxes only.
   */
  footprint?: BuildingFrame;
  /** Filled with the id of each home whose front door fits nowhere on its wall (so it gets no steps either). */
  doorless?: Set<string>;
  /** What `describedSides` saw besides the sides: the decks, and the sides that have a described door. */
  seen?: SeenParts;
}

/** A deck another source gives, in its own claim's space. */
export interface SeenDeck {
  side: Side;
  u: number;
  w: number;
  /** Floor height above the home's first floor, metres. */
  v: number;
  /** The `u` is in the building frame (a whole-building entry), not the home's box. */
  building: boolean;
}

export interface SeenParts {
  decks: Map<string, SeenDeck[]>;
  /** Sides with a described door, per home id. */
  doors: Map<string, Set<Side>>;
}

/** Parts that say nothing about where windows are: they leave their side's estimated windows in place. */
const SILENT_ON_WINDOWS: ReadonlySet<string> = new Set([
  "deck",
  "garage_door",
  "dormer",
  "cross_gable",
  "chimney",
  "solar",
]);
/** A deck this high above the ground (floor, metres) has a door onto it, where the wall has none. */
const RAISED_DECK_M = 0.4;

const round = (n: number) => Math.round(n * 1000) / 1000;
const SILL_M = 0.9;
const WINDOW_H_M = 1.3;
const MIN_WINDOW_H_M = 0.8;
const DOOR_CLEAR_M = 0.1;
/** The least distance between two front doors, as `entrances` keeps it. */
const MIN_DOOR_GAP_M = 1.8;
/** Steps a part is tried at along its side, and the margin kept from a corner it is set against. */
const SLIDE_STEP_M = 0.05;
const CORNER_MARGIN_M = 0.05;
/**
 * A part keeps this much clear of a corner at every spot, the first it asks for included. Slightly under
 * CORNER_MARGIN_M so a spot set exactly CORNER_MARGIN_M off a corner passes; far more than the rounding the
 * published outline and bearing go through, so the page agrees with the estimator.
 */
const KEEP_CLEAR_M = CORNER_MARGIN_M * 0.9;
/** A window that cannot keep its width tries these shares of it, and is left out under the least width. */
const NARROW = [1, 0.85, 0.7, 0.55] as const;
const MIN_WINDOW_W_M = 0.45;
const WINDOW_GAP_M = 0.1;

/** A patch and the rung of the claim it came from. */
interface Ranked {
  v: unknown;
  rung: number;
}

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * The sides each home has another source for: a `side` marker, or any part on that side (a home's own, the
 * whole building's `*`, or a plan the home points at, which the caller passes in as that home's claims). A
 * part with no marker still means someone looked there, and a guess beside it would only overlap it. A part
 * written for the whole building belongs to the home whose box holds its middle (every home when it has no `u`).
 * A deck, garage door, dormer, cross gable, chimney or solar panel says nothing about the windows of its wall, so
 * it does not mark its side. `seen`, when given, is filled with the decks and the sides that have a door.
 */
export function describedSides(
  claims: readonly Pick<PartsClaimIn, "value">[],
  ids: readonly string[],
  planClaims: Readonly<Record<string, readonly Pick<PartsClaimIn, "value">[]>> = {},
  frames: Readonly<Record<string, HomeFrame>> = {},
  width_m = 0,
  /** Homes drawn as the mirror image of their plan: the plan's left is their right. */
  mirrored: Readonly<Record<string, boolean>> = {},
  seen?: SeenParts,
): Map<string, Set<Side>> {
  const out = new Map<string, Set<Side>>(ids.map((id) => [id, new Set<Side>()]));
  const mark = (home: string, v: unknown, building = false, planned = false) => {
    if (!isMap(v) || typeof v.kind !== "string" || v.kind === "finish") return;
    if (v.kind === "side" && v.described === false) return;
    if (!(SIDES as readonly unknown[]).includes(v.side)) return;
    const side = v.side as Side;
    if (seen && v.kind === "door") {
      const l = seen.doors.get(home) ?? new Set<Side>();
      seen.doors.set(home, l.add(side));
    }
    if (seen && v.kind === "deck" && typeof v.u === "number" && typeof v.w === "number") {
      // A deck from a mirrored plan would need its `u` mirrored too: it is left out, so no door is guessed for it.
      if (!(planned && mirrored[home] === true)) {
        const l = seen.decks.get(home) ?? [];
        seen.decks.set(home, l);
        l.push({ side, u: v.u, w: v.w, v: typeof v.v === "number" ? v.v : 0, building });
      }
    }
    if (SILENT_ON_WINDOWS.has(v.kind)) return;
    out.get(home)?.add(side);
  };
  const owners = (v: unknown): readonly string[] => {
    if (!isMap(v) || typeof v.u !== "number") return ids;
    const mid = v.u + (typeof v.w === "number" ? v.w / 2 : 0);
    const hit = ids.filter((id) => {
      const f = frames[id];
      if (!f) return false;
      const { u0, len } = span(f, v.side === "back" ? "back" : "front", width_m, 0);
      return mid >= u0 && mid <= u0 + len;
    });
    return v.side === "front" || v.side === "back" ? hit : ids;
  };
  // Per entry key, the claim that wins it: an entry another source removed with `null` describes nothing.
  const ranked = (
    list: readonly Pick<PartsClaimIn, "value">[],
    origin: "own" | "plan",
  ): Map<string, Ranked[]> => {
    const by = new Map<string, Candidate[]>();
    const caps = new Map<string, Tier>();
    list.forEach((c, i) => {
      const full = c as Partial<PartsClaimIn>;
      if (full.cap !== undefined) caps.set(full.id ?? `c${i}`, full.cap);
      for (const [k, v] of Object.entries(c.value)) {
        const l = by.get(k) ?? [];
        by.set(k, l);
        l.push({
          id: full.id ?? `c${i}`,
          value: v,
          method: full.method ?? "estimated",
          confidence: full.confidence ?? "low",
          precedence: full.precedence ?? 0,
          as_of: full.as_of ?? null,
          source_key: full.source_key ?? null,
        });
      }
    });
    // Strongest first. An `{ agrees }` claim only confirms a plan part and adds nothing to merge.
    const order = (l: Candidate[]): Ranked[] => {
      const rest = [...l];
      const out: Ranked[] = [];
      while (rest.length) {
        const w = pick(rest)!;
        if (!(isMap(w.value) && "agrees" in w.value))
          out.push({
            v: w.value,
            rung: rung({
              method: w.method,
              origin,
              ...(caps.get(w.id) !== undefined ? { cap: caps.get(w.id)! } : {}),
            }),
          });
        rest.splice(
          rest.findIndex((c) => c.id === w.id),
          1,
        );
      }
      return out;
    };
    return new Map([...by].map(([k, l]) => [k, order(l)] as const));
  };
  // Folded field by field like `form.parts`: a patch that does not repeat `side` or `u` still leaves the entry
  // described by the patch beneath it. A winning `null` removes the entry.
  const fold = (patches: unknown[], key: string): unknown => {
    if (!patches.length || patches[0] === null) return null;
    // The entry's key is its id, and a placement-only patch takes the kind another patch gives.
    const norm = normalizeEntry(patches as never, key.slice(key.lastIndexOf("/") + 1));
    return norm ? mergePatches(norm).part : null;
  };
  const ownPatches = ranked(claims, "own");
  const own = new Map(
    [...ownPatches].map(
      ([k, p]) =>
        [
          k,
          fold(
            p.map((x) => x.v),
            k,
          ),
        ] as const,
    ),
  );
  const plannedBy = Object.entries(planClaims).map(([home, list]) => [home, ranked(list, "plan")] as const);
  // An entry a plan also claims is decided below, by rung, with the own patches in the ranking.
  const handled = new Set(plannedBy.flatMap(([home, m]) => [...m.keys()].map((k) => `${home}/${k}`)));
  for (const [k, v] of own) {
    const i = k.indexOf("/");
    if (i < 0 || handled.has(k)) continue;
    const home = k.slice(0, i);
    for (const id of home === "*" ? owners(v) : [home]) mark(id, v, home === "*");
  }
  for (const [home, plannedMap] of plannedBy)
    for (const [k, planned] of plannedMap) {
      // Own and plan patches are ranked by rung, as `mergeParts` ranks them: a weak own guess does not
      // outrank a confirmed plan patch. Only a removed entry, or a side marked not described, that holds
      // its rung takes the plan's part out of the count.
      const mine = ownPatches.get(`${home}/${k}`) ?? [];
      // Own patches are already in the home's space: only the plan's patches turn with a mirrored copy.
      const base: Ranked[] =
        mirrored[home] === true
          ? planned.map((q) =>
              isMap(q.v) && (SIDES as readonly unknown[]).includes(q.v.side)
                ? { ...q, v: { ...q.v, side: mirrorSide(q.v.side as Side) } }
                : q,
            )
          : planned;
      // Own rungs are odd and plan rungs even, so the stable sort keeps each origin's order.
      const all = [...mine, ...base].sort((a, b) => a.rung - b.rung).map((x) => x.v);
      const v = fold(all, k);
      if (all[0] === null || (isMap(v) && v.kind === "side" && v.described === false)) continue;
      mark(home, v, false, true);
    }
  return out;
}

/**
 * A home's length along one side, in the home's own box: `u` runs from 0 at the side's left end as seen from
 * outside. `composeBuilding` moves front and back parts into the building frame; this never does.
 */
const lengthOf = (f: HomeFrame, side: Side, D: number): number =>
  side === "front" || side === "back" ? f.width_m : D;

/** A home's span along one side of the building frame, for matching whole-building entries to a home. */
function span(f: HomeFrame, side: Side, W: number, D: number): { u0: number; len: number } {
  if (side === "front") return { u0: f.u0_m, len: f.width_m };
  if (side === "back") return { u0: W - f.u0_m - f.width_m, len: f.width_m };
  return { u0: 0, len: D };
}

/**
 * Estimated parts as one claim (entries keyed `<home>/<part id>`, in each home's own box), or none when every
 * side is described.
 */
export function estimateParts(input: PartsInput): PartsClaimIn[] {
  // Only whole storeys have a wall under the eave: a half storey sits in the roof and gets no window row.
  let storeys = Math.max(1, Math.floor(input.storeys));
  // Each storey keeps room for a sill and a window of a sensible height under the eave.
  if (input.above_floor_m !== undefined && input.above_floor_m > 0)
    storeys = Math.min(
      storeys,
      Math.max(1, Math.floor(input.above_floor_m / (SILL_M + MIN_WINDOW_H_M + 0.2))),
    );
  const storey_m =
    input.above_floor_m !== undefined
      ? Math.max(0, Math.min(input.storey_m, input.above_floor_m / storeys))
      : input.storey_m;
  const value: Record<string, unknown> = {};
  // Homes sharing one box are stacked: each takes its share of the storeys, and each has its own ground door.
  const sameBox = (a: HomeFrame, b: HomeFrame) =>
    Math.abs(a.u0_m - b.u0_m) < 0.01 && Math.abs(a.width_m - b.width_m) < 0.01;
  const stack = (f: HomeFrame) => input.ids.filter((o) => input.frames[o] && sameBox(input.frames[o]!, f));
  const fp = input.footprint;
  const offsetOf = (f: HomeFrame, side: Side) =>
    side === "front" ? f.u0_m : side === "back" ? input.width_m - f.u0_m - f.width_m : 0;
  /** Whether the engine takes a part of width `w` at `u` (in the home's box) on `side`. */
  const holds = (f: HomeFrame, side: Side, len: number, u: number, w: number) => {
    if (!fp) return true;
    // Judged on the interval the claim will carry: rounding may move an end onto a jog.
    const ru = round(u);
    const rw = round(w);
    if (ru < -1e-9 || ru + rw > len + 1e-9) return false;
    const o = offsetOf(f, side);
    // The wall must also be one straight wall a margin past both ends: a part flush to a corner passes on the
    // exact outline and fails on the rounded one.
    if (!fitsWall(fp, side, ru + o - KEEP_CLEAR_M, ru + rw + o + KEEP_CLEAR_M)) return false;
    if (side === "left" || side === "right") {
      // As the engine's `ownsPoint`: the wall must lie in this home's share of the front axis.
      const hit = wallAt(fp, side, ru + rw / 2);
      if (!hit) return false;
      const x = hit.p[0] - hit.normal[0] * 0.05;
      const y = hit.p[1] - hit.normal[1] * 0.05;
      const fu = fp.amax - (x * fp.a[0] + y * fp.a[1]);
      if (fu < f.u0_m - 0.01 || fu > f.u0_m + f.width_m + 0.01) return false;
    }
    return true;
  };
  /**
   * Where a part of width `w` goes: `want` when the wall holds it there and `ok` agrees, else the nearest spot
   * (set against a corner, or on a step along the side) where both do; null when there is none.
   */
  const fit = (
    f: HomeFrame,
    side: Side,
    len: number,
    want: number,
    w: number,
    ok: (u: number, w: number) => boolean,
  ): number | null => {
    if (holds(f, side, len, want, w) && ok(want, w)) return want;
    w = round(w);
    const o = offsetOf(f, side);
    const raw = [0, len - w];
    for (let u = 0; u <= len - w; u += SLIDE_STEP_M) raw.push(u);
    // Without a footprint the wall is one straight stretch: only the steps along it are tried.
    const corners = fp ? cornerUs(fp, side).map((x) => x - o) : [];
    for (const c of corners) raw.push(c + CORNER_MARGIN_M, c - w - CORNER_MARGIN_M);
    // Any straight stretch wide enough for the part is tried, at its middle.
    const stops = [0, len, ...corners.map((x) => Math.min(len, Math.max(0, x)))].sort((a, b) => a - b);
    for (let i = 1; i < stops.length; i++)
      if (stops[i]! - stops[i - 1]! >= w) raw.push((stops[i]! + stops[i - 1]! - w) / 2);
    const cands = [...new Set(raw.map(round).filter((u) => u >= 0 && u <= len - w + 1e-9))].sort(
      (a, b) => Math.abs(a - want) - Math.abs(b - want) || a - b,
    );
    return cands.find((u) => holds(f, side, len, u, w) && ok(u, w)) ?? null;
  };
  // Each home's front door in its own box, so every window of a stack can keep clear of all of them.
  const doors = new Map<string, [number, number]>();
  const doorsOf = new Map<string, [number, number][]>();
  for (const home of input.ids) {
    const f = input.frames[home];
    if (!f || input.described.get(home)?.has("front") || !f.exposed.includes("front")) continue;
    const group = stack(f);
    const rank = group.indexOf(home);
    // A narrow front holds only so many doors a gap apart; the other homes of the stack get no door here.
    const k = Math.min(group.length, Math.max(1, Math.floor(f.width_m / MIN_DOOR_GAP_M)));
    if (rank >= k) continue;
    const w = Math.min(input.door.width_m, f.width_m);
    // Along the street axis the entrance estimator runs right to left, so the first home takes the right slot.
    const want = Math.max(0, Math.min(f.width_m - w, (f.width_m * (k - 1 - rank + 0.5)) / k - w / 2));
    // Doors of one stack keep their gap from each other wherever they slide to.
    const others = group.flatMap((o) => (doors.has(o) ? [doors.get(o)!] : []));
    const apart = (u: number, ww: number) =>
      others.every(
        (d) => Math.abs(u + ww / 2 - (d[0] + d[1]) / 2) >= Math.min(MIN_DOOR_GAP_M, f.width_m) - 1e-9,
      );
    const u = fit(f, "front", f.width_m, want, w, apart);
    if (u !== null) doors.set(home, [u, u + w]);
    else input.doorless?.add(home);
  }
  for (const home of input.ids) {
    const f = input.frames[home];
    if (!f) continue;
    doorsOf.set(
      home,
      stack(f).flatMap((o) => (doors.has(o) ? [doors.get(o)!] : [])),
    );
  }
  // A deck raised off the ground has a door onto it where the wall has none described; the windows keep clear.
  // A whole-building deck gets one door for its stack, from the home whose storeys hold its floor; every home of
  // a stack keeps clear of all the doors made.
  type DeckDoor = { side: Side; u0: number; u1: number; v: number; id: string; own: string; entry: unknown };
  const storeyRange = (group: readonly string[], rank: number): [number, number] => [
    Math.floor((rank * storeys) / group.length),
    Math.floor(((rank + 1) * storeys) / group.length),
  ];
  const madeDeckDoors = new Map<string, DeckDoor[]>();
  for (const home of input.ids) {
    const f = input.frames[home];
    if (!f) continue;
    const list: DeckDoor[] = [];
    madeDeckDoors.set(home, list);
    const doorSides = input.seen?.doors.get(home);
    (input.seen?.decks.get(home) ?? []).forEach((deck, k) => {
      const side = deck.side;
      // The front has its own estimated door, and a front deck is its entry. A described wall keeps what it has.
      if (side === "front" || !f.exposed.includes(side) || input.described.get(home)?.has(side)) return;
      if (doorSides?.has(side)) return;
      if (deck.building) {
        const group = stack(f);
        const s =
          storey_m > 0 ? Math.max(0, Math.min(storeys - 1, Math.floor((deck.v + 0.5) / storey_m))) : 0;
        const found = group.findIndex((_, r) => {
          const [a, b] = storeyRange(group, r);
          return s >= a && s < b;
        });
        if (group[found >= 0 ? found : 0] !== home) return;
      }
      if (f.first_floor_m + deck.v < RAISED_DECK_M - 1e-9) return;
      const len = lengthOf(f, side, input.depth_m);
      const at = deck.building && side === "back" ? span(f, side, input.width_m, 0).u0 : 0;
      const w = Math.min(input.door.width_m, deck.w);
      const want = Math.max(0, Math.min(len - w, deck.u - at + deck.w / 2 - w / 2));
      const u = fit(f, side, len, want, w, () => true);
      if (u === null) return;
      const id = `${home}.${side}.deck${k + 1}.door`;
      const entry = {
        kind: "door",
        id,
        side,
        u: round(u),
        v: round(deck.v),
        w: round(w),
        h: input.door.height_m,
        type: "panel",
        glass: true,
      };
      list.push({ side, u0: u, u1: u + w, v: deck.v, id, own: home, entry });
    });
  }
  const deckDoorsOf = new Map<string, DeckDoor[]>();
  for (const home of input.ids) {
    const f = input.frames[home];
    if (f)
      deckDoorsOf.set(
        home,
        stack(f).flatMap((o) => madeDeckDoors.get(o) ?? []),
      );
  }
  input.ids.forEach((home) => {
    const f = input.frames[home];
    if (!f) return;
    const group = stack(f);
    const rank = group.indexOf(home);
    // A stack taller than the house leaves its upper homes no storey of their own: no window is shared.
    const [lo, hi] = storeyRange(group, rank);
    const levels = Array.from({ length: Math.max(0, hi - lo) }, (_, k) => lo + k);
    const described = input.described.get(home);
    // The windows of this home, placed first: its one sash is chosen after, from what all of them would draw.
    const windows: { key: string; claim: Record<string, unknown>; units: number }[] = [];
    let homeLites: string | undefined;
    const door = doors.get(home);
    if (door) {
      value[`${home}/${home}.front.door`] = {
        kind: "door",
        id: `${home}.front.door`,
        side: "front",
        u: round(door[0]),
        v: 0,
        w: round(door[1] - door[0]),
        h: input.door.height_m,
        type: "panel",
      };
    }
    const deckDoors = deckDoorsOf.get(home) ?? [];
    for (const d of deckDoors) if (d.own === home) value[`${home}/${d.id}`] = d.entry;
    for (const side of SIDES) {
      if (!f.exposed.includes(side) || described?.has(side)) continue;
      const len = lengthOf(f, side, input.depth_m);
      const { bays, w, units, lites } = wallWindows(input.look, len, input.bay_m);
      const h = Math.min(WINDOW_H_M, storey_m - SILL_M - 0.2);
      if (!(w > 0) || !(h > 0)) continue;
      for (const s of levels) {
        const sill = s * storey_m + SILL_M;
        const doorsHere: [number, number][] = [
          ...(side === "front" && sill < input.door.height_m + DOOR_CLEAR_M ? (doorsOf.get(home) ?? []) : []),
          ...deckDoors
            .filter(
              (d) =>
                d.side === side &&
                sill < d.v + input.door.height_m + DOOR_CLEAR_M &&
                sill + h > d.v - DOOR_CLEAR_M,
            )
            .map((d): [number, number] => [d.u0, d.u1]),
        ];
        const clearOfDoors = (u: number, ww: number) =>
          !doorsHere.some((d) => u + ww > d[0] - DOOR_CLEAR_M && u < d[1] + DOOR_CLEAR_M);
        const placed: ([number, number] | null)[] = Array.from({ length: bays }, () => null);
        // Windows the wall already holds where the bay puts them stay; a door never covers part of a window.
        const moved: number[] = [];
        for (let b = 0; b < bays; b++) {
          const u = ((b + 0.5) * len) / bays - w / 2;
          if (holds(f, side, len, u, w) && clearOfDoors(u, w)) placed[b] = [u, w];
          else moved.push(b);
        }
        // The rest slide to the nearest straight stretch that holds them, narrowing if they must.
        for (const b of moved) {
          const want = ((b + 0.5) * len) / bays;
          const clear = (u: number, ww: number) =>
            clearOfDoors(u, ww) &&
            placed.every((p) => !p || u + ww + WINDOW_GAP_M <= p[0] || u >= p[0] + p[1] + WINDOW_GAP_M);
          for (const share of NARROW) {
            const ww = w * share;
            if (ww < MIN_WINDOW_W_M) break;
            const u = fit(f, side, len, want - ww / 2, ww, clear);
            if (u !== null) {
              placed[b] = [u, ww];
              break;
            }
          }
        }
        placed.forEach((p, b) => {
          if (!p) return;
          const id = `${home}.${side}.f${s + 1}.w${b + 1}`;
          // A pair squeezed to fit a jog keeps its units only while each half is a sensible width.
          const u2 = units > 1 && p[1] / units >= MIN_UNIT_W_M ? units : 1;
          homeLites = lites;
          windows.push({
            key: `${home}/${id}`,
            units: u2,
            claim: {
              kind: "window",
              id,
              side,
              u: round(p[0]),
              v: round(s * storey_m + SILL_M),
              w: round(p[1]),
              h: round(h),
              type: "double_hung",
              ...(u2 > 1 ? { units: u2 } : {}),
            },
          });
        });
      }
    }
    // One sash for the whole home: the period's own if all its bars fit the budget, else a lighter one, else none.
    const budget = Math.max(
      0,
      SASH_BARS_MAX - BARS_PER_EXTRA_WINDOW * Math.max(0, windows.length - FEW_WINDOWS),
    );
    const sash = [homeLites, ...LIGHTER_SASHES].find(
      (l) => !l || windows.reduce((n, x) => n + barsOf(l, x.units), 0) <= budget,
    );
    for (const x of windows) value[x.key] = { ...x.claim, ...(sash ? { lites: sash } : {}) };
  });
  if (!Object.keys(value).length) return [];
  return [
    {
      id: "estimator.parts",
      value,
      method: "estimated",
      confidence: "low",
      precedence: 0,
      as_of: null,
      source_key: null,
      origin: "estimator",
    },
  ];
}
