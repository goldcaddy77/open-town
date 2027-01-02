// Which squares are near enough to show their full street, and the one build at a time that brings it. The tile
// library picks, queues and drops every square's tile; this only decides which of the tiles it holds get the real
// street in them: at most nine, the ones nearest the walker and within reach, one built per turn so walking never
// stalls. A square shows its simple form until its street is complete, then swaps in one step: never a hole.
import type * as THREE from "three";
import type { Street } from "./street";
import type { StreetSite } from "./tiles";

/** How far from the walker a square's street is drawn, metres: about three squares across. */
export const STREET_REACH_M = 170;
/** The most squares drawn as a full street at once. */
export const MAX_STREETS = 9;

export interface NearOptions {
  /** The street-level tiles the library holds now. */
  sites(): Iterable<StreetSite>;
  /** Builds one square's street. */
  build(cell: readonly [number, number]): Promise<Street>;
  /** Metres a square is across. */
  size: number;
  /** The town's datum, metres above sea level: the group the street is put in is already lowered by it. */
  originH: number;
  /**
   * Whether a square's tile is drawn now. The library keeps a hidden tile (the walker rose above it and a coarser level
   * is drawn): its street then covers nothing, so the land must not leave it. All are drawn when this is not given.
   */
  shown?(site: StreetSite): boolean;
  reach?: number;
  max?: number;
  /** Called when a street arrives or leaves, so the page draws a frame and rebuilds what it keeps for walking. */
  changed?(): void;
  /**
   * True while the scene shows a moment other than today's. The full streets are built for today's town alone (they
   * carry no born or died moment), so while this holds they are hidden and every square shows its simple form, which does.
   */
  past?(): boolean;
  /**
   * True while the scene shows a calendar year other than today, and today's moment. The streets stay up, with
   * their roads, land, trees and poles as they are; only their buildings are put away, and the square's simple
   * form (which carries each building's year) draws the buildings alone.
   */
  yearOnly?(): boolean;
  onError?(e: unknown, cell: readonly [number, number]): void;
}

/** Which way the walker faces on the map, a unit step east and north. */
export type Heading = readonly [number, number];

/** How far round the walker's heading a square's middle may lie to count as in view: the cosine of seventy degrees. */
const IN_VIEW_COS = 0.34;

/** The distance from a point to a square, metres; 0 inside it. */
export function distanceToCell(e: number, n: number, cell: readonly [number, number], size: number): number {
  const [w, s] = [cell[0] * size, cell[1] * size];
  return Math.hypot(Math.max(w - e, 0, e - (w + size)), Math.max(s - n, 0, n - (s + size)));
}

export class NearStreets {
  /** Squares whose build failed: they keep their simple form and are not tried again while their tile is held. */
  private failed = new WeakSet<StreetSite>();
  private building: StreetSite | null = null;
  /** Bumped whenever a street arrives or leaves. */
  revision = 0;
  /** Streets built, ever, and streets freed: so a leak shows. */
  built = 0;
  freed = 0;
  constructor(private o: NearOptions) {}

  /** The streets drawn now: built, and in a tile the library shows. */
  streets(): Street[] {
    if (this.hidden) return [];
    const out: Street[] = [];
    for (const s of this.o.sites()) if (s.street && (this.o.shown?.(s) ?? true)) out.push(s.street);
    return out;
  }

  /** Whether the streets' buildings are put away now (a calendar year is shown): they must not be tapped or walked into. */
  buildingsGone(): boolean {
    return this.buildingsAway;
  }

  /** The grid cells whose street is drawn: the coarse land gives them up. */
  covered(): string[] {
    return this.streets().map((s) => `${s.cell[0]}_${s.cell[1]}`);
  }

  /** The squares that should show their street at this point: within reach, nearest first, at most `max`. */
  wanted(e: number, n: number): StreetSite[] {
    const reach = this.o.reach ?? STREET_REACH_M;
    return [...this.o.sites()]
      .map((site) => ({ site, d: distanceToCell(e, n, site.cell, this.o.size) }))
      .filter((x) => x.d <= reach)
      .sort((a, b) => a.d - b.d || a.site.chunkId - b.site.chunkId)
      .slice(0, this.o.max ?? MAX_STREETS)
      .map((x) => x.site);
  }

