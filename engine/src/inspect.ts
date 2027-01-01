// What the inspect panel says about one entity: its title from the layer's template, each row with
// its value, unit and how it is known. Estimates say so; measured values name their source.
import {
  type ChunkFeature,
  LENGTH_UNITS,
  type LengthUnit,
  projector,
  type ReleaseLayer,
  type ReleaseManifest,
} from "@opentown/contracts";
import type { InspectHome, Inspection, InspectRow } from "./feature";
import { poleKitName, poleLamp } from "./recipes/prop";
import { treeEstimated } from "./recipes/tree-habits";

const METHOD_WORDS: Record<string, string> = {
  surveyed: "Surveyed",
  measured: "Measured",
  observed_photo: "Checked against a photo",
  seen: "Seen on site",
  recorded: "Recorded",
  reported: "Reported",
  derived: "From linked records",
  estimated: "Estimated",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 2026-12-20 as "20 Dec 2026"; anything else as written. */
export function plainDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m && MONTHS[Number(m[2]) - 1] ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : iso;
}

/** "Seen on site, field visit, 20 Dec 2026": who saw it keeps its own capitals; a source's title does not. */
export function provenanceWords(
  prov: readonly (string | null | undefined)[] | undefined,
  source: { title: string } | undefined,
): string {
  const method = prov?.[0] ?? "recorded";
  const seen = method === "seen";
  return [
    METHOD_WORDS[method] ?? method,
    source ? (seen ? source.title : source.title.toLowerCase()) : null,
    seen && prov?.[3] ? plainDate(prov[3]) : null,
  ]
    .filter(Boolean)
    .join(", ");
}

function formatValue(v: unknown, unit: string | null, lengths: LengthUnit[]): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") {
    if (unit === "m") {
      // The first display unit leads; any others follow in brackets (a town setting).
      const [first, ...rest] = lengths.length ? lengths : (["m"] as LengthUnit[]);
      const show = (u: LengthUnit, digits: number) =>
        `${(v / LENGTH_UNITS[u]).toFixed(digits)} ${u.replace("us_", "")}`;
      return rest.length ? `${show(first!, 1)} (${rest.map((u) => show(u, 0)).join(", ")})` : show(first!, 1);
    }
    if (unit === "deg") return `${Math.round(v)}°`;
    if (unit === "year") return String(v);
    return Number.isInteger(v) ? String(v) : v.toFixed(1);
  }
  if (typeof v === "string") {
    if (/^#[0-9a-f]{6}$/i.test(v)) return v.toUpperCase();
    const c = calm(v);
    return c.charAt(0).toUpperCase() + c.slice(1);
  }
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("windows_per_storey" in o)
      return `${o.windows_per_storey} windows a storey${o.door ? ", one door" : ""}`;
    return JSON.stringify(v);
  }
  return String(v);
}

/** Sources often shout ("12 ELM ST"); show words in title case, leave mixed case alone. */
export const calm = (s: string) =>
  /[a-z]/.test(s)
    ? s
    : s
        .split(" ")
        .map((w) => (/\d/.test(w) ? w : w.charAt(0) + w.slice(1).toLowerCase()))
        .join(" ");

export function fillTemplate(t: string, props: Record<string, unknown>): string {
  return t.replace(/\{([a-z0-9_.]+)\}/g, (_, k) => {
    const v = props[k];
    return v === undefined || v === null ? "" : calm(String(v));
  });
}

/** The published shape of a building's `homes` value (written by the homes estimator). */
interface HomesValue {
  arrangement: "single" | "side_by_side" | "stacked";
  axis_bearing_deg: number | null;
  /** The building's whole number of homes, when the list was cut to keep the chunk small. */
  count?: number;
  homes: {
    number: string;
    unit: string | null;
    label: string;
    storeys: number | null;
    type: string | null;
    span: [number, number] | null;
  }[];
  estimated: string[];
}

const isHomes = (v: unknown): v is HomesValue =>
  !!v && typeof v === "object" && Array.isArray((v as HomesValue).homes);

/** The outer ring of a polygon feature, in local metres. */
function outerRing(manifest: ReleaseManifest, f: ChunkFeature): [number, number][] {
  const g = f.geometry as { type: string; coordinates: unknown };
  const coords =
    g.type === "Polygon"
      ? (g.coordinates as number[][][])[0]
      : g.type === "MultiPolygon"
        ? (g.coordinates as number[][][][])[0]?.[0]
        : undefined;
  if (!coords) return [];
  const P = projector(manifest.frame.origin);
  return coords.map(([lon, lat]) => P.toLocal(lon!, lat!, 0).slice(0, 2) as [number, number]);
}

/**
 * Which home of a side-by-side building a point (local metres) falls on: the share of the front's
 * run the point lies at, matched against each home's span. Null when the homes have no sides.
 */
