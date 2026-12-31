// Reading the values of a source for personal details, whatever the column is called. The column-name
// denylist in packs.ts catches an owner field; this catches a phone number, an email address or the name of a
// person written into a column that looks innocent. A finding names the column and how many values hit, never a value.

export type PersonalKind = "phone number" | "email address" | "person name";

const EMAIL = /[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[A-Za-z]{2,}/;
/** Ten digits with separators or brackets, optionally with a country prefix: a bare run of digits is an id, not a phone. */
const PHONE = /(?<![\d-])(?:\+?\d{1,3}[ .-]?)?(?:\(\d{3}\)\s?|\d{3}[ .-])\d{3}[ .-]\d{4}(?![\d-])/;

/**
 * Words that mark a street, a park, a place or a business. A string holding one is a place or a firm, whatever
 * else it looks like: "Quillon Way, North" is a label, not a person.
 */
const NOT_A_PERSON = new Set(
  `st street ave avenue rd road way lane ln dr drive ct court pl place blvd boulevard park square sq trail path
  terrace ter circle cir hill row common green highway hwy pike mall plaza walk alley bridge pond lake river brook
  field fields woods grove garden gardens school church library hall market shop store hardware cafe bakery bank
  llc inc corp co company ltd lp trust realty properties holdings associates partners group services center
  centre office department dept town city county state authority commission committee club society
  north south east west`.split(/\s+/),
);
const HONORIFIC = /^(?:mr|mrs|ms|miss|mx|dr|prof|rev)\.?\s+\p{L}[\p{L}'-]*(?:\s+\p{L}[\p{L}'-]*)*$/iu;
/** `Last, First` or `Last, First M`: the order an assessor roll writes a person in. */
const LAST_COMMA_FIRST = /^\p{L}[\p{L}'-]+(?:\s\p{L}[\p{L}'-]+)?,\s*\p{L}[\p{L}'-]+(?:\s+\p{L}\.?)?$/u;
/** `First M. Last`: a given name, a single-letter middle initial, a family name. */
const FIRST_INITIAL_LAST = /^\p{Lu}[\p{Ll}'-]+\s+\p{Lu}\.?\s+\p{Lu}[\p{L}'-]+$/u;
const GENERATION = /^\p{L}[\p{L}'-]+(?:\s+\p{L}[\p{L}'-]*)+\s+(?:jr|sr|ii|iii|iv)\.?$/iu;
const OWNER_WORDS = /\b(?:et\s?al|et\s?ux|etux|life\s+estate|trustees?)\b/i;

const words = (s: string) => s.toLowerCase().match(/[a-z]+/g) ?? [];

/** What a text value reads as, or null when it reads as nothing personal. */
export function readsAs(value: unknown): PersonalKind | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (v.length < 5) return null;
  if (EMAIL.test(v)) return "email address";
  if (PHONE.test(v)) return "phone number";
  if (v.length > 60 || /\d/.test(v)) return null;
  // "Dr" opens a title as often as it ends a street: the first word counts as a title, the rest decide.
  const ws = words(v);
  const titled = HONORIFIC.test(v);
  if ((titled ? ws.slice(1) : ws).some((w) => NOT_A_PERSON.has(w))) return null;
  if (
    titled ||
    LAST_COMMA_FIRST.test(v) ||
    FIRST_INITIAL_LAST.test(v) ||
    GENERATION.test(v) ||
    OWNER_WORDS.test(v)
  )
    return "person name";
  return null;
}

export interface ValueFinding {
  column: string;
  kind: PersonalKind;
  count: number;
}

/** How many values of each column read as personal, by kind. A column of one kind is reported once per kind. */
export function scanColumns(records: Iterable<Record<string, unknown>>, columns: string[]): ValueFinding[] {
  const counts = new Map<string, number>();
  for (const props of records)
    for (const column of columns) {
      const kind = readsAs(props[column]);
      if (kind) counts.set(`${column}\u0000${kind}`, (counts.get(`${column}\u0000${kind}`) ?? 0) + 1);
    }
  return [...counts].map(([k, count]) => {
    const [column, kind] = k.split("\u0000") as [string, PersonalKind];
    return { column, kind, count };
  });
}

export const describeFinding = (f: ValueFinding) =>
  `column ${f.column} holds ${f.count} ${f.count === 1 ? "value that reads" : "values that read"} as ${/^[aeiou]/.test(f.kind) ? "an" : "a"} ${f.kind}`;
