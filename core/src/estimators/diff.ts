// The pure diff behind "a small change writes a small change": what a new run of the estimators
// must write, given what the town already holds. Equal values write nothing; a changed or new
// value writes one row; a value the estimators no longer produce writes one withdrawal row.

export interface EstimateRow {
  entity_id: string;
  key: string;
  value: unknown;
  method?: string;
  confidence?: string;
}

/** What an earlier estimate held: its value and how it is known. */
export interface EstimateState {
  value: unknown;
  method?: string;
  confidence?: string;
  /** False for an estimate written before it named its inputs: it is written again so it does. */
  traced?: boolean;
}

/** A row that withdraws an earlier estimate. Estimate values are never null, so null can mean this. */
export interface Withdrawal {
  entity_id: string;
  key: string;
  value: null;
  withdrawn: true;
}

/** JSON with object keys sorted, so equal values compare equal however the database ordered them. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`)
      .join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

export const estimateId = (entity_id: string, key: string) => `${entity_id}\u0000${key}`;

/**
 * `previous` is the current estimate per (entity, key), withdrawn ones left out.
 * Returns the rows to write: changed or new values, then withdrawals for what is no longer estimated.
 */
export function diffEstimates<T extends EstimateRow>(
  previous: Map<string, EstimateState>,
  next: T[],
): { write: (T | Withdrawal)[]; unchanged: number } {
  const write: (T | Withdrawal)[] = [];
  const seen = new Set<string>();
  let unchanged = 0;
  for (const row of next) {
    const id = estimateId(row.entity_id, row.key);
    seen.add(id);
    const was = previous.get(id);
    // How a value is known counts as much as the value: an absent method or confidence is the writer's default.
    if (
      was &&
      canonical(was.value) === canonical(row.value) &&
      (was.method ?? "estimated") === (row.method ?? "estimated") &&
      (was.confidence ?? "low") === (row.confidence ?? "low") &&
      was.traced !== false
    )
      unchanged++;
    else write.push(row);
  }
  for (const id of previous.keys()) {
    if (seen.has(id)) continue;
    const [entity_id, key] = id.split("\u0000") as [string, string];
    write.push({ entity_id, key, value: null, withdrawn: true });
  }
  return { write, unchanged };
}