  /**
   * The order the wanted squares are built in: the one the walker stands in, then those in front of them, nearest
   * first, then those behind. The set is `wanted`'s; only what comes first changes.
   */
  buildOrder(e: number, n: number, heading?: Heading): StreetSite[] {
    const size = this.o.size;
    const rank = (site: StreetSite): number => {
      if (distanceToCell(e, n, site.cell, size) === 0) return 0;
      if (!heading) return 1;
      const [ce, cn] = [(site.cell[0] + 0.5) * size - e, (site.cell[1] + 0.5) * size - n];
      return ce * heading[0] + cn * heading[1] > IN_VIEW_COS * Math.hypot(ce, cn) ? 1 : 2;
    };
    return this.wanted(e, n)
      .map((site) => ({ site, rank: rank(site), d: distanceToCell(e, n, site.cell, size) }))
      .sort((a, b) => a.rank - b.rank || a.d - b.d || a.site.chunkId - b.site.chunkId)
      .map((x) => x.site);
  }

  /** Whether every square that should show its street has it, or cannot have it: nothing more is coming. */
  ready(e: number, n: number): boolean {
    return this.wanted(e, n).every((s) => s.street !== null || this.failed.has(s));
  }

  /** Whether the streets are hidden for a past moment, as of the last frame. */
  private hidden = false;
  /** Whether only the streets' buildings are put away, for a calendar year, as of the last frame. */
  private buildingsAway = false;

  /** Puts a square in the form the moment asks for: the street, the street without its buildings, or the simple form. */
  private show(site: StreetSite): void {
    const street = site.street;
    if (street) {
      street.group.visible = !this.hidden;
      for (const o of street.buildingObjects ?? []) o.visible = !this.buildingsAway;
      site.box.geometry.setDrawRange(0, this.hidden || this.buildingsAway ? Number.POSITIVE_INFINITY : 0);
    }
    // The simple form draws only buildings while the street beside it draws everything else.
    const only = (site.box.material as THREE.Material).userData.buildingsOnly as
      | { value: number }
      | undefined;
    if (only) only.value = street && this.buildingsAway && !this.hidden ? 1 : 0;
  }

  private setMoment(hidden: boolean, buildingsAway: boolean): void {
    this.hidden = hidden;
    this.buildingsAway = buildingsAway;
    for (const site of this.o.sites()) this.show(site);
    this.changed();
  }

  /** Called every frame: lets go of streets that are no longer wanted and starts the next one that is. Cheap when nothing changed. */
  update(e: number, n: number, heading?: Heading): void {
    const past = this.o.past?.() ?? false;
    const yearOnly = !past && (this.o.yearOnly?.() ?? false);
    if (past !== this.hidden || yearOnly !== this.buildingsAway) this.setMoment(past, yearOnly);
    const want = this.wanted(e, n);
    const keep = new Set(want);
    let changed = false;
    for (const site of this.o.sites())
      if (site.street && !keep.has(site)) {
        this.release(site);
        changed = true;
      }
    if (!this.building) {
      const next = this.buildOrder(e, n, heading).find((s) => !s.street && !this.failed.has(s));
      if (next) void this.start(next, e, n);
    }
    if (changed) this.changed();
  }

  private release(site: StreetSite): void {
    site.street?.dispose();
    site.street = null;
    site.box.geometry.setDrawRange(0, Number.POSITIVE_INFINITY);
    this.show(site);
    this.freed++;
  }

  private changed(): void {
    this.revision++;
    this.o.changed?.();
  }

  private async start(site: StreetSite, e: number, n: number): Promise<void> {
    this.building = site;
    try {
      const street = await this.o.build(site.cell);
      // The tile may have been dropped, or the walker gone elsewhere, while it was built.
      const held = [...this.o.sites()].includes(site);
      if (!held || site.street || !this.wanted(e, n).includes(site)) {
        street.dispose();
        return;
      }
      // Lowered by the datum the tile group is raised by, turned from east-north-up to the engine's frame.
      street.group.rotation.x = Math.PI / 2;
      street.group.position.set(0, 0, this.o.originH);
      site.root.add(street.group);
      // The tile library works out positions only when a tile is shown or the whole town moves, never for something
      // added to a tile already shown: without this, a part with its own scale or offset is drawn somewhere else.
      street.group.updateMatrixWorld(true);
      site.street = street;
      // The simple form leaves in the same step the street arrives: the square is never empty.
      this.show(site);
      this.built++;
      this.changed();
    } catch (err) {
      this.failed.add(site);
      this.o.onError?.(err, site.cell);
    } finally {
      this.building = null;
    }
  }

  dispose(): void {
    for (const site of this.o.sites()) if (site.street) this.release(site);
  }
}

/** A turn of the page: a frame, or a timer where there is none. */
export const nextTurn = (): Promise<void> =>
  new Promise((resolve) =>
    typeof requestAnimationFrame === "function"
      ? requestAnimationFrame(() => resolve())
      : setTimeout(resolve, 0),
  );
