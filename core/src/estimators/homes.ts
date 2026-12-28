// The homes in one building: number, unit and storeys each, from the per-home records linked to it
// and the address points inside it, and which part of the front each home has. The numbers and
// storeys are what the records say; how the homes sit in the building (side by side or one above
// the other) and which side each is on are estimated from the storeys and from the neighbours'
// numbers along the street, and say so. Generic: no street, town or numbering scheme is named.

/** One per-home record linked to the building (a property roll row). */
export interface HomeRecord {
  number: string | null;
  unit: string | null;
  storeys: number | null;
  type: string | null;
}

/** An address point: inside the building, or a neighbour on the same street. */
export interface AddressPoint {
  /** The full number as written, e.g. "22-24" or "10A". */
  number_label: string | null;
  number: number | null;
  street: string | null;
  /** Local metres. */
  e: number;
  n: number;
}

export interface HomesInput {
  ring: [number, number][];
  front_bearing_deg: number | null;
  /** The building's own storeys (estimated or recorded), when known. */
  storeys: number | null;
  records: HomeRecord[];
  inside: AddressPoint[];
  neighbours: AddressPoint[];
}

export interface Home {
  /** The house number this home answers to, e.g. "24" or "10A". */
  number: string;
  unit: string | null;
  /** The full address, e.g. "24 ELM ST". */
  label: string;
  storeys: number | null;
  type: string | null;
  /**
   * The share of the front this home has, as [from, to] in 0..1 along `axis_bearing_deg`, or null
   * when the homes are one above the other. Estimated.
   */
  span: [number, number] | null;
}

export interface Homes {
  arrangement: "single" | "side_by_side" | "stacked";
  /** True bearing of the front's run, 90 degrees clockwise from the facing; spans run along it. */
  axis_bearing_deg: number | null;
  homes: Home[];
  /** What is estimated about this value, for the inspect panel. */
  estimated: ("arrangement" | "span" | "number")[];
}

/** "22-24" to ["22", "24"], "10-10A" to ["10", "10A"], "7" to ["7"], "12 1/2" kept whole. */
export function splitNumbers(label: string | null | undefined): string[] {
  if (!label) return [];
  const parts = label
    .split(/\s*[-&,]\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  // Only split when every part looks like a house number; otherwise the label is one number.
  if (parts.length > 1 && parts.every((p) => /^\d+[A-Za-z]?$/.test(p))) return parts;
  return [label.trim()];
}

const numeric = (s: string): number | null => {
  const m = /^(\d+)/.exec(s);
  return m ? Number(m[1]) : null;
};

/** Numeric part, then any suffix: 2 < 10 < 10A < 12. */
function byNumber(a: string, b: string): number {
  const na = numeric(a) ?? Number.POSITIVE_INFINITY;
  const nb = numeric(b) ?? Number.POSITIVE_INFINITY;
  return na - nb || a.localeCompare(b);
}

const norm = (s: string | null | undefined) => (s ?? "").trim().toUpperCase();

export function estimateHomes(input: HomesInput): Homes | null {
  const street = input.inside.find((p) => p.street)?.street ?? null;
  const tokens = [...new Set(input.inside.flatMap((p) => splitNumbers(p.number_label)))];
  const tokenSet = new Set(tokens.map(norm));
  const estimated = new Set<Homes["estimated"][number]>();

  // Records that belong to this building: the ones whose numbers it carries. A building with no
  // address point inside carries no homes (a garage, or a house the records cannot place).
  if (!tokens.length) return null;
  const mine = input.records.filter((r) => {
    const rt = splitNumbers(r.number).map(norm);
    return rt.some((t) => tokenSet.has(t)) || (r.unit !== null && tokenSet.has(norm(r.unit)));
  });

  const homes: Omit<Home, "label" | "span">[] = [];
  for (const r of mine) {
    const rt = splitNumbers(r.number);
    if (r.unit && tokenSet.has(norm(r.unit))) {
      // A unit named by its own house number (a range "5-7", units 5 and 7).
      homes.push({ number: r.unit.trim(), unit: null, storeys: r.storeys, type: r.type });
    } else if (rt.length === 1) {
      homes.push({ number: rt[0]!, unit: r.unit?.trim() || null, storeys: r.storeys, type: r.type });
    } else {
      // One record for the whole range: one home per number, the split estimated. The record's
      // storeys describe the building, not each home.
      estimated.add("number");
      for (const t of rt.filter((x) => tokenSet.has(norm(x))))
        homes.push({ number: t, unit: r.unit?.trim() || null, storeys: null, type: r.type });
    }
  }
  // Numbers on the address points that no record names still get a home.
  for (const t of tokens)
    if (!homes.some((h) => norm(h.number) === norm(t)))
      homes.push({ number: t, unit: null, storeys: null, type: mine[0]?.type ?? null });

  const seen = new Set<string>();
  const unique = homes
    .filter((h) => {
      const k = `${norm(h.number)}\u0000${norm(h.unit)}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => byNumber(a.number, b.number) || norm(a.unit).localeCompare(norm(b.unit)));
  const label = (h: { number: string }) => (street ? `${h.number} ${street}` : h.number);

  if (unique.length <= 1)
    return {
      arrangement: "single",
      axis_bearing_deg: null,
      homes: unique.map((h) => ({ ...h, label: label(h), span: null })),
      estimated: [...estimated],
    };

  // One above the other when every home has fewer storeys than the building, or when the homes
  // share one street number ("10" and "10A", or units of one number); otherwise side by side.
  // Estimated either way.
  estimated.add("arrangement");
  const b = input.storeys;
  const oneNumber = new Set(unique.map((h) => numeric(h.number))).size === 1;
  const stacked =
    oneNumber ||
    (b !== null && unique.every((h) => h.storeys !== null) && unique.every((h) => h.storeys! <= b - 0.75));
  if (stacked || input.front_bearing_deg === null)
    return {
      arrangement: stacked ? "stacked" : "side_by_side",
      axis_bearing_deg: null,
      homes: unique.map((h) => ({ ...h, label: label(h), span: null })),
      estimated: [...estimated],
    };

  // Side by side: split the front's run into equal shares, in number order, numbers rising the way
  // they rise among the neighbours on the same street.
  estimated.add("span");
  const axis = (input.front_bearing_deg + 90) % 360;
  const a = (axis * Math.PI) / 180;
  const ux = Math.sin(a);
  const uy = Math.cos(a);
  const proj = input.ring.map(([e, n]) => e * ux + n * uy);
  const centre = (Math.min(...proj) + Math.max(...proj)) / 2;
  const mean = unique.reduce((t, h) => t + (numeric(h.number) ?? 0), 0) / unique.length;
  let vote = 0;
  for (const p of input.neighbours) {
    if (p.number === null || (street && norm(p.street) !== norm(street))) continue;
    const along = p.e * ux + p.n * uy - centre;
    vote += Math.sign(p.number - mean) * Math.sign(along);
  }
  const ordered = vote < 0 ? [...unique].reverse() : unique;
  const k = ordered.length;
  return {
    arrangement: "side_by_side",
    axis_bearing_deg: Math.round(axis * 10) / 10,
    homes: unique.map((h) => {
      const i = ordered.indexOf(h);
      return {
        ...h,
        label: label(h),
        span: [Math.round((i / k) * 1000) / 1000, Math.round(((i + 1) / k) * 1000) / 1000],
      };
    }),
    estimated: [...estimated],
  };
}
