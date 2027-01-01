// The window rules for a house nobody has described: how wide a window is, how many bays a wall gets, whether
// two windows are paired, and the sash pattern, from the house's age and style. The house's own key decides
// between the choices a period allows, so two neighbours of one age differ and a rebuild gives the same again.
// The rules (the period by style and year, the width and pairing per period, the sash patterns) follow the open
// house-detail rules credited in NOTICE.md; none of that project's measured houses or data is carried.
/** What the window rules read about one house. */
export interface WindowLook {
  /** Year built, when a source gives one. */
  year: number | null;
  /** The assessor style text, when a source gives one. */
  style: string | null;
  /** The building's stable key: the same house always picks the same choices. */
  key: string;
}

export type Period =
  | "federal"
  | "greek"
  | "italianate"
  | "queenanne"
  | "threedecker"
  | "colonial"
  | "apartment"
  | "tudor"
  | "postwar"
  | "modern";

/** The housing-stock period from the style text and the year. */
export function periodOf(style: string | null, year: number | null): Period {
  const s = (style ?? "").toUpperCase();
  const y = year && year > 0 ? year : 0;
  if (/MODERN|CONTEMP|CONDO-?MID|OFFICE|LAB/.test(s) || y >= 1970) return "modern";
  if (/TUDOR/.test(s)) return "tudor";
  if (/THREE|DECKER|3-DECK|TRIPLE/.test(s)) return "threedecker";
  if (/COLONIAL|CAPE|GARRISON|GEORGIAN|FEDERAL/.test(s)) return y && y < 1830 ? "federal" : "colonial";
  if (/GREEK/.test(s)) return "greek";
  if (/ITALIAN|MANSARD|EMPIRE/.test(s)) return "italianate";
  if (/QUEEN|SHINGLE|STICK/.test(s)) return "queenanne";
  if (/APART|MULT|ROW|TENEMENT|>8|4-8/.test(s))
    return y && y < 1885 ? "italianate" : y && y < 1945 ? "apartment" : y && y < 1970 ? "postwar" : "modern";
  if (!y) return /VICTORIAN/.test(s) ? "queenanne" : "threedecker";
  if (y < 1830) return "federal";
  if (y < 1858) return "greek";
  if (y < 1885) return "italianate";
  if (y < 1912) return /VICTORIAN/.test(s) || y < 1895 ? "queenanne" : "threedecker";
  if (y < 1945) return "colonial";
  return "postwar";
}

/** Lites per sash ("upper/lower"), the choices each period has. `undefined` is one field of glass. */
const SASH: Record<Period, readonly (string | undefined)[]> = {
  federal: ["9/9", "6/6"],
  greek: ["6/6"],
  italianate: ["2/2", "1/1"],
  queenanne: ["9/1", "1/1", "2/1"],
  threedecker: ["1/1", "2/1", "3/1"],
  colonial: ["6/1", "6/6", "4/1"],
  apartment: ["1/1", "2/2", "3/1"],
  tudor: ["6/6"],
  postwar: [undefined, "1/1", "2/1"],
  modern: [undefined, "1/1", "2/2"],
};

/** How wide the period's window is against the plain one, and how far apart its bays sit against the setting. */
const WIDTH: Record<Period, number> = {
  federal: 0.9,
  greek: 0.95,
  italianate: 1.1,
  queenanne: 1.0,
  threedecker: 1.0,
  colonial: 1.0,
  apartment: 1.1,
  tudor: 0.9,
  postwar: 1.05,
  modern: 1.2,
};
const SPACING: Record<Period, number> = {
  federal: 1.0,
  greek: 1.0,
  italianate: 1.05,
  queenanne: 1.15,
  threedecker: 1.0,
  colonial: 1.0,
  apartment: 1.0,
  tudor: 1.1,
  postwar: 1.15,
  modern: 1.3,
};
/** The share of a period's houses that pair two windows under one head, on a wall wide enough. */
const PAIR_SHARE: Record<Period, number> = {
  federal: 0,
  greek: 0,
  italianate: 0,
  queenanne: 0,
  threedecker: 1,
  colonial: 1,
  apartment: 1,
  tudor: 0,
  postwar: 0.5,
  modern: 0.3,
};
/** Widths and spacings (never closer than the plain rule puts bays, so the rules add no windows) a house's key chooses between, within its period. */
const WIDTH_CHOICES = [0.9, 1, 1.1] as const;
const SPACING_CHOICES = [1, 1.1, 1.2] as const;
/**
 * A wall at least this long, metres, holds paired windows. This threshold is this project's own (the open rules
 * test the width of one bay, in another unit); it is set so a paired wall still has two or more openings.
 */
