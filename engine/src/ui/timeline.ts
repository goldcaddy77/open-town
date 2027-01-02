// The time-lapse: two clocks over one town, closed by default.
//   Clock 1, "How we built it": the scene's moment (a world-event number, `seq`) moves along the release's beats.
//     A building shows while born_seq <= seq < died_seq (`visibleAt`, the same rule the shaders use). Everything it
//     needs is already in the tiles a walk loads, so this clock downloads nothing.
//   Clock 2, "Through the years": a calendar year. A building shows from the year it starts to stand (its version row
//     carries it, so every level of the town changes together and nothing more is downloaded); roads, land, trees and
//     poles stay as they are. The past sidecars (demolished and replaced incarnations, and who
//     replaced whom) are fetched only while this clock is open, and every read is cancelled when the controls close.
// With the controls closed nothing here runs, asks for a file or touches the scene: the walk stays at today's town.
// The logic is plain and pure; `mountTimelinePanel` is the one DOM part.
import {
  type BuildingYears,
  type DecodedBlob,
  firstYearOf,
  LIVE_SEQ,
  type PastRow,
  yearFacts,
} from "@opentown/contracts";
import { visibleAt, WAVE_FULL } from "../render/time-texture";

/** One stop on the way: a world event of the release. */
export interface Beat {
  seq: number;
  kind: string;
  title: string;
  /** ISO time the change happened (or was recorded, for a correction). */
  occurredAt: string;
  /** What the step says in plain words, when the release says it. */
  say: string | null;
}

/** The kind of world event that records a fix to history rather than a change of the town on that date. */
export const CORRECTION_KIND = "historical_correction";

/** The relations a lineage edge can carry, by the edge's kind number (1 is the first). Same order as the publisher's list. */
export const LINEAGE_LABELS = ["replaced by", "split into", "merged into"] as const;

export type ClockMode = "story" | "calendar";

/** Slow speeds sweep a new pack in smoothly; fast ones jump beat to beat and coalesce the beats of a frame. */
export const SLOW_SPEEDS = [0.25, 0.5, 1, 2] as const;
export const FAST_SPEEDS = [10, 25, 50, 100] as const;
export const SPEEDS: readonly number[] = [...SLOW_SPEEDS, ...FAST_SPEEDS];
export const DEFAULT_SPEED = 1;
/** Beats crossed in one second at speed 1. */
export const BEATS_PER_SECOND = 1;

export const isFastSpeed = (speed: number): boolean => speed >= FAST_SPEEDS[0];

/**
 * The stops of the story. A release that words its steps (`caption`) names the ones in which something can be seen;
 * the others are left out, so no step shows nothing. A release from before that has no words and keeps every step.
 */
export function beatsOf(
  events: readonly { seq: number; kind: string; title: string; occurred_at: string; caption?: string }[],
): Beat[] {
  const bySeq = new Map<number, Beat>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq))
    bySeq.set(e.seq, {
      seq: e.seq,
      kind: e.kind,
      title: e.title,
      occurredAt: e.occurred_at,
      say: e.caption ?? null,
    });
  const all = [...bySeq.values()];
  return all.some((b) => b.say !== null)
    ? all.filter((b) => b.say !== null || b.kind === CORRECTION_KIND)
    : all;
}

const timeOf = (b: Beat): number => Date.parse(b.occurredAt);

