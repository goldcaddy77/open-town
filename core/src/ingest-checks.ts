// Ingest checks: what a data file must look like before a layer of it is allowed to change the town.
// A file that is cut short, damaged or in the wrong coordinates is refused with the reason, and a refusal
// removes nothing: it is thrown inside the ingest's transaction, so nothing of the run is kept.
// The numbers behind each check are kept in `ingest_runs.counts`, so the next load compares with them.
// Pure functions: the database is read by the caller (the last finished loads, the town's extent).
import type { FieldMapping, LayerSpec } from "@opentown/contracts";
import { HeldSync } from "./conflation/store";
import type { SourceRecord } from "./connectors";
import { describeFinding, type PersonalKind, readsAs, scanColumns } from "./privacy/values";

/** A load that loses more than this share of a count is refused. */
export const MAX_LOSS_SHARE = 0.1;
/** ... but only when it also loses more than this many. */
export const MAX_LOSS_COUNT = 20;
/** A layer of this many things or fewer is judged by the share alone. */
export const SMALL_LAYER = 20;
export const SMALL_LAYER_LOSS_SHARE = 0.25;
/** How many finished loads the fullest one is taken from. */
export const HISTORY_LOADS = 5;
/** Ids already in the town that may move further than this are renumbered, not moved. */
export const RENUMBER_MOVE_M = 5;
export const RENUMBER_SHARE = 0.1;
/** A length this many times the median of its column cannot be in the same unit. */
export const LENGTH_OUTLIER_RATIO = 3;
/** Widths, trunk diameters and tree crowns have long tails (an avenue beside side streets, a veteran tree among saplings). */
export const LENGTH_OUTLIER_RATIO_WIDE = 6;
export const LENGTH_MIN_VALUES = 5;
/** A column's median that moves by this factor from the last load changed unit. */
export const LENGTH_MEDIAN_SHIFT = 2.5;

/** A file the town will not take. Held like a doubled sync: the version is put back, the reason is reported. */
export class RefusedFile extends HeldSync {
  constructor(layer: string, reasons: string[]) {
    super(layer, 0, 0);
    this.name = "RefusedFile";
    this.message = `layer ${layer}: refused, nothing was changed: ${reasons.join("; ")}`;
  }
}

/** The counts of the last finished loads of this pack in this town, newest first. */
export type History = Record<string, number>[];

/** The fullest of the history for one counts key, or undefined when no load kept it. */
export function fullest(history: History, key: string): number | undefined {
  const v = history.map((c) => c[key]).filter((n): n is number => typeof n === "number");
  return v.length ? Math.max(...v) : undefined;
}

/** True when going from `before` to `now` loses too much to be a normal new version. */
export function losesTooMuch(before: number, now: number): boolean {
  const lost = before - now;
  if (lost <= 0 || before <= 0) return false;
  if (before <= SMALL_LAYER) return lost / before > SMALL_LAYER_LOSS_SHARE;
  return lost > MAX_LOSS_COUNT && lost / before > MAX_LOSS_SHARE;
}

/** True when `bad` of `total` records is too many to set aside quietly. */
export function tooManyBad(bad: number, total: number): boolean {
  if (bad <= 0 || total <= 0) return false;
  // Above a quarter is refused at any size; the count rule only adds to it for larger files.
  if (bad / total > SMALL_LAYER_LOSS_SHARE) return true;
  return total > SMALL_LAYER && bad > MAX_LOSS_COUNT && bad / total > MAX_LOSS_SHARE;
}

type Position = [number, number];
type Shape = "ok" | "broken";

