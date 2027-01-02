// When a building starts to stand, for the "Through the years" clock only. The year rides in the 16 spare bits of a
// version row's `flags` (no new field, no new format version), so it reaches the street, middle and rough files alike
// and the page reads it from the time texture it already holds:
//
//   bits 0..10  the year it starts to stand, as years since 999 (0: no year is known)
//   bits 11..13 how long the year stays in doubt: 0 it is certain, 1..6 it is certain once that many years
//               (1, 2, 5, 10, 20, 50 at most) have passed, 7 it is in doubt until today
//   bit 14      the version is a building: roads, land, trees and poles never carry it, so the year never moves them
import { z } from "zod";

export const STANDING_YEAR_MASK = 0x7ff;
export const STANDING_DOUBT_SHIFT = 11;
export const STANDING_DOUBT_MASK = 0x7;
export const STANDING_BUILDING = 0x4000;
/** The doubt code of a building that is in doubt until today. */
export const STANDING_DOUBT_UNTIL_NOW = 7;
/** Years of doubt for codes 0 to 6; a longer doubt is stored as "until today", which only ever errs towards lighter. */
export const STANDING_DOUBT_YEARS = [0, 1, 2, 5, 10, 20, 50] as const;
/** The year a stored year of 1 stands for, less one. */
export const STANDING_YEAR_BASE = 999;
/** The latest year a row can hold. */
export const STANDING_LAST_YEAR = STANDING_YEAR_BASE + STANDING_YEAR_MASK;

/** When a building starts to stand: a year, or null when none is recorded. */
export interface Standing {
  year: number | null;
  /** The year from which it certainly stands (the last year of its window), or null when it is in doubt until today. */
  settledIn: number | null;
}

const wholeYear = (y: unknown): y is number =>
  typeof y === "number" && Number.isInteger(y) && y > STANDING_YEAR_BASE && y <= STANDING_LAST_YEAR;

/**
 * The year a building starts to stand. A recorded window of years (`from` to `to`, both inclusive) says so and wins
 * over the building's own `built.year`: it starts at its first year and is certain from its last. A `built.year` that
 * is an estimate is in doubt until today. With neither, the building has no year, and none is made up.
 */
export function standingFrom(
  built: { year: unknown; estimated: boolean } | null,
  window: { from: number; to: number } | null,
): Standing {
  if (window && wholeYear(window.from) && wholeYear(window.to) && window.from <= window.to)
    return { year: window.from, settledIn: window.to };
  if (built && wholeYear(built.year))
    return { year: built.year, settledIn: built.estimated ? null : built.year };
  return { year: null, settledIn: null };
}

/** The doubt code that covers at least the years between the start and the year it is certain. */
function doubtCode(s: Standing): number {
  if (s.year === null || s.settledIn === null) return STANDING_DOUBT_UNTIL_NOW;
  const span = Math.max(0, s.settledIn - s.year);
  const code = STANDING_DOUBT_YEARS.findIndex((y) => y >= span);
  return code < 0 ? STANDING_DOUBT_UNTIL_NOW : code;
}

/** The 16 bits of a building's version row. */
export function packStanding(s: Standing): number {
  const year = s.year !== null && wholeYear(s.year) ? s.year - STANDING_YEAR_BASE : 0;
  return STANDING_BUILDING | (doubtCode(s) << STANDING_DOUBT_SHIFT) | year;
}

export function unpackStanding(flags: number): { building: boolean } & Standing {
  const stored = flags & STANDING_YEAR_MASK;
  const code = (flags >> STANDING_DOUBT_SHIFT) & STANDING_DOUBT_MASK;
  const year = stored ? stored + STANDING_YEAR_BASE : null;
  return {
    building: (flags & STANDING_BUILDING) !== 0,
    year,
    settledIn: year === null || code === STANDING_DOUBT_UNTIL_NOW ? null : year + STANDING_DOUBT_YEARS[code]!,
  };
}

/** Whether a year is still in doubt in `year`, when today is `now`: it is not once the year is certain, and not today. */
const inDoubt = (settledIn: number | null, year: number, now: number): boolean =>
  year < now && (settledIn === null || year < settledIn);

/**
 * What one version looks like in a calendar year: the rule the shaders apply, for a test and for the caption.
 * A building is drawn from its year on, and drawn lighter while its year is still in doubt (an estimate, a window
 * of years, or none at all, when it is drawn in every year because nothing says it was not standing). Nothing is
 * lighter in the current year, when every building published stands. Anything else is never moved by the year.
 */
export function standingIn(flags: number, year: number, now: number): { drawn: boolean; light: boolean } {
  const s = unpackStanding(flags);
  if (!s.building) return { drawn: true, light: false };
  if (s.year === null) return { drawn: true, light: inDoubt(null, year, now) };
  const drawn = s.year <= year;
  return { drawn, light: drawn && inDoubt(s.settledIn, year, now) };
}

/** How many buildings start to stand in each year, for the caption: a release carries it so a walk fetches nothing more. */
export const BuildingYears = z.object({
  total: z.number().int(),
  /** Buildings with no year. */
  undated: z.number().int(),
  /** Each year that has buildings starting in it, oldest first: the year and how many. */
  years: z.array(z.tuple([z.number().int(), z.number().int()])),
  /** The buildings whose year is in doubt: the year they start, the year they are certain (0: not until today), how many. */
  doubtful: z.array(z.tuple([z.number().int(), z.number().int(), z.number().int()])),
});
export type BuildingYears = z.infer<typeof BuildingYears>;

