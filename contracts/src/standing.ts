// When a building starts to stand, for the "Through the years" clock only. The year rides in the 16 spare bits of a
// version row's `flags` (no new field, no new format version), so it reaches the street, middle and rough files alike
// and the page reads it from the time texture it already holds:
//
//   bits 0..11  the year it starts to stand, as years since 999 (0: no year is known)
//   bit 12      the year is an estimate, or a window of years rather than one
//   bit 13      the version is a building: roads, land, trees and poles never carry it, so the year never moves them
import { z } from "zod";

export const STANDING_YEAR_MASK = 0xfff;
export const STANDING_ESTIMATED = 0x1000;
export const STANDING_BUILDING = 0x2000;
/** The year a stored year of 1 stands for, less one. */
export const STANDING_YEAR_BASE = 999;
/** The latest year a row can hold. */
export const STANDING_LAST_YEAR = STANDING_YEAR_BASE + STANDING_YEAR_MASK;

/** When a building starts to stand: a year, or null when none is recorded. */
export interface Standing {
  year: number | null;
  /** The year is a guess, or one of several the record allows. */
  estimated: boolean;
}

const wholeYear = (y: unknown): y is number =>
  typeof y === "number" && Number.isInteger(y) && y > STANDING_YEAR_BASE && y <= STANDING_LAST_YEAR;

/**
 * The year a building starts to stand. A recorded window of years (`from` to `to`, both inclusive) says so and wins
 * over the building's own `built.year`; a window of more than one year is an estimate and starts at its first year.
 * With neither, the building has no year, and none is made up.
 */
export function standingFrom(
  built: { year: unknown; estimated: boolean } | null,
  window: { from: number; to: number } | null,
): Standing {
  if (window && wholeYear(window.from) && wholeYear(window.to) && window.from <= window.to)
    return { year: window.from, estimated: window.from !== window.to };
  if (built && wholeYear(built.year)) return { year: built.year, estimated: built.estimated };
  return { year: null, estimated: false };
}

/** The 16 bits of a building's version row. */
export function packStanding(s: Standing): number {
  const year = s.year !== null && wholeYear(s.year) ? s.year - STANDING_YEAR_BASE : 0;
  return STANDING_BUILDING | (year && s.estimated ? STANDING_ESTIMATED : 0) | year;
}

export function unpackStanding(flags: number): { building: boolean } & Standing {
  const stored = flags & STANDING_YEAR_MASK;
  return {
    building: (flags & STANDING_BUILDING) !== 0,
    year: stored ? stored + STANDING_YEAR_BASE : null,
    estimated: (flags & STANDING_ESTIMATED) !== 0,
  };
}

/**
 * What one version looks like in a calendar year: the rule the shaders apply, for a test and for the caption.
 * A building is drawn from its year on, and drawn lighter when that year is an estimate or there is none (it is then
 * drawn in every year, because nothing says it was not standing). Anything else is never moved by the year.
 */
export function standingIn(flags: number, year: number): { drawn: boolean; light: boolean } {
  const s = unpackStanding(flags);
  if (!s.building) return { drawn: true, light: false };
  if (s.year === null) return { drawn: true, light: true };
  return { drawn: s.year <= year, light: s.estimated };
}

/** How many buildings start to stand in each year, for the caption: a release carries it so a walk fetches nothing more. */
export const BuildingYears = z.object({
  total: z.number().int(),
  /** Buildings with no year. */
  undated: z.number().int(),
  /** Each year that has buildings starting in it, oldest first: the year, how many are certain, how many estimated. */
  years: z.array(z.tuple([z.number().int(), z.number().int(), z.number().int()])),
});
export type BuildingYears = z.infer<typeof BuildingYears>;

export function tallyBuildingYears(all: readonly Standing[]): BuildingYears {
  const by = new Map<number, [number, number]>();
  let undated = 0;
  for (const s of all) {
    if (s.year === null) {
      undated++;
      continue;
    }
    const row = by.get(s.year) ?? [0, 0];
    row[s.estimated ? 1 : 0]++;
    by.set(s.year, row);
  }
  return {
    total: all.length,
    undated,
    years: [...by].sort((a, b) => a[0] - b[0]).map(([y, [sure, est]]) => [y, sure, est]),
  };
}

export interface YearCounts {
  /** Buildings standing in the year. */
  standing: number;
  total: number;
  /** Buildings drawn lighter in the year: those whose year is an estimate and those with none. */
  light: number;
}

export function countsIn(t: BuildingYears, year: number): YearCounts {
  let standing = 0;
  let estimated = 0;
  for (const [y, sure, est] of t.years) {
    if (y > year) break;
    standing += sure + est;
    estimated += est;
  }
  return { standing, total: t.total, light: estimated + t.undated };
}

/** The first year any building starts to stand, or null when none has a year. */
export const firstYearOf = (t: BuildingYears): number | null => t.years[0]?.[0] ?? null;

const count = (n: number) => n.toLocaleString("en-US");
const noun = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`;

/** "6,210 of 18,480 buildings stand." and what is drawn lighter, and that the rest stays as it is today. */
export function yearFacts(t: BuildingYears, year: number): string {
  const c = countsIn(t, year);
  const lines = [
    `${count(c.standing)} of ${noun(c.total, "building", "buildings")} ${c.total === 1 ? "stands" : "stand"}.`,
  ];
  if (c.light)
    lines.push(
      `${noun(c.light, "building is", "buildings are")} drawn lighter because ${c.light === 1 ? "its year is" : "their years are"} estimated or not known.`,
    );
  lines.push("Roads, land, trees and poles stay as they are today.");
  return lines.join(" ");
}

/** "1924. 6,210 of 18,480 buildings stand. ..." */
export const yearCaption = (t: BuildingYears, year: number): string => `${year}. ${yearFacts(t, year)}`;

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
export function stepCaption(kind: string, added: readonly Added[]): string | null {
  const said = addedCaption(added);
  if (said) return said;
  return kind === LOOK_STEP_KIND ? "Improved how the town looks" : null;
}
