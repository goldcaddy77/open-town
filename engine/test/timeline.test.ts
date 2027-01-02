// The time-lapse's two clocks, over invented beats and an invented past sidecar. No browser, no network.
import { describe, expect, test } from "bun:test";
import {
  type BuildingYears,
  type DecodedBlob,
  LIVE_SEQ,
  type PastRow,
  stepCaption,
} from "@opentown/contracts";
import { LINEAGE_KINDS } from "../../core/src/privacy/firewall";
import { sweepOffset, visibleAt, WAVE_FULL } from "../src/render/time-texture";
import {
  type Beat,
  beatAtPosition,
  beatCaption,
  beatsOf,
  FAST_SPEEDS,
  HistoryLoader,
  historyCard,
  incarnationsIn,
  knownYears,
  LINEAGE_LABELS,
  MAX_PAST_READS,
  pastCaption,
  pastStateIn,
  positionOfBeat,
  SLOW_SPEEDS,
  shownAtSeq,
  stepPlay,
  stepYears,
  sweptMoment,
  TimeLapse,
} from "../src/ui/timeline";

const event = (seq: number, occurred_at: string, kind = "build", title = `Event ${seq}`) => ({
  seq,
  kind,
  title,
  occurred_at,
});
// Four beats: two close together in 1900, then 1950, then a late one in 2020. Spacing differs by clock.
const beats: Beat[] = beatsOf([
  event(100, "1900-03-01T00:00:00Z"),
  event(110, "1900-09-01T00:00:00Z"),
  event(200, "1950-06-01T00:00:00Z"),
  event(300, "2020-06-01T00:00:00Z"),
]);

const row = (id: number, fromMin: number, fromMax: number, toMin: number, toMax: number): PastRow => ({
  entity_id: id,
  valid_from_min: fromMin,
  valid_from_max: fromMax,
  valid_to_min: toMin,
  valid_to_max: toMax,
});
const blobOf = (past: PastRow[], lineage: DecodedBlob["lineage"] = []): DecodedBlob =>
  ({
    header: {} as DecodedBlob["header"],
    features: [],
    versions: [],
    obbs: [],
    past,
    lineage,
  }) as DecodedBlob;