function collect(geom: unknown, out: Position[]): Shape {
  if (geom === null || typeof geom !== "object") return "broken";
  const g = geom as { type?: unknown; coordinates?: unknown; geometries?: unknown };
  if (g.type === "GeometryCollection") {
    if (!Array.isArray(g.geometries) || !g.geometries.length) return "broken";
    return g.geometries.every((m) => collect(m, out) === "ok") ? "ok" : "broken";
  }
  const pos = (p: unknown): boolean => {
    if (!Array.isArray(p) || p.length < 2) return false;
    if (typeof p[0] !== "number" || typeof p[1] !== "number") return false;
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return false;
    out.push([p[0], p[1]]);
    return true;
  };
  const run = (c: unknown, min: number) => Array.isArray(c) && c.length >= min && c.every(pos);
  const closed = (r: unknown) => {
    const a = r as Position[];
    const first = a[0]!;
    const last = a[a.length - 1]!;
    return first[0] === last[0] && first[1] === last[1];
  };
  const rings = (c: unknown) => Array.isArray(c) && c.length >= 1 && c.every((r) => run(r, 4) && closed(r));
  const many = (c: unknown, one: (x: unknown) => boolean) =>
    Array.isArray(c) && c.length >= 1 && c.every(one);
  const c = g.coordinates;
  let ok: boolean;
  switch (g.type) {
    case "Point":
      ok = pos(c);
      break;
    case "MultiPoint":
      ok = run(c, 1);
      break;
    case "LineString":
      ok = run(c, 2);
      break;
    case "MultiLineString":
      ok = many(c, (l) => run(l, 2));
      break;
    case "Polygon":
      ok = rings(c);
      break;
    case "MultiPolygon":
      ok = many(c, rings);
      break;
    default:
      ok = false;
  }
  return ok ? "ok" : "broken";
}

const inBox = (p: Position, b: readonly [number, number, number, number]) =>
  p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];

export interface LayerFile {
  layer: LayerSpec;
  /** Every source record the layer's `where` keeps, with or without a shape. */
  records: SourceRecord[];
  /** The town's extent [west, south, east, north], when it has a boundary. */
  bbox?: readonly [number, number, number, number];
  /** The type each attribute holds, by key. */
  attrTypes: Map<string, string>;
  /** The unit each attribute is kept in, by key: a column kept in metres is a length even when its mapping names no unit. */
  attrUnits?: Map<string, string>;
  history: History;
  /** Turns a source value into a claim value, or undefined for "no data" (ingest's own function). */
  convert: (raw: unknown, f: FieldMapping, type: string) => unknown;
}

