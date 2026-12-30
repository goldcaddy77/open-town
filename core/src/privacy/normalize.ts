// One written form for a value, so "123 Main St" and "123 MAIN STREET." are the same address and a
// redaction cannot be dodged by case, spacing or punctuation. Pure; no database.

const SUFFIX: Record<string, string> = {
  ST: "STREET",
  STR: "STREET",
  AVE: "AVENUE",
  AV: "AVENUE",
  RD: "ROAD",
  DR: "DRIVE",
  LN: "LANE",
  CT: "COURT",
  BLVD: "BOULEVARD",
  PL: "PLACE",
  CIR: "CIRCLE",
  TER: "TERRACE",
  TERR: "TERRACE",
  HWY: "HIGHWAY",
  PKWY: "PARKWAY",
  SQ: "SQUARE",
  APT: "UNIT",
  APARTMENT: "UNIT",
  STE: "UNIT",
  SUITE: "UNIT",
  N: "NORTH",
  S: "SOUTH",
  E: "EAST",
  W: "WEST",
  NE: "NORTHEAST",
  NW: "NORTHWEST",
  SE: "SOUTHEAST",
  SW: "SOUTHWEST",
};

/** An address in one canonical form: upper case, no punctuation, words spelled out. */
export function normalizeAddress(text: string): string {
  const words = text
    .normalize("NFKC")
    .toUpperCase()
    .replace(/#/g, " UNIT ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  // A leading "ST" is a saint ("ST MARY"), not a street.
  return words.map((w, i) => (i === 0 ? w : (SUFFIX[w] ?? w))).join(" ");
}

/** Text compared without case, width forms or runs of spaces. */
export const normalizeText = (s: string): string =>
  s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/** Any claim value in one canonical text: strings normalized, objects with sorted keys. */
export function canonicalValue(v: unknown): string {
  const walk = (x: unknown): unknown => {
    if (typeof x === "string") return normalizeText(x);
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === "object")
      return Object.fromEntries(
        Object.entries(x as Record<string, unknown>)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, y]) => [k, walk(y)]),
      );
    return x;
  };
  return JSON.stringify(walk(v));
}

/** A key that holds an address in a claim, such as `address.label`. */
export const ADDRESS_KEY = /(^|[._])(address|addr)([._]|$)/i;

/** Every way an address point reads as a whole address: its label, and each number of its range with the street. */
export function addressForms(
  label: string | null,
  numberLabel: string | null,
  street: string | null,
): string[] {
  const forms: string[] = [];
  if (label) forms.push(label);
  if (numberLabel && street) {
    forms.push(`${numberLabel} ${street}`);
    const parts = numberLabel.split(/\s*[-&,]\s*/).filter(Boolean);
    if (parts.length > 1) for (const p of parts) forms.push(`${p} ${street}`);
  }
  return forms;
}

/**
 * A written address and each home number of it: "11-13 Main Street" is also "11 Main Street" and
 * "13 Main Street". Text that is no range is only itself.
 */
export function addressVariants(text: string): string[] {
  const out = [text];
  const m = /^\s*(\d+[A-Za-z]?(?:\s*[-\u2013&,]\s*\d+[A-Za-z]?)+)\s+(\S.*)$/.exec(text);
  if (m) for (const n of m[1]!.split(/\s*[-\u2013&,]\s*/).filter(Boolean)) out.push(`${n} ${m[2]}`);
  return out;
}

/** Whether an address point's claims (key and value) read as the address with this normalized text. */
export function claimsReadAs(want: string, claims: { key: string; value: unknown }[]): boolean {
  const text = (k: string) => {
    const v = claims.find((c) => c.key === k && typeof c.value === "string")?.value;
    return typeof v === "string" ? v : null;
  };
  const numberLabel =
    text("address.number_label") ??
    (String(claims.find((c) => c.key === "address.number" && typeof c.value === "number")?.value ?? "") ||
      null);
  const forms = [
    ...addressForms(text("address.label"), numberLabel, text("address.street")),
    ...claims.filter((c) => typeof c.value === "string").map((c) => c.value as string),
  ];
  return forms.some((f) => addressVariants(f).some((v) => normalizeAddress(v) === want));
}

/** Whether a JSON value holds, anywhere in it, a string that reads as the address with this normalized text. */
export function jsonHoldsAddress(want: string, v: unknown): boolean {
  if (typeof v === "string") return addressVariants(v).some((x) => normalizeAddress(x) === want);
  if (Array.isArray(v)) return v.some((i) => jsonHoldsAddress(want, i));
  if (v && typeof v === "object") return Object.values(v).some((i) => jsonHoldsAddress(want, i));
  return false;
}