/** The index of the last beat at or before a number, or -1 before the first. `key` must be non-decreasing. */
function lastAtOrBefore(beats: readonly Beat[], key: (b: Beat) => number, at: number): number {
  let lo = 0;
  let hi = beats.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (key(beats[mid]!) <= at) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** Calendar times in beat order: a beat dated before the one ahead of it is held at that one's date. */
function calendarTimes(beats: readonly Beat[]): number[] {
  let t = Number.NEGATIVE_INFINITY;
  return beats.map((b) => {
    const v = timeOf(b);
    t = Number.isFinite(v) ? Math.max(t, v) : t;
    return t;
  });
}

/**
 * The beat a slider position (0 to 1) stands on. Story time gives every beat the same width; calendar time spaces
 * them by their dates. Returns the beat's index, or -1 when there are no beats.
 */
export function beatAtPosition(beats: readonly Beat[], mode: ClockMode, position: number): number {
  if (!beats.length) return -1;
  const p = Math.min(1, Math.max(0, Number.isFinite(position) ? position : 0));
  if (mode === "story" || beats.length === 1) return Math.round(p * (beats.length - 1));
  const times = calendarTimes(beats);
  const [t0, t1] = [times[0]!, times[times.length - 1]!];
  if (!(t1 > t0)) return Math.round(p * (beats.length - 1));
  const at = t0 + p * (t1 - t0);
  let i = 0;
  while (i + 1 < times.length && times[i + 1]! <= at) i++;
  return i;
}

/** Where a beat sits on the slider, 0 to 1: the inverse of `beatAtPosition` for a beat's own place. */
export function positionOfBeat(beats: readonly Beat[], mode: ClockMode, index: number): number {
  if (beats.length < 2) return 0;
  const i = Math.min(beats.length - 1, Math.max(0, index));
  if (mode === "story") return i / (beats.length - 1);
  const times = calendarTimes(beats);
  const [t0, t1] = [times[0]!, times[times.length - 1]!];
  if (!(t1 > t0)) return i / (beats.length - 1);
  // A fractional place (fast play) sits between its two beats' times.
  const lo = Math.floor(i);
  const hi = Math.min(times.length - 1, lo + 1);
  const at = times[lo]! + (i - lo) * (times[hi]! - times[lo]!);
  return (at - t0) / (t1 - t0);
}

/**
 * The moment for a fractional place in the story (`cursor`, in beats). On a beat it is that beat, whole. Between one
 * beat and the next the scene stands on the next beat's number and `wave` rises from 0 to full across the stretch:
 * a version born at that beat shows once `wave` reaches its own wave offset, so a pack comes in part by part and the
 * same cursor always shows the same town.
 */
export function sweptMoment(beats: readonly Beat[], cursor: number): { seq: number; wave: number } {
  if (!beats.length) return { seq: 0, wave: WAVE_FULL };
  const c = Math.min(beats.length - 1, Math.max(0, cursor));
  const i = Math.floor(c);
  const next = beats[i + 1];
  if (!next || c === i) return { seq: beats[i]!.seq, wave: WAVE_FULL };
  return { seq: next.seq, wave: Math.min(WAVE_FULL - 1, Math.floor((c - i) * WAVE_FULL)) };
}

export interface Step {
  /** Place in the story, in beats, with its fraction: a frame that covers less than a beat still moves it. */
  cursor: number;
  seq: number;
  wave: number;
  /** Beats passed in this frame: above 1 only when a fast speed coalesced them into one draw. */
  crossed: number;
  /** True at the last beat: there is nowhere further to play. */
  ended: boolean;
}

/**
 * One frame of playing. At a slow speed the scene sweeps through the beat; at a fast one it shows the beat the cursor
 * has reached, and every beat crossed in the frame is one change of the scene, never one per beat.
 */
export function stepPlay(beats: readonly Beat[], cursor: number, speed: number, dtSeconds: number): Step {
  if (!beats.length) return { cursor: 0, seq: 0, wave: WAVE_FULL, crossed: 0, ended: true };
  const last = beats.length - 1;
  const to = Math.min(last, cursor + Math.max(0, dtSeconds) * speed * BEATS_PER_SECOND);
  const crossed = Math.floor(to) - Math.floor(cursor);
  const moment = isFastSpeed(speed)
    ? { seq: beats[Math.floor(to)]!.seq, wave: WAVE_FULL }
    : sweptMoment(beats, to);
  return { cursor: to, ...moment, crossed, ended: to >= last };
}

/** A building's version on Clock 1: the shaders' rule. */
export const shownAtSeq = (bornSeq: number, diedSeq: number, seq: number): boolean =>
  visibleAt(bornSeq, diedSeq, seq);

/** The year a beat happened in (UTC), or null for a date that does not parse. */
export function yearOf(occurredAt: string): number | null {
  const t = Date.parse(occurredAt);
  return Number.isFinite(t) ? new Date(t).getUTCFullYear() : null;
}

/**
 * How a beat is captioned, in plain words: what it added, never a pack's short name, a version or a release number
 * (`title` holds those and is never shown). A correction says it fixes the record, so it is never read as a change
 * that date.
 */
export function beatCaption(b: Beat): string {
  const when = yearOf(b.occurredAt);
  if (b.kind === CORRECTION_KIND)
    return `The town's record was corrected${when ? ` in ${when}` : ""}; this is not a change that year`;
  const said = b.say ?? "The town changed";
  return when ? `${said} (${when})` : said;
}

/** Years Play takes to run Clock 2 from the town's first year to now, at 1x. */
export const YEARS_PLAY_SECONDS = 40;

export interface YearStep {
  /** Place in the years, with its fraction. */
  cursor: number;
  year: number;
  /** How far across the year the rise of its new buildings is, up to WAVE_FULL. */
  wave: number;
  ended: boolean;
}

/**
 * One frame of playing the years, from `range[0]` to `range[1]` in YEARS_PLAY_SECONDS at speed 1. A slow speed sweeps
 * the buildings of a year in across it, the way a pack comes in; a fast one stands on the whole year.
 */
export function stepYears(
  range: readonly [number, number],
  cursor: number,
  speed: number,
  dtSeconds: number,
): YearStep {
  const perSecond = Math.max(1, range[1] - range[0]) / YEARS_PLAY_SECONDS;
  const to = Math.min(range[1], Math.max(range[0], cursor + Math.max(0, dtSeconds) * speed * perSecond));
  const year = Math.floor(to);
  const wave =
    isFastSpeed(speed) || to === year
      ? WAVE_FULL
      : Math.min(WAVE_FULL - 1, Math.floor((to - year) * WAVE_FULL));
  return { cursor: to, year, wave, ended: to >= range[1] };
}

// ---- Clock 2: the past sidecars ----

/** A window a past row holds when the date is unknown: anywhere from the start to now. */
const unknownWindow = (min: number, max: number): boolean => min === 0 && max === LIVE_SEQ;

export type PastState = "standing" | "maybe" | "gone";

/**
 * Whether an incarnation stood in a year, from its date windows (years). Standing needs the window's far end to
 * place it there (built by then, not yet gone); an unknown or wide window says "maybe"; otherwise gone. A date
 * that is unknown is never made up.
 */
export function pastStateIn(row: PastRow, year: number): PastState {
  const builtSure = row.valid_from_max <= year;
  const builtPossible = row.valid_from_min <= year;
  const goneSure = row.valid_to_max <= year;
  const goneSurelyNot = row.valid_to_min > year;
  if (!builtPossible || goneSure) return "gone";
  if (builtSure && goneSurelyNot) return "standing";
  return "maybe";
}

const span = (min: number, max: number): string => (min === max ? `${min}` : `between ${min} and ${max}`);

/** The honest date caption of an incarnation: what is known, in the range it is known to, and what is not. */
export function pastCaption(row: PastRow): string {
  const fromKnown = !unknownWindow(row.valid_from_min, row.valid_from_max);
  const toKnown = !unknownWindow(row.valid_to_min, row.valid_to_max);
  const parts: string[] = [];
  if (fromKnown) parts.push(`Built ${span(row.valid_from_min, row.valid_from_max)}`);
  if (toKnown) parts.push(`${fromKnown ? "gone" : "Gone"} ${span(row.valid_to_min, row.valid_to_max)}`);
  return parts.length ? parts.join(", ") : "Dates not known";
}

export interface HistoryLine {
  entityId: number;
  caption: string;
  /** Set on an incarnation that is gone from today's town. */
  relation: string | null;
  /** The entity this one became, when the sidecar says so. */
  to: number | null;
}

/**
 * The lineage card of one object: every incarnation on its chain, oldest first, each with its dates and what it
 * became. Follows the edges both ways; a loop in the data ends the walk rather than repeating.
 */
export function historyCard(pasts: readonly DecodedBlob[], entityId: number): HistoryLine[] {
  const rows = new Map<number, PastRow>();
  const next = new Map<number, { to: number; kind: number }[]>();
  const before = new Map<number, number[]>();
  for (const blob of pasts) {
    for (const r of blob.past) rows.set(r.entity_id, r);
    for (const e of blob.lineage) {
      next.set(e.from_entity, [...(next.get(e.from_entity) ?? []), { to: e.to_entity, kind: e.kind }]);
      before.set(e.to_entity, [...(before.get(e.to_entity) ?? []), e.from_entity]);
    }
  }
  const seen = new Set<number>([entityId]);
  const back: number[] = [];
  for (let at = [entityId]; at.length; ) {
    const up: number[] = [];
    for (const id of at)
      for (const p of before.get(id) ?? []) {
        if (seen.has(p)) continue;
        seen.add(p);
        back.push(p);
        up.push(p);
      }
    at = up;
  }
  const chain = [...back.reverse()];
  const forward: number[] = [];
  const ahead = new Set<number>([entityId, ...back]);
  for (let at = [entityId]; at.length; ) {
    const down: number[] = [];
    for (const id of at)
      for (const n of next.get(id) ?? []) {
        if (ahead.has(n.to)) continue;
        ahead.add(n.to);
        forward.push(n.to);
        down.push(n.to);
      }
    at = down;
  }
  chain.push(entityId, ...forward);
  return chain.map((id): HistoryLine => {
    const row = rows.get(id);
    const edge = next.get(id)?.[0];
    return {
      entityId: id,
      caption: row ? pastCaption(row) : "Standing today",
      relation: edge ? (LINEAGE_LABELS[edge.kind - 1] ?? null) : null,
      to: edge?.to ?? null,
    };
  });
}

/** The most past sidecars read at once: the rest wait their turn, and a wait cancelled costs nothing. */
export const MAX_PAST_READS = 4;

/**
 * Reads past sidecars, one request for each superchunk, only for the ones `want` names, a few at a time. Asking again
 * for one already read or on its way does nothing; a read no longer wanted is cancelled; `cancelAll` stops every one.
 */
export class HistoryLoader {
  private blobs = new Map<number, DecodedBlob>();
  private running = new Map<number, AbortController>();
  private waiting: number[] = [];
  /** Reads started, for a test and for the cost of a session. */
  started = 0;
  /** Reads that failed, with the superchunk: a failed one is tried again the next time it is wanted. */
  failed = new Map<number, string>();

  constructor(
    private readOne: (superchunkId: number, signal: AbortSignal) => Promise<DecodedBlob | null>,
    private onChange: () => void = () => {},
    private maxAtOnce = MAX_PAST_READS,
  ) {}

  /** How many reads are on their way or waiting their turn: the "loading past" indicator shows while this is above zero. */
  get loading(): number {
    return this.running.size + this.waiting.length;
  }

  get loaded(): DecodedBlob[] {
    return [...this.blobs.values()];
  }

  want(ids: Iterable<number>): void {
    const wanted = new Set(ids);
    for (const [id, c] of this.running)
      if (!wanted.has(id)) {
        c.abort();
        this.running.delete(id);
      }
    this.waiting = this.waiting.filter((id) => wanted.has(id));
    for (const id of wanted) {
      if (this.blobs.has(id) || this.running.has(id) || this.waiting.includes(id)) continue;
      this.failed.delete(id);
      this.waiting.push(id);
    }
    this.pump();
    this.onChange();
  }

  private pump(): void {
    while (this.running.size < this.maxAtOnce && this.waiting.length) this.begin(this.waiting.shift()!);
  }

  private begin(id: number): void {
    const c = new AbortController();
    this.running.set(id, c);
    this.started++;
    this.readOne(id, c.signal).then(
      (blob) => {
        if (this.running.get(id) !== c) return;
        this.running.delete(id);
        if (blob) this.blobs.set(id, blob);
        this.pump();
        this.onChange();
      },
      (e: unknown) => {
        if (this.running.get(id) !== c) return;
        this.running.delete(id);
        this.failed.set(id, e instanceof Error ? e.message : String(e));
        this.pump();
        this.onChange();
      },
    );
  }

  cancelAll(): void {
    for (const c of this.running.values()) c.abort();
    this.running.clear();
    this.waiting = [];
    this.onChange();
  }
}

/** An incarnation that is gone from today's town, as one year sees it. */
export interface Incarnation {
  entityId: number;
  state: "standing" | "maybe";
  /** Its dates, in the range they are known to, and what is not known. */
  caption: string;
}

/**
 * The incarnations a year may have had: every past row that stood in it or may have, the sure ones first. A row whose
 * dates rule the year out is left out, and one whose dates are unknown says so, never a made-up year.
 */
export function incarnationsIn(pasts: readonly DecodedBlob[], year: number): Incarnation[] {
  const out: Incarnation[] = [];
  for (const blob of pasts)
    for (const r of blob.past) {
      const state = pastStateIn(r, year);
      if (state !== "gone") out.push({ entityId: r.entity_id, state, caption: pastCaption(r) });
    }
  return out.sort(
    (a, b) => (a.state === b.state ? 0 : a.state === "standing" ? -1 : 1) || a.entityId - b.entityId,
  );
}

/** The first and last year any past row puts a date on, or null when none does (nothing is made up to fill it). */
export function knownYears(pasts: readonly DecodedBlob[]): [number, number] | null {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const blob of pasts)
    for (const r of blob.past)
      for (const v of [r.valid_from_min, r.valid_from_max, r.valid_to_min, r.valid_to_max])
        if (v > 0 && v < LIVE_SEQ) {
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
        }
  return Number.isFinite(lo) ? [lo, hi] : null;
}