export function homeAt(h: HomesValue, ring: [number, number][], point: readonly number[]): number | null {
  if (h.axis_bearing_deg === null || !ring.length || !h.homes.some((x) => x.span)) return null;
  const a = (h.axis_bearing_deg * Math.PI) / 180;
  const along = (e: number, n: number) => e * Math.sin(a) + n * Math.cos(a);
  const proj = ring.map(([e, n]) => along(e, n));
  const lo = Math.min(...proj);
  const hi = Math.max(...proj);
  if (hi - lo < 1e-6) return null;
  const t = Math.max(0, Math.min(1, (along(point[0]!, point[1]!) - lo) / (hi - lo)));
  const i = h.homes.findIndex((x) => x.span && t >= x.span[0] && t <= x.span[1]);
  return i >= 0 ? i : null;
}

function homeDetail(h: HomesValue["homes"][number]): string {
  const parts: string[] = [];
  if (h.unit) parts.push(`Unit ${h.unit}`);
  if (h.storeys !== null) parts.push(`${h.storeys} ${h.storeys === 1 ? "storey" : "storeys"}`);
  if (h.type) parts.push(calm(h.type));
  return parts.join(", ");
}

function inspectHomes(
  manifest: ReleaseManifest,
  f: ChunkFeature,
  point: readonly number[] | undefined,
): { homes: InspectHome[]; notes: string[]; title: string | null } {
  const v = f.properties.homes;
  if (!isHomes(v) || Math.max(v.homes.length, v.count ?? 0) < 2) return { homes: [], notes: [], title: null };
  const at = point ? homeAt(v, outerRing(manifest, f), point) : null;
  const order = v.homes.map((_, i) => i);
  if (at !== null) order.sort((a, b) => Number(b === at) - Number(a === at) || a - b);
  const homes = order.map((i) => ({
    title: calm(v.homes[i]!.label),
    detail: homeDetail(v.homes[i]!),
    tapped: i === at,
  }));
  const notes: string[] = [];
  const how =
    v.arrangement === "stacked"
      ? "one above the other (estimated)"
      : v.estimated.includes("span")
        ? "side by side; which side each is on is estimated from the neighbours' numbers"
        : "side by side (estimated)";
  notes.push(`${Math.max(homes.length, v.count ?? 0)} homes, ${how}.`);
  if (v.estimated.includes("number")) notes.push("The homes are split from the address range (estimated).");
  return { homes, notes, title: at !== null ? homes[0]!.title : null };
}

/** Says which of the door and the walk are estimates; nothing when both are measured or absent. */
export function entranceNote(prov: Record<string, readonly unknown[] | undefined>): string | null {
  const door = prov["door.positions"];
  const walk = prov["front_walk.paths"];
  const d = !!door && door[0] === "estimated";
  const w = !!walk && walk[0] === "estimated";
  if (d && w) return "Door and walk are estimated.";
  if (d) return "Door is estimated.";
  if (w) return "Walk is estimated.";
  return null;
}

/** Says whether a pole's wires are guessed or were seen; nothing when it has none. */
export function wireNote(
  prov: Record<string, readonly unknown[] | undefined>,
  entries?: Record<string, readonly unknown[] | undefined>,
): string | null {
  const w = prov["wire.spans"];
  if (!w) return null;
  // Each span has its own provenance: judge by the spans left, not the key's lead.
  const methods = entries ? Object.values(entries).map((e) => e?.[0]) : [w[0]];
  if (!methods.length) return null;
  const est = methods.filter((m) => m === "estimated").length;
  if (est === methods.length) return "Wires are estimated.";
  return est ? "Some wires are estimated, some seen in a photo." : "Wires seen in a photo.";
}

/** Said when a road is drawn where its street's land puts the pavement. */
export const ROAD_ESTIMATED =
  "Drawn where the street's land puts the pavement: an estimate, not where the line was recorded.";
/** Said when a road is drawn on a recorded pavement outline or edges. */
export const ROAD_DERIVED = "Drawn on the recorded pavement, not on the line the street was recorded by.";
/** Said when a tree, pole or hydrant was moved off the pavement. */
export const MOVED_OFF_ROAD = "Moved off the pavement: an estimate, not where it was recorded.";
/** Said when the town's outline was recorded in or before the year the house was built. */
export const OLD_OUTLINE = "The town's outline may show the house that stood here before.";

/** A colour or material row says the town's own word when the town gave one, not a code or the material we draw. */
const TOWN_WORD: Record<string, string> = {
  "wall.color": "wall.color_word",
  "wall.material": "wall.siding_word",
};