const PAIR_WALL_M = 7.5;
/** The widest a window of one bay gets before the age factor moves it a little (at most 1.155 m after), metres. */
const MAX_SINGLE_M = 1.1;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** A fixed stream of numbers in [0, 1) from a text: the same text, the same numbers. */
function stream(seed: string): () => number {
  let a = hash(seed) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The windows of one wall: how many bays, how wide each window is, how many units, and its sash. */
export interface WallWindows {
  bays: number;
  w: number;
  units: number;
  lites?: string;
}

/**
 * The windows for a wall `len` metres long. Without a look this is the plain rule every house had: one bay
 * each `bay_m`, a window 0.6 of the bay wide and at most 1 m, one unit, no sash pattern.
 */
export function wallWindows(look: WindowLook | undefined, len: number, bay_m: number): WallWindows {
  if (!look) {
    const bays = Math.max(1, Math.round(len / bay_m));
    return { bays, w: Math.min(1, (len / bays) * 0.6), units: 1 };
  }
  const period = periodOf(look.style, look.year);
  const r = stream(`${look.key}|${period}|${look.year ?? 0}sash`);
  const sash = SASH[period][Math.floor(r() * SASH[period].length)];
  const widthChoice = WIDTH_CHOICES[Math.floor(r() * WIDTH_CHOICES.length)]!;
  const spacingChoice = SPACING_CHOICES[Math.floor(r() * SPACING_CHOICES.length)]!;
  const pairs = r() < PAIR_SHARE[period];
  // A few years of age move the window a little: two houses of one period and one key choice still differ.
  const age = look.year && look.year > 0 ? 0.95 + (look.year % 11) * 0.01 : 1;
  const plainBays = Math.max(1, Math.round(len / (bay_m * SPACING[period] * spacingChoice)));
  const bayW = len / plainBays;
  // The jitter comes after the cap, so a wide window is not flattened to one width.
  const single = Math.min(bayW * 0.8, Math.min(MAX_SINGLE_M, bayW * 0.6 * WIDTH[period] * widthChoice) * age);
  // Pairing takes two bays' windows into one opening, so a paired wall has half the openings.
  const paired = pairs && len >= PAIR_WALL_M && plainBays >= 4;
  const bays = paired ? Math.max(1, Math.round(plainBays / 2)) : plainBays;
  return {
    bays,
    w: paired ? Math.min((len / bays) * 0.75, 2 * single + 0.1) : single,
    units: paired ? 2 : 1,
    ...(sash ? { lites: sash } : {}),
  };
}

/** Bars (mullions, rails, muntins) a window draws: each costs two triangles on every device. Mirrors the window builder. */
export function barsOf(lites: string | undefined, units: number): number {
  let bars = Math.max(0, units - 1);
  const m = lites ? /^(\d{1,2})(?:\/(\d{1,2}))?$/.exec(lites.trim()) : null;
  if (!m) return bars;
  const fields = m[2] === undefined ? [Number(m[1])] : [Number(m[1]), Number(m[2])];
  if (fields.length === 2) bars += 1;
  for (const n of fields) {
    const rows = Math.max(1, Math.floor(Math.sqrt(n)));
    bars += (Math.ceil(n / rows) - 1) * units + (rows - 1);
  }
  return bars;
}