// ---- The controller ----

export type Clock = "built" | "years";

export interface TimeLapseState {
  open: boolean;
  clock: Clock;
  mode: ClockMode;
  speed: number;
  playing: boolean;
  /** Place in the story, in beats, with its fraction. */
  cursor: number;
  /** The calendar year of Clock 2, or null on Clock 1. */
  year: number | null;
  /** How far across its year the rise of a year's new buildings is, up to WAVE_FULL. */
  yearWave: number;
  /** Place in the years while Clock 2 plays, with its fraction. */
  yearCursor: number;
  /** The moment the scene shows: today's on Clock 2, which never moves the scene. */
  seq: number;
  /** How far across the moment a sweep is, up to WAVE_FULL. */
  wave: number;
  /** Past sidecars on their way or waiting. */
  loadingPast: number;
  /** Past sidecars that could not be read. */
  failedPast: number;
  /** The caption of the beat the moment stands on. */
  caption: string;
}

export interface TimeLapseRelease {
  beats: readonly Beat[];
  /** Reads one past sidecar; absent when the release has none. */
  readPast?: (superchunkId: number, signal: AbortSignal) => Promise<DecodedBlob | null>;
  /** The superchunks that have a past sidecar. */
  pastSuperchunks?: () => number[];
  /** How many buildings start to stand in each year; absent in a release from before the town dated them. */
  buildingYears?: BuildingYears;
}