export interface FileCheck {
  /** Records with an id and a sound shape: what the layer would write. */
  usable: SourceRecord[];
  counts: Record<string, number>;
  reasons: string[];
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const ELEVATION = /elevation/;
const WIDE_TAILED = /(width|dbh|diameter|crown)/;
/** The one list of yes/no spellings: the check below accepts these, and `convertValue` reads the first as true and the second as false. */
export const TRUE_WORDS = /^(y|yes|true|t|1)$/i;
export const FALSE_WORDS = /^(n|no|false|f|0)$/i;
const TRUTH_WORDS = { test: (s: string) => TRUE_WORDS.test(s) || FALSE_WORDS.test(s) };

/** True when a non-blank source value is the wrong kind of thing for the column's type, whatever it converts to. */
function rawIsWrongType(raw: unknown, type: string): boolean {
  switch (type) {
    case "string":
      return typeof raw !== "string";
    case "boolean":
      return !(
        typeof raw === "boolean" ||
        raw === 0 ||
        raw === 1 ||
        (typeof raw === "string" && TRUTH_WORDS.test(raw.trim()))
      );
    case "number":
    case "integer":
      return typeof raw === "boolean" || (typeof raw === "object" && raw !== null);
    default:
      return false;
  }
}

/** The numeric types a wrong word in a column can be caught for: a value is there, and is not that type. */
const NUMERIC = new Set(["number", "integer"]);

export function checkLayerFile(file: LayerFile): FileCheck {
  const { layer, records, history } = file;
  const k = layer.key;
  const reasons: string[] = [];
  const counts: Record<string, number> = {};
  const total = records.length;

  let missingIds = 0;
  let broken = 0;
  let outOfRange = 0;
  let outside = 0;
  let outsideSwapped = 0;
  const usable: SourceRecord[] = [];
  const bbox = layer.clip_to_town ? file.bbox : undefined;
  const swapped = bbox ? ([bbox[1], bbox[0], bbox[3], bbox[2]] as const) : undefined;
  for (const rec of records) {
    const id = rec.props[layer.id];
    const hasId = !(id === null || id === undefined || String(id).trim() === "");
    if (!hasId) missingIds++;
    const ps: Position[] = [];
    const shape = rec.geometry ? collect(rec.geometry, ps) : "broken";
    if (shape === "broken") {
      broken++;
      continue;
    }
    const impossible = ps.some((p) => Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90);
    if (impossible) outOfRange++;
    // A thing is in the town when any of its points is; swapped when any point would be with the order swapped.
    if (bbox && swapped && !ps.some((p) => inBox(p, bbox))) {
      outside++;
      if (ps.some((p) => inBox(p, swapped))) outsideSwapped++;
    }
    if (impossible) continue;
    if (hasId) usable.push(rec);
  }
  counts[`${k}_records`] = usable.length;
  // The id column is read for personal details too, as loadPack reads it for a file in a pack folder.
  if (!Object.values(layer.fields).some((f) => f.from === layer.id))
    for (const f of scanColumns(
      records.map((r) => r.props),
      [layer.id],
    ))
      reasons.push(describeFinding({ ...f, column: `${k}.${layer.id}` }));
  if (missingIds) counts[`${k}_missing_ids`] = missingIds;
  if (broken) counts[`${k}_broken_shapes`] = broken;
  if (outOfRange) counts[`${k}_coordinates_out_of_range`] = outOfRange;
  if (outside) counts[`${k}_outside_town`] = outside;
  if (outsideSwapped) counts[`${k}_outside_town_swapped`] = outsideSwapped;

  if (tooManyBad(missingIds, total)) reasons.push(`${missingIds} of ${total} records have no id`);
  if (tooManyBad(broken, total)) reasons.push(`${broken} of ${total} records have a missing or broken shape`);
  // Swapped is said first, on any load: the same file cannot be right for the town in either order.
  const swappedFile = outsideSwapped * 2 > total;
  if (swappedFile)
    reasons.push(
      `${outsideSwapped} of ${total} records fall outside the town, and they fall inside it with latitude and longitude swapped`,
    );
  else if (outOfRange * 2 > total)
    reasons.push(
      `coordinates are not longitude and latitude in degrees (${outOfRange} of ${total} records are outside the range of the globe)`,
    );
  else if (tooManyBad(outOfRange, total))
    reasons.push(`${outOfRange} of ${total} records have coordinates outside the range of the globe`);

  // A first load has nothing to compare with: more than half outside the town means the wrong place.
  const firstLoad = fullest(history, `${k}_records`) === undefined && fullest(history, k) === undefined;
  if (!swappedFile && firstLoad && bbox && total > 0 && outside * 2 > total)
    reasons.push(`${outside} of ${total} records fall outside the town`);

  // Size, against the fullest of the last loads, so several small losses add up.
  const before = fullest(history, `${k}_records`) ?? fullest(history, k);
  if (before !== undefined && losesTooMuch(before, usable.length))
    reasons.push(`it holds ${usable.length} things where the town was given ${before}`);

  // Each column, with its own limit.
  for (const [key, f] of Object.entries(layer.fields)) {
    const type = f.type ?? file.attrTypes.get(key) ?? "string";
    const plain = !f.map && !f.pattern && !f.leading_number;
    let values = 0;
    let wrongType = 0;
    const personal = new Map<PersonalKind, number>();
    const lengths: number[] = [];
    const isLength = !!f.unit || file.attrUnits?.get(key) === "m";
    for (const rec of usable) {
      const raw = rec.props[f.from];
      const v = file.convert(raw, f, type);
      const kind = readsAs(raw);
      if (kind) personal.set(kind, (personal.get(kind) ?? 0) + 1);
      const blank =
        raw === null ||
        raw === undefined ||
        (typeof raw === "string" && raw.trim() === "") ||
        !!f.null_values?.some((n) => n === raw || String(n) === String(raw).trim());
      if (v !== undefined) {
        values++;
        if (isLength && typeof v === "number") lengths.push(v);
      }
      if (
        plain &&
        !blank &&
        (v === undefined ? NUMERIC.has(type) || type === "date" : rawIsWrongType(raw, type))
      )
        wrongType++;
    }
    // A column that looks innocent may still hold a phone number, an email address or a person's name.
    for (const [kind, count] of personal)
      reasons.push(`${describeFinding({ column: `${k}.${key}`, kind, count })}`);
    counts[`${k}_col_${key}`] = values;
    if (wrongType) counts[`${k}_wrong_type_${key}`] = wrongType;
    const prior = fullest(history, `${k}_col_${key}`);
    if (prior !== undefined && losesTooMuch(prior, values))
      reasons.push(`column ${k}.${key} has ${values} values where the town was given ${prior}`);
    if (tooManyBad(wrongType, usable.length))
      reasons.push(`column ${k}.${key} has ${wrongType} values of the wrong type`);
    if (lengths.length >= LENGTH_MIN_VALUES) {
      const unit = f.unit ?? "m";
      const med = median(lengths);
      counts[`${k}_median_${key}`] = Math.round(med * 1000) / 1000;
      // A height above the datum is no size: a hilltop is rightly many times a valley's.
      if (!ELEVATION.test(key)) {
        let low = 0;
        let tall = 0;
        for (const n of lengths) {
          if (n < low) low = n;
          if (med > 0 && n > tall) tall = n;
        }
        if (low < 0)
          reasons.push(`column ${k}.${key} has a length of ${low} m: a length cannot be below nothing`);
        const ratio = WIDE_TAILED.test(key) ? LENGTH_OUTLIER_RATIO_WIDE : LENGTH_OUTLIER_RATIO;
        if (med > 0 && tall > med * ratio)
          reasons.push(
            `column ${k}.${key} has a length of ${tall} m next to a median of ${med} m: the unit ${unit} cannot be right`,
          );
      }
      const last = history.map((c) => c[`${k}_median_${key}`]).find((n) => typeof n === "number");
      if (last !== undefined && last > 0 && med > 0) {
        const r = med / last;
        if (r > LENGTH_MEDIAN_SHIFT || r < 1 / LENGTH_MEDIAN_SHIFT)
          reasons.push(
            `column ${k}.${key} has a median of ${med} m where the last load had ${last} m: the unit ${unit} cannot be right`,
          );
      }
    }
  }
  return { usable, counts, reasons };
}

/** The share of ids already in the town that moved or changed, from the database's own count. */
export interface RenumberStats {
  matched: number;
  moved: number;
  claims: number;
  changed: number;
}

/** Fewer ids than this already in the town are too few to tell renumbering from a handful of corrections. */
export const RENUMBER_MIN_IDS = 10;

export function checkRenumbered(
  layerKey: string,
  s: RenumberStats,
): { counts: Record<string, number>; reasons: string[] } {
  const reasons: string[] = [];
  const counts: Record<string, number> = {};
  if (s.matched > 0) {
    counts[`${layerKey}_ids_matched`] = s.matched;
    counts[`${layerKey}_ids_moved`] = s.moved;
    counts[`${layerKey}_values_changed`] = s.changed;
    if (s.matched >= RENUMBER_MIN_IDS && s.moved / s.matched > RENUMBER_SHARE)
      reasons.push(
        `${s.moved} of ${s.matched} ids already in the town moved more than ${RENUMBER_MOVE_M} m: the ids look renumbered`,
      );
    if (s.matched >= RENUMBER_MIN_IDS && s.claims > 0 && s.changed * 2 > s.claims)
      reasons.push(
        `${s.changed} of ${s.claims} values of ids already in the town changed: the ids look renumbered`,
      );
  }
  return { counts, reasons };
}