describe("Clock 1: how we built it", () => {
  test("a version shows from its born_seq up to, never including, its died_seq", () => {
    expect(shownAtSeq(100, 200, 99)).toBe(false);
    expect(shownAtSeq(100, 200, 100)).toBe(true);
    expect(shownAtSeq(100, 200, 199)).toBe(true);
    expect(shownAtSeq(100, 200, 200)).toBe(false);
    // Standing today: died_seq is the live marker.
    expect(shownAtSeq(100, 0xffffffff, 4_000_000_000)).toBe(true);
  });

  test("story time gives every beat the same width, calendar time spaces them by date", () => {
    expect(beats.map((_, i) => beatAtPosition(beats, "story", i / 3))).toEqual([0, 1, 2, 3]);
    // At 45% of the calendar 1954 has come, so the 1950 beat is the one; story time is still on beat 1.
    expect(beatAtPosition(beats, "story", 0.45)).toBe(1);
    expect(beatAtPosition(beats, "calendar", 0.45)).toBe(2);
    expect(beatAtPosition(beats, "calendar", 0.05)).toBe(1);
    expect(beatAtPosition(beats, "calendar", 1)).toBe(3);
    expect(positionOfBeat(beats, "story", 2)).toBeCloseTo(2 / 3);
    expect(positionOfBeat(beats, "calendar", 0)).toBe(0);
    expect(positionOfBeat(beats, "calendar", 3)).toBe(1);
    // A fractional cursor (fast play) is a number on the slider, between its two beats.
    const [a, b] = [positionOfBeat(beats, "calendar", 1), positionOfBeat(beats, "calendar", 2)];
    expect(positionOfBeat(beats, "calendar", 1.5)).toBeCloseTo((a + b) / 2);
    expect(positionOfBeat(beats, "calendar", 0.167)).not.toBeNaN();
  });

  test("a position outside 0 to 1, or not a number, is held at the ends", () => {
    expect(beatAtPosition(beats, "story", -4)).toBe(0);
    expect(beatAtPosition(beats, "story", 9)).toBe(3);
    expect(beatAtPosition(beats, "calendar", Number.NaN)).toBe(0);
  });

  test("a slow step sweeps across the next beat's pack, the same way every time", () => {
    const a = stepPlay(beats, 0, 0.5, 1);
    expect(a).toMatchObject({ cursor: 0.5, crossed: 0, ended: false, seq: 110 });
    expect(a.wave).toBe(Math.floor(0.5 * WAVE_FULL));
    expect(stepPlay(beats, 0, 0.5, 1)).toEqual(a);
    expect(sweptMoment(beats, 2)).toEqual({ seq: 200, wave: WAVE_FULL });
    expect(sweptMoment(beats, 99)).toEqual({ seq: 300, wave: WAVE_FULL });
    expect(sweptMoment([], 1)).toEqual({ seq: 0, wave: WAVE_FULL });
  });

  test("a pack comes in gradually across a beat: a later wave offset shows later, and a walk shows all of it", () => {
    // Beats numbered 1 to 4: the pack born at beat 2 has ten versions, each with its own wave offset.
    const four = beatsOf([1, 2, 3, 4].map((n) => event(n, "2026-01-01T00:00:00Z")));
    const offsets = Array.from({ length: 10 }, (_, k) => sweepOffset(k, 2));
    const shown = (cursor: number) => {
      const m = sweptMoment(four, cursor);
      return offsets.filter((w) => visibleAt(2, 0xffffffff, m.seq, m.wave, w)).length;
    };
    const counts = [0, 0.25, 0.5, 0.75, 0.99, 1].map(shown);
    expect(counts[0]).toBe(0);
    expect(counts[counts.length - 1]).toBe(10);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    expect(new Set(counts).size).toBeGreaterThan(2);
    // The same version always gets the same offset; the town as first built gets none.
    expect(sweepOffset(3, 2)).toBe(sweepOffset(3, 2));
    expect(sweepOffset(3, 0)).toBe(0);
    // Offsets come in a few dozen steps, so the version table grows with colours and not with buildings.
    const steps = new Set(Array.from({ length: 5000 }, (_, k) => sweepOffset(k, 7)));
    expect(steps.size).toBeLessThanOrEqual(32);
    expect(steps.size).toBeGreaterThan(8);
  });

  test("at a speed of less than one beat a frame the cursor still moves: 1/60 s frames at every fast speed", () => {
    for (const speed of FAST_SPEEDS) {
      let at = stepPlay(beats, 0, speed, 0);
      let frames = 0;
      while (!at.ended && frames < 1000) {
        at = stepPlay(beats, at.cursor, speed, 1 / 60);
        frames++;
      }
      // Three beats to cross at `speed` beats a second: the end comes after about 3/speed seconds, never never.
      expect(at.ended).toBe(true);
      expect(frames).toBeLessThanOrEqual(Math.ceil((3 / speed) * 60) + 1);
    }
    const one = stepPlay(beats, 0, 10, 1 / 60);
    expect(one.cursor).toBeCloseTo(10 / 60);
    expect(one.seq).toBe(100);
  });

  test("a beat that is a historical correction says the record was corrected, not that the town changed", () => {
    const fixed = beatCaption({
      seq: 5,
      kind: "historical_correction",
      title: "Porch added",
      occurredAt: "2024-01-01T00:00:00Z",
      say: null,
    });
    expect(fixed).toContain("record was corrected in 2024");
    expect(fixed).toContain("not a change that year");
    // A release that does not word its steps still never shows the machine's own title.
    expect(beatCaption(beats[0]!)).toBe("The town changed (1900)");
  });
});