export interface TimeLapseDeps extends TimeLapseRelease {
  /** The moment of today's town: what the scene shows when the controls are closed. */
  today: () => number;
  /** Puts the scene at a moment, `wave` of the way across it. */
  setSeq(seq: number, wave?: number): void;
  /** Puts the buildings at a calendar year (null: off, today's town), `wave` of the way across it. */
  setYear?(year: number | null, wave?: number): void;
  /** Asks for one callback on the next frame; returns the way to cancel it. */
  frame?: (cb: (nowMs: number) => void) => () => void;
  /** The calendar year now, for the year Clock 2 opens on when no date is known. */
  thisYear?: () => number;
  onChange?: () => void;
}

export class TimeLapse {
  private s: TimeLapseState = {
    open: false,
    clock: "built",
    mode: "story",
    speed: DEFAULT_SPEED,
    playing: false,
    cursor: 0,
    year: null,
    yearWave: WAVE_FULL,
    yearCursor: 0,
    seq: 0,
    wave: WAVE_FULL,
    loadingPast: 0,
    failedPast: 0,
    caption: "",
  };
  private history: HistoryLoader | null = null;
  private stopFrame: (() => void) | null = null;
  private lastMs: number | null = null;
  private release: TimeLapseRelease;
  /** The entity whose History card is open, or null. */
  selected: number | null = null;

