// Several true values for one key, written as one: a building holding the address points
// "43 BIRCH LANE" and "45 BIRCH LANE" is "43-45 BIRCH LANE", the way towns write a two-family.
// Labels that start with a number and share the rest join their numbers; anything else is listed.

const split = (label: string): { numbers: string[]; rest: string } | null => {
  const m = /^(\d+[A-Za-z]?(?:\s*-\s*\d+[A-Za-z]?)*)\s+(.+)$/.exec(label.trim());
  if (!m) return null;
  return { numbers: m[1]!.split(/\s*-\s*/), rest: m[2]!.trim() };
};

const numeric = (s: string) => Number.parseInt(s, 10);
const byNumber = (a: string, b: string) => numeric(a) - numeric(b) || a.localeCompare(b);

export function joinLabels(values: string[]): string {
  const distinct = [...new Set(values.map((v) => v.trim()).filter(Boolean))];
  if (distinct.length <= 1) return distinct[0] ?? "";
  const parts = distinct.map(split);
  const rests = new Set(parts.map((p) => p?.rest.toUpperCase()));
  if (parts.every((p) => p) && rests.size === 1) {
    const numbers = [...new Set(parts.flatMap((p) => p!.numbers))].sort(byNumber);
    return `${numbers.length === 2 ? numbers.join("-") : numbers.join(", ")} ${parts[0]!.rest}`;
  }
  return distinct.sort((a, b) => byNumber(a, b) || a.localeCompare(b)).join(" & ");
}

const normal = (s: string) => s.trim().toUpperCase().replace(/\s+/g, " ");

/** Whether two street names are the same street, ignoring case and spacing. */
export const sameStreet = (a: string, b: string) => normal(a) === normal(b);