describe("Clock 2: through the years", () => {
  test("incarnations in a year are the ones that stood or may have, the sure ones first", () => {
    const b = blobOf([
      row(3, 1915, 1925, 1958, 1962),
      row(1, 1900, 1900, 1950, 1950),
      row(2, 1940, 1940, 1990, 1990),
    ]);
    expect(incarnationsIn([b], 1899)).toEqual([]);
    expect(incarnationsIn([b], 1945).map((i) => [i.entityId, i.state])).toEqual([
      [1, "standing"],
      [2, "standing"],
      [3, "standing"],
    ]);
    expect(incarnationsIn([b], 1960).map((i) => [i.entityId, i.state])).toEqual([
      [2, "standing"],
      [3, "maybe"],
    ]);
    expect(incarnationsIn([b], 1990)).toEqual([]);
    expect(incarnationsIn([b], 1945)[0]!.caption).toBe("Built 1900, gone 1950");
  });

  test("the years with dates are as wide as the dates, and nothing is made up when there are none", () => {
    expect(knownYears([])).toBeNull();
    expect(knownYears([blobOf([row(1, 0, LIVE_SEQ, 0, LIVE_SEQ)])])).toBeNull();
    expect(knownYears([blobOf([row(1, 1900, 1910, 1950, 1950), row(2, 0, LIVE_SEQ, 1990, 1995)])])).toEqual([
      1900, 1995,
    ]);
  });

  test("a past window says standing, maybe or gone, and is cut at its edges", () => {
    const known = row(1, 1920, 1920, 1962, 1962);
    expect(pastStateIn(known, 1919)).toBe("gone");
    expect(pastStateIn(known, 1920)).toBe("standing");
    expect(pastStateIn(known, 1961)).toBe("standing");
    expect(pastStateIn(known, 1962)).toBe("gone");
    const wide = row(2, 1915, 1925, 1958, 1962);
    expect(pastStateIn(wide, 1914)).toBe("gone");
    expect(pastStateIn(wide, 1920)).toBe("maybe");
    expect(pastStateIn(wide, 1930)).toBe("standing");
    expect(pastStateIn(wide, 1960)).toBe("maybe");
    expect(pastStateIn(wide, 1962)).toBe("gone");
    // Built date unknown: never claimed standing, gone at its end year.
    const unknownStart = row(3, 0, LIVE_SEQ, 1962, 1962);
    expect(pastStateIn(unknownStart, 1900)).toBe("maybe");
    expect(pastStateIn(unknownStart, 1962)).toBe("gone");
  });

  test("a caption gives the range it knows and says when it knows nothing", () => {
    expect(pastCaption(row(1, 1920, 1920, 1962, 1962))).toBe("Built 1920, gone 1962");
    expect(pastCaption(row(1, 1915, 1925, 1958, 1962))).toBe(
      "Built between 1915 and 1925, gone between 1958 and 1962",
    );
    expect(pastCaption(row(1, 0, LIVE_SEQ, 1962, 1962))).toBe("Gone 1962");
    expect(pastCaption(row(1, 0, LIVE_SEQ, 0, LIVE_SEQ))).toBe("Dates not known");
  });

  test("the lineage words are the publisher's, in its order", () => {
    expect(LINEAGE_LABELS.map((l) => l.replace(" ", "_"))).toEqual([...LINEAGE_KINDS]);
  });

  test("a History card lists the whole chain, oldest first, and survives a loop", () => {
    const a = blobOf(
      [row(1, 1900, 1900, 1950, 1950), row(2, 1950, 1950, 1990, 1990)],
      [
        { from_entity: 1, to_entity: 2, kind: 1 },
        { from_entity: 2, to_entity: 3, kind: 2 },
      ],
    );
    const b = blobOf([], [{ from_entity: 3, to_entity: 1, kind: 3 }]);
    const fromMiddle = historyCard([a], 2);
    expect(fromMiddle.map((l) => l.entityId)).toEqual([1, 2, 3]);
    expect(fromMiddle[0]).toMatchObject({ caption: "Built 1900, gone 1950", relation: "replaced by", to: 2 });
    expect(fromMiddle[2]).toMatchObject({ caption: "Standing today", relation: null });
    // Entity 3 points back at 1: each is listed once.
    expect(
      historyCard([a, b], 2)
        .map((l) => l.entityId)
        .sort(),
    ).toEqual([1, 2, 3]);
    expect(historyCard([a], 99).map((l) => l.entityId)).toEqual([99]);
  });
});

/** A read that waits until told, and records whether it was cancelled. */
function pendingReads() {
  const reads: {
    id: number;
    signal: AbortSignal;
    done: (b: DecodedBlob | null) => void;
    fail: (e: Error) => void;
  }[] = [];
  const readOne = (id: number, signal: AbortSignal) =>
    new Promise<DecodedBlob | null>((done, fail) => reads.push({ id, signal, done, fail }));
  return { reads, readOne };
}

