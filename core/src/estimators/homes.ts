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
  /** The thing the point was read from, so an estimate can name the points it really used. */
  entity_id?: string;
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

/** Address points in a fixed order, so nothing downstream depends on the order links were read. */
const byPoint = (a: AddressPoint, b: AddressPoint) =>
  norm(a.street).localeCompare(norm(b.street)) ||
  byNumber(a.number_label ?? "", b.number_label ?? "") ||
  a.e - b.e ||
  a.n - b.n;

/**
 * The homes of one building. `votedBy`, when given, receives the neighbours whose numbers decided
 * the order (none for a single home, stacked homes or homes each placed by their own point).
 */
export function estimateHomes(input: HomesInput, votedBy?: Set<AddressPoint>): Homes | null {
  const inside = [...input.inside].sort(byPoint);
  const tokens = [...new Set(inside.flatMap((p) => splitNumbers(p.number_label)))];
  const tokenSet = new Set(tokens.map(norm));
  const estimated = new Set<Homes["estimated"][number]>();
  // The inside point a number came from: its street labels the home, its position places it.
  // The best match wins: the point carrying the most of the home's numbers, then the fixed order.
  const pointOf = (number: string) => {
    const want = splitNumbers(number).map(norm);
    const overlap = (p: AddressPoint) =>
      splitNumbers(p.number_label).filter((t) => want.includes(norm(t))).length;
    let best: AddressPoint | null = null;
    for (const p of inside) if (overlap(p) > (best ? overlap(best) : 0)) best = p;
    return best;
  };
  const fallbackStreet = inside.find((p) => p.street)?.street ?? null;
  const streetOf = (number: string) => pointOf(number)?.street ?? fallbackStreet;

  // Records that belong to this building: the ones whose numbers it carries. A building with no
  // address point inside carries no homes (a garage, or a house the records cannot place).
  if (!tokens.length) return null;
  const mine = input.records.filter((r) => {
    const rt = splitNumbers(r.number).map(norm);
    // A unit stands in for the number only on a record that has none of its own.
    return rt.some((t) => tokenSet.has(t)) || (!rt.length && r.unit !== null && tokenSet.has(norm(r.unit)));
  });

  const homes: Omit<Home, "label" | "span">[] = [];
  for (const r of mine) {
    const rt = splitNumbers(r.number);
    const unit = r.unit?.trim() || null;
    if (unit && (rt.map(norm).includes(norm(unit)) || (!rt.length && tokenSet.has(norm(unit))))) {
      // A unit named by its own house number (a range "5-7", units 5 and 7).
      homes.push({ number: unit, unit: null, storeys: r.storeys, type: r.type });
    } else if (rt.length === 1) {
      homes.push({ number: rt[0]!, unit, storeys: r.storeys, type: r.type });
    } else if (unit) {
      // A flat in a range ("25-27", unit 1): one home under the whole range.
      homes.push({ number: r.number!.trim(), unit, storeys: r.storeys, type: r.type });
    } else {
      // One record for the whole range: one home per number, the split estimated. The record's
      // storeys describe the building, not each home.
      estimated.add("number");
      for (const t of rt) homes.push({ number: t, unit: null, storeys: null, type: r.type });
    }
  }
  // With no record to go by, each number on the address points is a home.
  if (!mine.length) for (const t of tokens) homes.push({ number: t, unit: null, storeys: null, type: null });

  const seen = new Set<string>();
  const unique = homes
    .filter((h) => {
      const k = `${norm(h.number)}\u0000${norm(h.unit)}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => byNumber(a.number, b.number) || norm(a.unit).localeCompare(norm(b.unit)));
  const label = (h: { number: string }) => {
    const street = streetOf(h.number);
    return street ? `${h.number} ${street}` : h.number;
  };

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

  // Side by side: split the front's run into equal shares. When each home has its own address
  // point inside, they go in the order of those points along the front; otherwise in number
  // order, rising the way numbers rise among the neighbours on the same street.
  estimated.add("span");
  const axis = (input.front_bearing_deg + 90) % 360;
  const a = (axis * Math.PI) / 180;
  const ux = Math.sin(a);
  const uy = Math.cos(a);
  const alongOf = (p: { e: number; n: number }) => p.e * ux + p.n * uy;
  const proj = input.ring.map(([e, n]) => e * ux + n * uy);
  const centre = (Math.min(...proj) + Math.max(...proj)) / 2;
  const own = unique.map((h) => pointOf(h.number));
  const ownAlong = own.map((p) => (p ? alongOf(p) : null));
  const distinctPoints = new Set(own).size === own.length && own.every((p) => p !== null);
  const spread =
    distinctPoints && ownAlong.every((x, i) => ownAlong.every((y, j) => i === j || Math.abs(x! - y!) > 0.5));
  let ordered: typeof unique;
  if (spread)
    ordered = [...unique].sort((p, q) => ownAlong[unique.indexOf(p)]! - ownAlong[unique.indexOf(q)]!);
  else {
    // Only the streets the homes are on vote; with no street known, every neighbour does.
    const streets = new Set(
      unique
        .map((h) => streetOf(h.number))
        .filter((x): x is string => !!x)
        .map(norm),
    );
    const mean = unique.reduce((t, h) => t + (numeric(h.number) ?? 0), 0) / unique.length;
    let vote = 0;
    for (const p of input.neighbours) {
      if (p.number === null || (streets.size && !streets.has(norm(p.street)))) continue;
      votedBy?.add(p);
      vote += Math.sign(p.number - mean) * Math.sign(alongOf(p) - centre);
    }
    ordered = vote < 0 ? [...unique].reverse() : unique;
  }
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