export function inspectFeature(
  manifest: ReleaseManifest,
  layer: ReleaseLayer,
  f: ChunkFeature,
  point?: readonly number[],
): Inspection {
  const p = f.properties;
  const sources = new Map(manifest.attribution.map((a) => [a.key, a]));
  const rows: InspectRow[] = [];
  const lengths = ((manifest.settings["display.length_units"] as string[] | undefined) ?? ["m"]).filter(
    (u): u is LengthUnit => u in LENGTH_UNITS,
  );
  for (const key of layer.inspect?.rows ?? []) {
    // Something seen, measured or photographed on the house outranks the town's word.
    const m0 = p._p[key]?.[0];
    const word =
      TOWN_WORD[key] && p[TOWN_WORD[key]] !== undefined && (!m0 || m0 === "recorded" || m0 === "estimated")
        ? TOWN_WORD[key]
        : key;
    if (p[word] === undefined) continue;
    const def = manifest.attributes[key];
    const prov = p._p[word];
    const method = prov?.[0] ?? "recorded";
    const source = prov?.[2] ? sources.get(prov[2]) : undefined;
    const provenance = provenanceWords(prov, source);
    rows.push({
      key,
      label: def?.label ?? key,
      value: formatValue(p[word], def?.unit ?? null, lengths),
      provenance: prov?.[1] === "disputed" ? `${provenance} (sources disagree)` : provenance,
      estimated: method === "estimated",
    });
  }
  const notes: string[] = [];
  // A value in the title that someone has seen is not a row, so its source and date are said here.
  const seenInTitle = [...(layer.inspect?.title ?? "").matchAll(/\{([^}]+)\}/g)]
    .map((m) => m[1]!)
    .filter((k) => p._p[k]?.[0] === "seen");
  for (const k of seenInTitle) {
    const prov = p._p[k];
    const label = manifest.attributes[k]?.label ?? k;
    notes.push(`${label}: ${provenanceWords(prov, prov?.[2] ? sources.get(prov[2]) : undefined)}.`);
  }
  if (p._f?.currency === "possibly_outdated") notes.push(OLD_OUTLINE);
  // A fact a newer, weaker record disagrees with, or one made before the house stood, is said with the newer value.
  const doubts = (p._f?.doubts ?? {}) as Record<string, { why?: string; newer_value?: unknown }>;
  for (const [key, d] of Object.entries(doubts)) {
    const def = manifest.attributes[key];
    const label = def?.label ?? key;
    notes.push(
      d.newer_value !== undefined
        ? `${label} may be out of date: a newer record says ${formatValue(d.newer_value, def?.unit ?? null, lengths)}.`
        : `${label} may be out of date: it was recorded before this house was built.`,
    );
  }
  if (p._f?.road_place) {
    const src = (p._f.road_place as { source?: unknown }).source;
    notes.push(src === "land" ? ROAD_ESTIMATED : ROAD_DERIVED);
  }
  if (p._f?.moved_from) notes.push(MOVED_OFF_ROAD);
  if (p._f?.detail_cap) notes.push("Shown at public-record detail only, at the owner's request.");
  const geom = p._p._geometry;
  if (geom) {
    const s = geom[2] ? sources.get(geom[2]) : undefined;
    notes.push(
      `Outline: ${(METHOD_WORDS[geom[0]] ?? geom[0]).toLowerCase()}${s ? `, ${s.title.toLowerCase()}` : ""}.`,
    );
  }
  if (layer.render?.recipe === "tree" && f.properties["tree.standing"] !== false) {
    const est = treeEstimated(f, layer.render, manifest.settings);
    if (est.length)
      notes.push(
        `Drawn from the species' habit, not recorded: ${est.map((k) => manifest.attributes[k]?.label ?? k).join(", ")} (estimated).`,
      );
  }
  // A finished model has its own doors and walks, and a tap on one says how it is known.
  const entrance = p["house.model"] ? null : entranceNote(p._p);
  if (entrance) notes.push(entrance);
  if (layer.render?.recipe === "pole") {
    const kind = typeof p["pole.kind"] === "string" ? (p["pole.kind"] as string) : null;
    const utility = typeof p["pole.utility"] === "boolean" ? (p["pole.utility"] as boolean) : null;
    const stated = typeof layer.render.model === "string" ? layer.render.model : "kit:pole";
    // Only the wooden pole kit has arms and a lamp; a default drawn there says so.
    if (poleKitName(stated, kind, utility) === "kit:pole") {
      if (p["pole.arms"] === undefined) notes.push("Crossarm is estimated: one is drawn.");
      if (p["pole.lamp"] === undefined && poleLamp(null, utility, kind) === true)
        notes.push("Lamp is estimated from the pole's kind.");
    }
  }
  const wires = wireNote(p._p, p._pe?.["wire.spans"]);
  if (wires) notes.push(wires);
  // The town's numbers for the homes inside never override what someone has seen on the house.
  const homes = seenInTitle.length
    ? { homes: [] as InspectHome[], notes: [] as string[], title: null }
    : inspectHomes(manifest, f, point);
  return {
    entityId: p._id,
    layer: layer.key,
    // The tapped home's own address leads; otherwise the building's.
    title: homes.title ?? (fillTemplate(layer.inspect?.title ?? layer.title, p).trim() || layer.title),
    rows,
    notes: [...homes.notes, ...notes],
    homes: homes.homes,
  };
}