describe("history loading", () => {
  test("a closed time-lapse, and an open Clock 1, read no history", () => {
    const p = pendingReads();
    const set: number[] = [];
    const tl = new TimeLapse({
      beats,
      today: () => 300,
      setSeq: (s) => set.push(s),
      readPast: p.readOne,
      pastSuperchunks: () => [1, 2],
    });
    tl.scrubTo(0.5);
    tl.play();
    expect(p.reads).toHaveLength(0);
    expect(set).toEqual([]);
    tl.open();
    tl.scrubTo(0);
    expect(tl.state).toMatchObject({ open: true, clock: "built", seq: 100 });
    expect(p.reads).toHaveLength(0);
  });

  test("opening Clock 2 reads each superchunk once and shows the loading indicator until they land", async () => {
    const p = pendingReads();
    const tl = new TimeLapse({
      beats,
      today: () => 300,
      setSeq: () => {},
      readPast: p.readOne,
      pastSuperchunks: () => [1, 2],
    });
    tl.open(1950);
    expect(tl.state).toMatchObject({ clock: "years", year: 1950, seq: 300, loadingPast: 2 });
    tl.setYear(1960);
    tl.setClock("years");
    expect(p.reads.map((r) => r.id)).toEqual([1, 2]);
    p.reads[0]!.done(blobOf([row(7, 1900, 1900, 1955, 1955)]));
    await Promise.resolve();
    expect(tl.state.loadingPast).toBe(1);
    expect(tl.selectObject(7)[0]).toMatchObject({ entityId: 7, caption: "Built 1900, gone 1955" });
    p.reads[1]!.done(null);
    await Promise.resolve();
    expect(tl.state.loadingPast).toBe(0);
  });

  test("a year never moves the scene: it stays at today's moment, including a year before any data", async () => {
    const p = pendingReads();
    const set: [number, number | undefined][] = [];
    // Beats dated when data was loaded, 2026, are not when anything was built.
    const loaded = beatsOf([1, 2, 3].map((n) => event(n, `2026-0${n * 3}-01T00:00:00Z`)));
    const tl = new TimeLapse({
      beats: loaded,
      today: () => 3,
      setSeq: (q, w) => set.push([q, w]),
      readPast: p.readOne,
      pastSuperchunks: () => [1],
    });
    tl.open(2005);
    expect(tl.state).toMatchObject({ year: 2005, seq: 3 });
    expect(tl.yearNote()).toBe("");
    expect(set.every(([q]) => q === 3)).toBe(true);
    p.reads[0]!.done(blobOf([row(7, 1990, 1990, 2010, 2010)]));
    await Promise.resolve();
    tl.setYear(1950);
    expect(tl.yearNote()).toContain("No dates are recorded for 1950, which is outside 1989 to 2010");
    tl.setYear(2005);
    expect(tl.yearNote()).toBe("1 building that is gone stood or may have stood in 2005.");
    expect(tl.incarnations()).toEqual([{ entityId: 7, state: "standing", caption: "Built 1990, gone 2010" }]);
    expect(set.every(([q]) => q === 3)).toBe(true);
    expect(tl.state.seq).toBe(3);
  });

  test("the year slider starts a year before the first date, and undated buildings are named in the note", async () => {
    const p = pendingReads();
    const tl = new TimeLapse({
      beats,
      today: () => 300,
      setSeq: () => {},
      readPast: p.readOne,
      pastSuperchunks: () => [1],
    });
    tl.open(1949);
    p.reads[0]!.done(blobOf([row(7, 0, LIVE_SEQ, 1950, 1950), row(8, 0, LIVE_SEQ, 1998, 1998)]));
    await Promise.resolve();
    expect(tl.yearRange()).toEqual([1949, 1998]);
    expect(tl.incarnations().map((i) => i.entityId)).toEqual([7, 8]);

    const q = pendingReads();
    const none = new TimeLapse({
      beats,
      today: () => 300,
      setSeq: () => {},
      readPast: q.readOne,
      pastSuperchunks: () => [1],
    });
    none.open(2005);
    q.reads[0]!.done(blobOf([row(9, 0, LIVE_SEQ, 0, LIVE_SEQ)]));
    await Promise.resolve();
    expect(none.yearNote()).toContain("one building");
    expect(none.yearNote()).toContain("may have stood");
  });

  test("a year with no dates anywhere says so, and a failed read is said", async () => {
    const p = pendingReads();
    const tl = new TimeLapse({
      beats,
      today: () => 300,
      setSeq: () => {},
      readPast: p.readOne,
      pastSuperchunks: () => [1],
    });
    tl.open(2005);
    p.reads[0]!.fail(new Error("503"));
    await Promise.resolve();
    expect(tl.state.failedPast).toBe(1);
    expect(tl.yearNote()).toBe(
      "No dates are recorded yet, so 2005 shows today's town. Some of the past could not be read.",
    );
  });

  test("a link's year opens Clock 2, moves it, and none leaves it; Clock 1 is left alone by a link with no year", () => {
    const tl = new TimeLapse({ beats, today: () => 300, setSeq: () => {}, thisYear: () => 2027 });
    tl.applyYear(null);
    expect(tl.state.open).toBe(false);
    tl.applyYear(1950);
    expect(tl.state).toMatchObject({ open: true, clock: "years", year: 1950 });
    tl.applyYear(1960);
    expect(tl.state.year).toBe(1960);
    tl.applyYear(null);
    expect(tl.state.open).toBe(false);
    tl.open();
    tl.applyYear(null);
    expect(tl.state).toMatchObject({ open: true, clock: "built" });
    tl.setClock("years");
    expect(tl.state.year).toBe(2027);
  });

  test("a newer release closes the controls and the next opening reads the new release's beats", () => {
    const set: number[] = [];
    let today = 300;
    const tl = new TimeLapse({ beats, today: () => today, setSeq: (q) => set.push(q) });
    tl.open();
    tl.scrubTo(0);
    today = 500;
    tl.replaceRelease({
      beats: beatsOf([event(400, "2030-01-01T00:00:00Z"), event(500, "2031-01-01T00:00:00Z")]),
    });
    expect(tl.state).toMatchObject({ open: false, seq: 500 });
    expect(set.at(-1)).toBe(500);
    tl.open();
    expect(tl.beats.map((b) => b.seq)).toEqual([400, 500]);
    expect(tl.state.cursor).toBe(1);
  });

  test("closing cancels what was still loading and returns to today's town", () => {
    const p = pendingReads();
    const set: number[] = [];
    const tl = new TimeLapse({
      beats,
      today: () => 300,
      setSeq: (s) => set.push(s),
      readPast: p.readOne,
      pastSuperchunks: () => [1, 2],
    });
    tl.open();
    tl.scrubTo(0);
    expect(set.at(-1)).toBe(100);
    tl.setClock("years");
    expect(set.at(-1)).toBe(300);
    tl.close();
    expect(p.reads.every((r) => r.signal.aborted)).toBe(true);
    expect(set.at(-1)).toBe(300);
    expect(tl.state).toMatchObject({ open: false, seq: 300, year: null, loadingPast: 0 });
    // A read that lands after the exit changes nothing and raises nothing.
    p.reads[0]!.done(blobOf([row(7, 1, 1, 2, 2)]));
    expect(tl.state.loadingPast).toBe(0);
    expect(tl.pastLoader).toBeNull();
    expect(tl.card()).toEqual([]);
  });

  test("a failed read is kept with its reason and tried again when wanted again", async () => {
    const p = pendingReads();
    const h = new HistoryLoader(p.readOne);
    h.want([4]);
    p.reads[0]!.fail(new Error("503 loading the past"));
    await Promise.resolve();
    expect(h.failed.get(4)).toBe("503 loading the past");
    expect(h.loading).toBe(0);
    h.want([4]);
    expect(p.reads).toHaveLength(2);
  });

  test("no more than a few reads run at once, and the rest start as each one lands", async () => {
    const p = pendingReads();
    const h = new HistoryLoader(p.readOne);
    h.want([1, 2, 3, 4, 5, 6]);
    expect(p.reads).toHaveLength(MAX_PAST_READS);
    expect(h.loading).toBe(6);
    p.reads[0]!.done(blobOf([]));
    await Promise.resolve();
    expect(p.reads.map((r) => r.id)).toEqual([1, 2, 3, 4, 5]);
    h.cancelAll();
    expect(h.loading).toBe(0);
    expect(p.reads.every((r) => r.id === 1 || r.signal.aborted)).toBe(true);
  });

  test("a superchunk no longer wanted is cancelled, and one already read is not read again", async () => {
    const p = pendingReads();
    const h = new HistoryLoader(p.readOne);
    h.want([1, 2]);
    p.reads[0]!.done(blobOf([]));
    await Promise.resolve();
    h.want([2, 3]);
    expect(p.reads[1]!.signal.aborted).toBe(false);
    expect(p.reads.map((r) => r.id)).toEqual([1, 2, 3]);
    h.want([3]);
    expect(p.reads[1]!.signal.aborted).toBe(true);
    h.want([1]);
    expect(h.started).toBe(3);
  });
});