  constructor(private d: TimeLapseDeps) {
    this.release = d;
  }

  get state(): Readonly<TimeLapseState> {
    return this.s;
  }

  /** The moment of today's town. */
  get today(): number {
    return this.d.today();
  }

  get beats(): readonly Beat[] {
    return this.release.beats;
  }

  get pastLoader(): HistoryLoader | null {
    return this.history;
  }

  /** Tells `cb` after every change; the panel's one line to the controller. */
  listen(cb: () => void): void {
    this.heard.push(cb);
  }

  private heard: (() => void)[] = [];

  private emit(): void {
    this.s.loadingPast = this.history?.loading ?? 0;
    this.s.failedPast = this.history?.failed.size ?? 0;
    this.d.onChange?.();
    for (const cb of this.heard) cb();
  }

  private moveTo(seq: number, wave = WAVE_FULL): void {
    this.s.seq = seq;
    this.s.wave = wave;
    const i = lastAtOrBefore(this.beats, (b) => b.seq, seq);
    this.s.caption = i < 0 ? "" : beatCaption(this.beats[i]!);
    this.d.setSeq(seq, wave);
  }

  /** The scene back at today's moment, whole, and today's buildings. */
  private showToday(): void {
    this.s.seq = this.d.today();
    this.s.wave = WAVE_FULL;
    this.s.caption = "";
    this.d.setSeq(this.s.seq, WAVE_FULL);
    this.d.setYear?.(null);
  }

  /** How many buildings start to stand in each year, when the release says: what Clock 2 moves by. */
  private get dated(): BuildingYears | null {
    const t = this.release.buildingYears;
    return t && t.total > 0 && firstYearOf(t) !== null ? t : null;
  }

  /** Puts the buildings at the year on screen, when the release dates them. */
  private showYear(): void {
    if (this.dated && this.s.year !== null) this.d.setYear?.(this.s.year, this.s.yearWave);
  }

  /** Opens the controls, at today's town. A year (from a link) opens straight on Clock 2 at that year. */
  open(year: number | null = null): void {
    if (this.s.open) return;
    this.s.open = true;
    this.s.clock = year === null ? "built" : "years";
    this.s.cursor = Math.max(
      0,
      lastAtOrBefore(this.beats, (b) => b.seq, this.d.today()),
    );
    if (year === null) this.moveTo(this.d.today());
    else {
      this.s.year = year;
      this.s.yearWave = WAVE_FULL;
      this.s.yearCursor = year;
      this.showToday();
      this.showYear();
      this.loadPast();
    }
    this.emit();
  }

  /** Closes the controls: stops playing, cancels every read still on its way and returns to today's town. */
  close(): void {
    if (!this.s.open) return;
    this.pause();
    this.history?.cancelAll();
    this.history = null;
    this.selected = null;
    this.s.open = false;
    this.s.clock = "built";
    this.s.year = null;
    this.showToday();
    this.emit();
  }

  /** A link's year: opens Clock 2 on it, moves it there, or with none leaves Clock 2 (Clock 1 is not in the address). */
  applyYear(year: number | null): void {
    if (year === null) {
      if (this.s.open && this.s.clock === "years") this.close();
      return;
    }
    if (!this.s.open) this.open(year);
    else {
      this.setClock("years");
      this.setYear(year);
    }
  }

  /** A newer release replaces the beats and the past files: what is open is closed first, so nothing stale is shown. */
  replaceRelease(next: TimeLapseRelease): void {
    this.close();
    this.release = next;
    this.emit();
  }

