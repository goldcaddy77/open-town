// The day a fact was true. A source's own edit day, the day a file was uploaded or the day a town was
// loaded is never that day: a fact either carries the day it was true, read strictly from the source, or
// says it is unknown (null). Pure functions here; the SQL fragment at the end reads a stored date back.
import { isRealDay, type LayerDate, type TrueDatePrecision } from "@opentown/contracts";
import type { Sql } from "./db";

export type DateReading =
  /** The first day of the span the source gave. */
  | { date: string }
  /** The source gave no date for this record. */
  | { missing: true }
  /** The source gave something that is not a date this layer can read. */
  | { unreadable: true };

type ColumnDate = Extract<LayerDate, { kind: "column" }>;

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const ISO_MONTH = /^(\d{4})-(\d{2})$/;
const YEAR = /^\d{4}$/;
/** Years a source can mean; a number outside it is a code or a count, not a year. */
const MIN_YEAR = 1000;

const pad = (n: number) => String(n).padStart(2, "0");

/** The first day of a span written as ISO text at `precision`, or null when it is not readable. */
function readIsoText(text: string, precision: TrueDatePrecision): string | null {
  const day = ISO_DAY.exec(text);
  if (day) {
    const d = `${day[1]}-${day[2]}-${day[3]}`;
    return isRealDay(d) ? d : null;
  }
  // A month or a year is only that exact when the layer says so: "2021" under a day precision is a bare number.
  if (precision === "month" || precision === "year") {
    const mo = ISO_MONTH.exec(text);
    if (mo && Number(mo[2]) >= 1 && Number(mo[2]) <= 12) return `${mo[1]}-${mo[2]}-01`;
  }
  if (precision === "year" && YEAR.test(text) && Number(text) >= MIN_YEAR) return `${text}-01-01`;
  return null;
}

/**
 * One source value to the first day of the span it names, or why it cannot be read. Nothing is guessed:
 * a bare number is a year or milliseconds only when `spec.format` says so, a day that does not exist is
 * unreadable, and so is a day after `fetchDay` (a date that has not happened is not a day it was true).
 */
export function readTrueDate(raw: unknown, spec: ColumnDate, fetchDay: string): DateReading {
  if (raw === null || raw === undefined) return { missing: true };
  if (typeof raw === "string" && raw.trim() === "") return { missing: true };
  const bad = { unreadable: true } as const;
  let date: string | null = null;
  if (spec.format === "year") {
    const text = typeof raw === "number" ? (Number.isInteger(raw) ? String(raw) : "") : String(raw).trim();
    if (YEAR.test(text) && Number(text) >= MIN_YEAR) date = `${text}-01-01`;
  } else if (spec.format === "epoch_ms") {
    const n =
      typeof raw === "number"
        ? raw
        : /^-?\d+$/.test(String(raw).trim())
          ? Number(String(raw).trim())
          : Number.NaN;
    if (Number.isSafeInteger(n)) {
      const t = new Date(n);
      if (!Number.isNaN(t.getTime()))
        date = `${String(t.getUTCFullYear()).padStart(4, "0")}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
    }
  } else if (typeof raw === "string") {
    // A range is `start/end`: the first day of the span is the start.
    const parts = raw
      .trim()
      .split("/")
      .map((x) => x.trim());
    if (spec.precision !== "range") date = readIsoText(raw.trim(), spec.precision);
    else if (parts.length === 2) {
      const end = readIsoText(parts[1]!, "day");
      date = end !== null && isRealDay(end) && end <= fetchDay ? readIsoText(parts[0]!, "day") : null;
      if (date !== null && end !== null && end < date) date = null;
    }
  }
  if (date === null || !isRealDay(date) || date > fetchDay) return bad;
  return { date };
}

/**
 * The true date a stored row carries, as a SQL expression over the row `r` (a claim or outline) and
 * its pack version `v`. A date written by a version that does not declare a true date for the row's
 * layer was an edit or load day, and reads as unknown; nothing stored is rewritten. A row without a
 * layer is read as it is when it is a pack's own claim (`manifest/…`) or a value resolve derived,
 * and as unknown when a pack version that lists layers wrote it without a layer key (a pre-interval row);
 * a pack version with no layers at all (a legacy manifest-only pack) keeps the stored date.
 */
export const storedTrueDateText = (r: string, v: string) => `(CASE
  WHEN ${r}.as_of IS NULL THEN NULL
  WHEN ${r}.external_id LIKE 'manifest/%' OR ${r}.source_namespace = 'resolve' THEN ${r}.as_of
  WHEN ${r}.external_id IS NULL THEN CASE WHEN jsonb_typeof(${v}.manifest->'layers') = 'array'
    AND jsonb_array_length(${v}.manifest->'layers') > 0 THEN NULL ELSE ${r}.as_of END
  WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${v}.manifest->'layers') = 'array'
        THEN ${v}.manifest->'layers' ELSE '[]'::jsonb END) AS l(layer)
      WHERE l.layer->>'key' = split_part(${r}.external_id, '/', 1)
        AND ((l.layer->'true_date' ? 'column') OR (l.layer->'true_date' ? 'fixed')
          OR l.layer->>'geometry_as_of' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'))
    THEN ${r}.as_of
  ELSE NULL END)`;

/**
 * The precision of the span a stored date starts (`day`, `month`, `year`, `range`), read from the layer that
 * wrote the row, as a SQL expression; a row whose layer says nothing is a day.
 */
export const storedPrecisionText = (r: string, v: string) => `COALESCE((SELECT CASE
    WHEN l.layer->'true_date'->>'format' = 'year' THEN 'year'
    ELSE COALESCE(l.layer->'true_date'->>'precision', 'day') END
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${v}.manifest->'layers') = 'array'
      THEN ${v}.manifest->'layers' ELSE '[]'::jsonb END) AS l(layer)
  WHERE l.layer->>'key' = split_part(${r}.external_id, '/', 1) LIMIT 1), 'day')`;

/** The same expression for a tagged-template query. */
export const storedTrueDate = (sql: Sql, r: string, v: string) => {
  const text = storedTrueDateText(r, v);
  // A template with no holes, so it nests in a query like any other fragment.
  return sql(Object.assign([text], { raw: [text] }) as unknown as TemplateStringsArray);
};

/** The newest of the dates given; unknown dates are ignored, and none known gives null. */
export function newestDate(dates: (string | null | undefined)[]): string | null {
  let best: string | null = null;
  for (const d of dates) if (d && (best === null || d > best)) best = d;
  return best;
}