describe("playing", () => {
  test("a fast frame that crosses many beats changes the scene once", () => {
    const set: number[] = [];
    const tl = new TimeLapse({ beats, today: () => 300, setSeq: (s) => set.push(s) });
    tl.open();
    set.length = 0;
    tl.scrubTo(0);
    tl.setSpeed(100);
    set.length = 0;
    tl.play();
    tl.tick(0.05);
    expect(set).toEqual([300]);
    expect(tl.state.playing).toBe(false);
  });

  test("a fast speed advances over many 1/60 s frames through the controller", () => {
    const tl = new TimeLapse({ beats, today: () => 300, setSeq: () => {} });
    tl.open();
    tl.scrubTo(0);
    tl.setSpeed(10);
    tl.play();
    let frames = 0;
    while (tl.state.playing && frames < 1000) {
      tl.tick(1 / 60);
      frames++;
    }
    expect(tl.state).toMatchObject({ playing: false, seq: 300 });
    expect(frames).toBeLessThan(30);
  });

  test("playing at the end starts again from the first beat, and a speed that is not offered is refused", () => {
    const tl = new TimeLapse({ beats, today: () => 300, setSeq: () => {} });
    tl.open();
    tl.setSpeed(3);
    expect(tl.state.speed).toBe(1);
    tl.play();
    expect(tl.state.cursor).toBe(0);
    expect(tl.state.playing).toBe(true);
  });

  test("a town with no beats opens, and stays at today's moment", () => {
    const set: number[] = [];
    const tl = new TimeLapse({ beats: [], today: () => 42, setSeq: (s) => set.push(s) });
    tl.open();
    tl.scrubTo(0.5);
    tl.play();
    expect(tl.state).toMatchObject({ seq: 42, playing: false });
  });
});