  private loadPast(): void {
    if (!this.release.readPast) return;
    this.history ??= new HistoryLoader(this.release.readPast, () => this.emit());
    this.history.want(this.release.pastSuperchunks?.() ?? []);
  }

  setClock(clock: Clock): void {
    if (!this.s.open || this.s.clock === clock) return;
    this.pause();
    this.s.clock = clock;
    if (clock === "years") {
      this.showToday();
      this.loadPast();
      const range = this.yearRange();
      this.s.year = this.s.year ?? range?.[1] ?? this.nowYear();
      this.s.yearWave = WAVE_FULL;
      this.s.yearCursor = this.s.year;
      this.showYear();
    } else {
      this.d.setYear?.(null);
      this.history?.cancelAll();
      this.history = null;
      this.selected = null;
      this.s.year = null;
      this.s.cursor = Math.max(
        0,
        lastAtOrBefore(this.beats, (b) => b.seq, this.d.today()),
      );
      this.moveTo(this.d.today());
    }
    this.emit();
  }

  setMode(mode: ClockMode): void {
    this.s.mode = mode;
    this.emit();
  }

  setSpeed(speed: number): void {
    if (!SPEEDS.includes(speed)) return;
    this.s.speed = speed;
    this.emit();
  }

  /** Moves to a slider position (0 to 1) on Clock 1, and stops playing. */
  scrubTo(position: number): void {
    if (!this.s.open || this.s.clock !== "built") return;
    this.pause();
    const i = beatAtPosition(this.beats, this.s.mode, position);
    if (i < 0) return;
    this.s.cursor = i;
    this.moveTo(this.beats[i]!.seq);
    this.emit();
  }

  /**
   * Moves Clock 2 to a calendar year. The scene stays at today's moment: what stood in another year is the past
   * sidecars' to say, by their dates, and the town is never cut back to a moment nobody dated. The buildings that
   * have a year start to stand from it, when the release dates them.
   */
  setYear(year: number): void {
    if (!this.s.open || this.s.clock !== "years") return;
    this.pause();
    if (year !== this.s.year) this.selected = null;
    this.s.year = year;
    this.s.yearWave = WAVE_FULL;
    this.s.yearCursor = year;
    this.showYear();
    this.emit();
  }

  /** The calendar year now: the year in which every building published stands and none is drawn lighter. */
  private nowYear(): number {
    return this.d.thisYear?.() ?? new Date().getUTCFullYear();
  }

  /** The years Clock 2 can stand on: as far as the loaded past files put a date on anything. Null when none does. */
  yearRange(): [number, number] | null {
    const dated = this.dated;
    if (dated) {
      // From the first year a building stands to now.
      const first = firstYearOf(dated)!;
      return [first, Math.max(first, this.nowYear())];
    }
    const known = knownYears(this.history?.loaded ?? []);
    // One year before the first date: the building that went first is still standing at the slider's first stop.
    return known ? [known[0] - 1, known[1]] : null;
  }

  /** The incarnations, gone from today's town, that stood (or may have stood) in the year on screen. */
  incarnations(): Incarnation[] {
    if (this.s.clock !== "years" || this.s.year === null || !this.history) return [];
    return incarnationsIn(this.history.loaded, this.s.year);
  }

  /** What Clock 2 can say about the year on screen, plainly: nothing is filled in for a year with no dates. */
  yearNote(): string {
    const { year, loadingPast, failedPast } = this.s;
    if (this.s.clock !== "years" || year === null) return "";
    const dated = this.dated;
    if (dated) {
      const gone = this.incarnations().length;
      return `${yearFacts(dated, year, this.nowYear())}${
        gone
          ? ` ${gone === 1 ? "One building that is gone stood" : `${gone} buildings that are gone stood`} or may have stood.`
          : ""
      }${failedPast ? " Some of the past could not be read." : ""}`;
    }
    const range = this.yearRange();
    const gaps = failedPast ? " Some of the past could not be read." : "";
    if (!range) {
      if (loadingPast) return "";
      const undated = this.incarnations().length;
      return undated
        ? `No dates are recorded yet, so ${year} shows today's town and ${undated === 1 ? "one building" : `${undated} buildings`} that may have stood.${gaps}`
        : `No dates are recorded yet, so ${year} shows today's town.${gaps}`;
    }
    if (year < range[0] || year > range[1])
      return `No dates are recorded for ${year}, which is outside ${range[0]} to ${range[1]}; today's town is shown.${gaps}`;
    const n = this.incarnations().length;
    if (!n) return `No lost buildings are recorded for ${year}; today's town is shown.${gaps}`;
    return `${n} ${n === 1 ? "building" : "buildings"} that ${n === 1 ? "is" : "are"} gone stood or may have stood in ${year}.${gaps}`;
  }