/** Tallies what the shaders will draw, so the caption and the picture cannot disagree. */
export function tallyBuildingYears(all: readonly Standing[]): BuildingYears {
  const started = new Map<number, number>();
  const doubtful = new Map<string, [number, number, number]>();
  let undated = 0;
  for (const given of all) {
    const s = unpackStanding(packStanding(given));
    if (s.year === null) {
      undated++;
      continue;
    }
    started.set(s.year, (started.get(s.year) ?? 0) + 1);
    if (s.settledIn === s.year) continue;
    const key = `${s.year}/${s.settledIn ?? 0}`;
    const row = doubtful.get(key) ?? [s.year, s.settledIn ?? 0, 0];
    row[2]++;
    doubtful.set(key, row);
  }
  return {
    total: all.length,
    undated,
    years: [...started].sort((x, y) => x[0] - y[0]),
    doubtful: [...doubtful.values()].sort((x, y) => x[0] - y[0] || x[1] - y[1]),
  };
}

export interface YearCounts {
  /** Buildings standing in the year. */
  standing: number;
  total: number;
  /** Buildings drawn lighter in the year. */
  light: number;
  /** Buildings with no year: drawn in the year, but not counted as standing, unless it is the current year. */
  uncounted: number;
}

/** What a year shows, when today is `now`: in the current year every building stands and none is lighter. */
export function countsIn(t: BuildingYears, year: number, now: number): YearCounts {
  if (year >= now) return { standing: t.total, total: t.total, light: 0, uncounted: 0 };
  let standing = 0;
  for (const [y, n] of t.years) {
    if (y > year) break;
    standing += n;
  }
  let light = t.undated;
  for (const [from, settled, n] of t.doubtful)
    if (from <= year && (settled === 0 || year < settled)) light += n;
  return { standing, total: t.total, light, uncounted: t.undated };
}

/** The first year any building starts to stand, or null when none has a year. */
export const firstYearOf = (t: BuildingYears): number | null => t.years[0]?.[0] ?? null;

const count = (n: number) => n.toLocaleString("en-US");
const noun = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`;

/** "6,210 of 18,480 buildings stand." and what is drawn lighter, and that the rest stays as it is today. */
export function yearFacts(t: BuildingYears, year: number, now: number): string {
  const c = countsIn(t, year, now);
  const lines = [
    `${count(c.standing)} of ${noun(c.total, "building", "buildings")} ${c.total === 1 ? "stands" : "stand"}.`,
  ];
  if (c.light)
    lines.push(
      `${noun(c.light, "building is", "buildings are")} drawn lighter because ${c.light === 1 ? "its year is" : "their years are"} estimated or not known.`,
    );
  if (c.uncounted)
    lines.push(
      `${noun(c.uncounted, "building with no year is", "buildings with no year are")} drawn but not counted.`,
    );
  lines.push("Roads, land, trees and poles stay as they are today.");
  return lines.join(" ");
}

/** "1924. 6,210 of 18,480 buildings stand. ..." */
export const yearCaption = (t: BuildingYears, year: number, now: number): string =>
  `${year}. ${yearFacts(t, year, now)}`;

// ---- The other clock's captions ----

/** The things a step can add that anyone can see in the town, in the words a person uses. */
export const VISIBLE_KINDS: Readonly<Record<string, readonly [string, string]>> = {
  building: ["building", "buildings"],
  tree: ["tree", "trees"],
  pole: ["pole", "poles"],
  road: ["road", "roads"],
};

export interface Added {
  kind: string;
  count: number;
}

/**
 * What one step of the story says, in plain words: "Added 14,469 trees". Only things a person can see are named; a
 * step that adds none has no caption and is left out of the story. Never a pack's short name, version or number.
 */
export function addedCaption(added: readonly Added[]): string | null {
  const parts: string[] = [];
  for (const a of [...added].sort((x, y) => x.kind.localeCompare(y.kind))) {
    const words = VISIBLE_KINDS[a.kind];
    if (words && a.count > 0) parts.push(noun(a.count, words[0], words[1]));
  }
  if (!parts.length) return null;
  return `Added ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0]}`;
}

/** A release's own step raises how the town looks, which anyone can see; it names no number of things. */
export const LOOK_STEP_KIND = "era_upgrade";

/** The caption of one step of the story, or null when nothing in it can be seen (the step is then left out). */
export function stepCaption(kind: string, added: readonly Added[], lookChanged = true): string | null {
  const said = addedCaption(added);
  if (said) return said;
  return kind === LOOK_STEP_KIND && lookChanged ? "Improved how the town looks" : null;
}

/**
 * The captions of every step, oldest first (`null` for a step with nothing to see). A pack version's things are
 * counted once, in the first step that names it: its later steps (links, corrections) repeat none of them. A release's
 * step speaks of the look only when the era level differs from the step before, for a release that leaves it as it was
 * changes nothing anyone can see.
 */
export function stepCaptions(
  steps: readonly { kind: string; era_level: number; pack_version_id: string | null }[],
  addedBy: ReadonlyMap<string, readonly Added[]>,
): (string | null)[] {
  const counted = new Set<string>();
  let before: number | null = null;
  return steps.map((s) => {
    let added: readonly Added[] = [];
    if (s.pack_version_id && !counted.has(s.pack_version_id)) {
      counted.add(s.pack_version_id);
      added = addedBy.get(s.pack_version_id) ?? [];
    }
    const lookChanged = before !== null && before !== s.era_level;
    before = s.era_level;
    return stepCaption(s.kind, added, lookChanged);
  });
}