// ---- Clock 2 moves the buildings ----

const years: BuildingYears = {
  total: 6,
  undated: 1,
  years: [
    [1900, 1],
    [1950, 3],
    [2000, 1],
  ],
  doubtful: [[1950, 0, 1]],
};

function datedLapse(reads: number[] = []) {
  const years_: (number | null)[] = [];
  const seqs: number[] = [];
  const tl = new TimeLapse({
    beats,
    today: () => 300,
    setSeq: (q) => seqs.push(q),
    setYear: (y) => years_.push(y),
    thisYear: () => 2026,
    readPast: async (id) => {
      reads.push(id);
      return null;
    },
    pastSuperchunks: () => [1],
    buildingYears: years,
  });
  return { tl, years_, seqs };
}

describe("Clock 2 moves the buildings", () => {
  test("a link's year of 1900 opens the town in 1900, with the buildings put at it and the caption counting them", () => {
    const { tl, years_ } = datedLapse();
    tl.open(1900);
    expect(tl.state).toMatchObject({ open: true, clock: "years", year: 1900 });
    expect(years_.at(-1)).toBe(1900);
    expect(`${tl.state.year}. ${tl.yearNote()}`).toBe(
      "1900. 1 of 6 buildings stand. 1 building is drawn lighter because its year is estimated or not known. 1 building with no year is drawn but not counted. Roads, land, trees and poles stay as they are today.",
    );
    tl.setYear(1950);
    expect(years_.at(-1)).toBe(1950);
    tl.close();
    expect(years_.at(-1)).toBeNull();
  });

  test("with the controls closed a walk reads no past file and sets no year; Clock 1 sets none either", () => {
    const reads: number[] = [];
    const { tl, years_ } = datedLapse(reads);
    expect(reads).toEqual([]);
    expect(years_).toEqual([]);
    tl.open();
    tl.scrubTo(0.5);
    expect(reads).toEqual([]);
    expect(years_.every((y) => y === null)).toBe(true);
  });

  test("the slider runs from the town's first year to now, and Play takes about 40 seconds at 1x and rises the new ones with a wave", () => {
    const { tl, years_ } = datedLapse();
    tl.open(2026);
    expect(tl.yearRange()).toEqual([1900, 2026]);
    const end = stepYears([1900, 2026], 1900, 1, 40);
    expect(end).toMatchObject({ year: 2026, ended: true });
    const half = stepYears([1900, 2026], 1900, 1, 20.5);
    expect(half.year).toBe(1964);
    expect(half.wave).toBeGreaterThan(0);
    expect(half.wave).toBeLessThan(WAVE_FULL);
    // A fast speed stands on the whole year.
    expect(stepYears([1900, 2026], 1900, 10, 1.5).wave).toBe(WAVE_FULL);
    tl.play();
    expect(tl.state.playing).toBe(true);
    for (let i = 0; i < 40 * 60; i++) {
      tl.tick(1 / 60);
    }
    expect(tl.state).toMatchObject({ playing: false, year: 2026 });
    expect(years_.length).toBeGreaterThan(50);
  });

  test("no caption holds a pack's short name, a version, a hash or the word release", () => {
    const titles = [
      "core-estimates 0.0.0-us-ma-arlington.daf7af9e8f625216 (2026)",
      "ma-arlington-assessor 1.0.1",
      "release 2",
      "ma-arlington-trees 3.2.0",
    ];
    const made = beatsOf([
      {
        ...event(1, "2026-01-01T00:00:00Z", "pack_ingest", titles[0]),
        caption: stepCaption("pack_ingest", [{ kind: "tree", count: 14469 }])!,
      },
      {
        ...event(2, "2026-02-01T00:00:00Z", "pack_ingest", titles[1]),
        caption: stepCaption("pack_ingest", [{ kind: "building", count: 18480 }])!,
      },
      {
        ...event(3, "2026-03-01T00:00:00Z", "era_upgrade", titles[2]),
        caption: stepCaption("era_upgrade", [])!,
      },
      event(4, "2026-04-01T00:00:00Z", "historical_correction", titles[3]),
    ]);
    expect(made.map(beatCaption)).toEqual([
      "Added 14,469 trees (2026)",
      "Added 18,480 buildings (2026)",
      "Improved how the town looks (2026)",
      "The town's record was corrected in 2026; this is not a change that year",
    ]);
    // Also for a release from before the steps were worded.
    const old = beatsOf(titles.map((t, i) => event(i + 1, "2026-01-01T00:00:00Z", "pack_ingest", t)));
    for (const c of [...made, ...old].map(beatCaption)) {
      for (const t of titles) expect(c).not.toContain(t);
      expect(c.toLowerCase()).not.toContain("release");
      expect(c).not.toMatch(/\d+\.\d+\.\d+|[0-9a-f]{12,}/);
    }
  });

  test("a step with nothing visible in it is not shown", () => {
    const steps = beatsOf([
      { ...event(1, "2026-01-01T00:00:00Z"), caption: "Added 5 trees" },
      event(2, "2026-02-01T00:00:00Z", "pack_ingest", "parcels 1.0.0"),
      { ...event(3, "2026-03-01T00:00:00Z"), caption: "Improved how the town looks" },
    ]);
    expect(steps.map((b) => b.seq)).toEqual([1, 3]);
    // A release that words nothing keeps every step, and says only that the town changed.
    expect(beatsOf([event(1, "2026-01-01T00:00:00Z"), event(2, "2026-02-01T00:00:00Z")]).length).toBe(2);
  });
});