  /** Whether Clock 2 can play: the release dates its buildings. */
  canPlayYears(): boolean {
    return this.dated !== null;
  }

  play(): void {
    if (!this.s.open || this.s.playing) return;
    if (this.s.clock === "years") {
      const range = this.yearRange();
      if (!this.dated || !range) return;
      if (this.s.yearCursor >= range[1] || this.s.yearCursor < range[0]) this.s.yearCursor = range[0];
      this.s.playing = true;
      this.lastMs = null;
      this.schedule();
      this.emit();
      return;
    }
    if (!this.beats.length) return;
    if (this.s.cursor >= this.beats.length - 1) this.s.cursor = 0;
    this.s.playing = true;
    this.lastMs = null;
    this.schedule();
    this.emit();
  }

  pause(): void {
    this.s.playing = false;
    this.stopFrame?.();
    this.stopFrame = null;
    this.lastMs = null;
    this.emit();
  }

  private schedule(): void {
    const frame = this.d.frame;
    if (!frame) return;
    this.stopFrame = frame((nowMs) => {
      this.stopFrame = null;
      const dt = this.lastMs === null ? 0 : (nowMs - this.lastMs) / 1000;
      this.lastMs = nowMs;
      this.tick(dt);
      if (this.s.playing) this.schedule();
    });
  }

  /** One frame of playing: one change of the scene however many beats it crossed. */
  tick(dtSeconds: number): void {
    if (!this.s.open || !this.s.playing) return;
    if (this.s.clock === "years") {
      const range = this.yearRange();
      if (!range) {
        this.pause();
        return;
      }
      const y = stepYears(range, this.s.yearCursor, this.s.speed, dtSeconds);
      this.s.yearCursor = y.cursor;
      if (y.year !== this.s.year || y.wave !== this.s.yearWave) {
        this.s.year = y.year;
        this.s.yearWave = y.wave;
        this.showYear();
      }
      if (y.ended) this.pause();
      else this.emit();
      return;
    }
    const step = stepPlay(this.beats, this.s.cursor, this.s.speed, dtSeconds);
    this.s.cursor = step.cursor;
    if (step.seq !== this.s.seq || step.wave !== this.s.wave) this.moveTo(step.seq, step.wave);
    if (step.ended) this.pause();
    else this.emit();
  }

  /** Opens the History card of one object (Clock 2 only): its incarnations and what replaced what. */
  selectObject(entityId: number | null): HistoryLine[] {
    this.selected = entityId;
    this.emit();
    return this.card();
  }

  card(): HistoryLine[] {
    if (this.selected === null || !this.history) return [];
    return historyCard(this.history.loaded, this.selected);
  }
}

// ---- The panel ----

/** How many lines of a long list are shown; the rest sit behind a count, so the panel never grows past a few rows. */
const SHOWN_INCARNATIONS = 5;

/**
 * The controls: a compact bar along the bottom, closed to one button at the top right (clear of the walking stick and
 * the map button). While open, the page gets the class `timelapse-open` and the variable `--timelapse-height`, which
 * its style sheet uses to put the stick and map button away and to lift the building card clear of the bar.
 * Built with the page's own DOM and no style sheet of its own.
 */
export function mountTimelinePanel(parent: HTMLElement, tl: TimeLapse): () => void {
  const doc = parent.ownerDocument;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, css = "", text = "") => {
    const e = doc.createElement(tag);
    if (css) e.style.cssText = css;
    if (text) e.textContent = text;
    return e;
  };
  const font = "font:14px system-ui,sans-serif;color:#fff;";
  const root = el("div", "pointer-events:none;");
  const btn =
    "min-height:44px;min-width:44px;padding:0 12px;border:1px solid rgba(255,255,255,.6);border-radius:8px;background:rgba(20,20,24,.82);color:#fff;font:inherit;pointer-events:auto;";
  // Under the loading picture (z-index 10) and clear of the top bar's own button (44px at 10px).
  const opener = el(
    "button",
    `${btn}${font}position:fixed;z-index:5;right:10px;top:calc(env(safe-area-inset-top) + 62px);`,
    "Time-lapse",
  );
  opener.type = "button";
  const panel = el(
    "div",
    `${font}position:fixed;z-index:5;left:0;right:0;bottom:0;display:none;flex-direction:column;gap:6px;max-height:60vh;padding:8px 10px max(8px,env(safe-area-inset-bottom));background:rgba(20,20,24,.88);pointer-events:auto;`,
  );
  const row1 = el("div", "display:flex;gap:6px;align-items:center;flex-wrap:wrap;");
  const row2 = el("div", "display:flex;gap:8px;align-items:center;");
  const caption = el("div", "min-height:1.3em;");
  const loading = el("div", "display:none;", "Loading the past");
  // Only the list and the card scroll: the rows above them, Close among them, always stay on screen.
  const more = el("div", "display:flex;flex-direction:column;gap:6px;min-height:0;overflow-y:auto;");
  const list = el("div", "display:none;flex-direction:column;gap:4px;");
  const card = el("div", "display:none;flex-direction:column;gap:2px;");
  const cardClose = el("button", `${btn}align-self:flex-start;`, "Close history");
  cardClose.type = "button";
  cardClose.addEventListener("click", () => tl.selectObject(null));
  const mk = (label: string, on: () => void) => {
    const b = el("button", btn, label);
    b.type = "button";
    b.addEventListener("click", on);
    return b;
  };
  const clockBtn = mk("Through the years", () => tl.setClock(tl.state.clock === "built" ? "years" : "built"));
  const playBtn = mk("Play", () => (tl.state.playing ? tl.pause() : tl.play()));
  const modeBtn = mk("Story time", () => tl.setMode(tl.state.mode === "story" ? "calendar" : "story"));
  const speed = el("select", btn);
  for (const v of SPEEDS) speed.append(new Option(`${v}x`, String(v)));
  speed.value = String(DEFAULT_SPEED);
  speed.setAttribute("aria-label", "Speed");
  speed.addEventListener("change", () => tl.setSpeed(Number(speed.value)));
  const close = mk("Close", () => tl.close());
  const slider = el("input", "flex:1;min-height:44px;pointer-events:auto;");
  slider.type = "range";
  slider.min = "0";
  slider.max = "1000";
  slider.addEventListener("input", () => {
    const v = Number(slider.value) / 1000;
    if (tl.state.clock === "built") tl.scrubTo(v);
    else {
      const range = tl.yearRange();
      if (range) tl.setYear(Math.round(range[0] + v * (range[1] - range[0])));
    }
  });
  row1.append(clockBtn, playBtn, modeBtn, speed, close);
  row2.append(slider);
  more.append(caption, loading, list, card);
  panel.append(row1, row2, more);
  opener.addEventListener("click", () => tl.open());
  root.append(panel, opener);
  parent.append(root);

  const body = doc.body;
  let listShown = "";
  const paint = () => {
    const s = tl.state;
    panel.style.display = s.open ? "flex" : "none";
    opener.style.display = s.open ? "none" : "";
    body.classList.toggle("timelapse-open", s.open);
    clockBtn.textContent = s.clock === "built" ? "Through the years" : "How we built it";
    const playable = s.clock === "built" || tl.canPlayYears();
    playBtn.style.display = speed.style.display = playable ? "" : "none";
    modeBtn.style.display = s.clock === "built" ? "" : "none";
    playBtn.textContent = s.playing ? "Pause" : "Play";
    modeBtn.textContent = s.mode === "story" ? "Story time" : "Calendar time";
    const years = s.clock === "years";
    slider.setAttribute("aria-label", years ? "Year" : "Moment in the town's story");
    const range = tl.yearRange();
    slider.disabled = years && !range;
    if (years) {
      const at =
        range && s.year !== null && range[1] > range[0] ? (s.year - range[0]) / (range[1] - range[0]) : 0;
      slider.value = String(Math.round(Math.min(1, Math.max(0, at)) * 1000));
    } else slider.value = String(Math.round(positionOfBeat(tl.beats, s.mode, s.cursor) * 1000));
    caption.textContent = years && s.year !== null ? `${s.year}. ${tl.yearNote()}` : s.caption;
    loading.style.display = s.loadingPast > 0 ? "" : "none";
    const found = tl.incarnations();
    list.style.display = found.length ? "flex" : "none";
    const listKey = found.map((f) => `${f.entityId}${f.state}${f.caption}`).join("|");
    if (listKey !== listShown) {
      listShown = listKey;
      list.replaceChildren(
        ...found.slice(0, SHOWN_INCARNATIONS).map((f) => {
          const b = el(
            "button",
            `${btn}text-align:left;`,
            `${f.state === "standing" ? "Stood" : "May have stood"}: ${f.caption}`,
          );
          b.type = "button";
          b.addEventListener("click", () => tl.selectObject(f.entityId));
          return b;
        }),
        ...(found.length > SHOWN_INCARNATIONS
          ? [el("div", "", `and ${found.length - SHOWN_INCARNATIONS} more`)]
          : []),
      );
    }
    const lines = tl.card();
    card.style.display = lines.length ? "flex" : "none";
    card.replaceChildren(
      ...lines.map((l) => el("div", "", `${l.caption}${l.relation ? `, ${l.relation} another` : ""}`)),
      ...(lines.length ? [cardClose] : []),
    );
    body.style.setProperty("--timelapse-height", s.open ? `${panel.offsetHeight}px` : "0px");
  };
  tl.listen(paint);
  paint();
  return () => {
    tl.close();
    body.classList.remove("timelapse-open");
    body.style.removeProperty("--timelapse-height");
    root.remove();
  };
}
