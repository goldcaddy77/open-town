// What a pack can say about one thing in the town: it is not there, it stands somewhere else, it has another
// size or finish, or it is a new one. Read from the `thing.*` claims and applied while a town is published, so a
// newer version of the pack that leaves a claim out puts the town back. Pure except `listThings`, which only reads.

import { type ChunkFeature, projector, type RenderSpec, TREE_HABITS } from "@opentown/contracts";
import { isBarrierKind, isFinish } from "../../../engine/src/recipes/barrier";
import { MATERIAL_COLOR } from "../../../engine/src/recipes/prop";
import { round7 } from "../compose/published";
import type { Sql } from "../db";
import { loadPrivacyPolicy } from "../privacy";
import { standingSources, withheldOf } from "../terms";
import { spanEnd } from "./poles";

type Projection = ReturnType<typeof projector>;
type Pt = [number, number];
type Props = ChunkFeature["properties"];

/** The entity kind of a thing a pack puts in: it has no recorded outline, only its `thing.added` claim. */
export const ADDED_KIND = "thing";

export const THING_KEYS = [
  "thing.present",
  "thing.offset_m",
  "thing.bearing_deg",
  "thing.height_m",
  "thing.width_m",
  "thing.kind",
  "thing.species",
  "thing.color",
  "thing.material",
  "thing.added",
] as const;

/** What `thing.added` may put in. */
export const ADDED_KINDS = ["tree", "bush", "hydrant", "mailbox", "sign", "fence"] as const;
export type AddedKind = (typeof ADDED_KINDS)[number];

export type Added = { kind: AddedKind; at?: Pt; line?: Pt[] };

export interface ThingLook {
  height_m?: number;
  width_m?: number;
  kind?: string;
  species?: string;
  color?: string;
  material?: string;
}

export interface ThingClaims {
  present?: boolean;
  /** East and north, metres. */
  offset?: Pt;
  bearing_deg?: number;
  look: ThingLook;
  added?: Added;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isWord = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isLonLat = (v: unknown): v is Pt =>
  Array.isArray(v) &&
  v.length === 2 &&
  isNum(v[0]) &&
  isNum(v[1]) &&
  Math.abs(v[0]) <= 180 &&
  Math.abs(v[1]) <= 90;

/**
 * The claims of a pack with only the last of each `thing.*` key on one thing kept: the last claim of a pack wins over
 * its earlier ones, so a key said twice in one version is one claim and never a tie. Other claims are all kept, in order.
 */
export function lastThingClaims<C extends { entity: { kind: string; stable_key: string }; key: string }>(
  claims: readonly C[],
): C[] {
  const last = new Map<string, number>();
  claims.forEach((c, i) => {
    if (c.key.startsWith("thing.")) last.set(`${c.entity.kind}\u0000${c.entity.stable_key}\u0000${c.key}`, i);
  });
  const keep = new Set(last.values());
  return claims.filter((c, i) => !c.key.startsWith("thing.") || keep.has(i));
}

/** The `thing.*` values among an entity's resolved values; every value that cannot be read is a problem naming its key. */
export function readThingClaims(
  values: Iterable<{ key: string; value: unknown }>,
  ref: string,
): { claims: ThingClaims; problems: string[] } {
  const claims: ThingClaims = { look: {} };
  const problems: string[] = [];
  const bad = (key: string, why: string) => problems.push(`${key} on ${ref}: ${why}`);
  for (const { key, value } of values) {
    if (!key.startsWith("thing.")) continue;
    switch (key) {
      case "thing.present":
        if (typeof value === "boolean") claims.present = value;
        else bad(key, "expected true or false");
        break;
      case "thing.offset_m": {
        const o = value as { east?: unknown; north?: unknown } | unknown[] | null;
        const e = Array.isArray(o) ? o[0] : (o as { east?: unknown } | null)?.east;
        const n = Array.isArray(o) ? o[1] : (o as { north?: unknown } | null)?.north;
        if (isNum(e) && isNum(n) && (!Array.isArray(o) || o.length === 2)) claims.offset = [e, n];
        else bad(key, "expected [east, north] in metres");
        break;
      }
      case "thing.bearing_deg":
        if (isNum(value)) claims.bearing_deg = ((value % 360) + 360) % 360;
        else bad(key, "expected a number of degrees");
        break;
      case "thing.height_m":
      case "thing.width_m":
        if (isNum(value) && value > 0) claims.look[key === "thing.height_m" ? "height_m" : "width_m"] = value;
        else bad(key, "expected a size in metres above zero");
        break;
      case "thing.kind":
      case "thing.species":
      case "thing.color":
      case "thing.material":
        if (isWord(value)) claims.look[key.slice(6) as "kind" | "species" | "color" | "material"] = value;
        else bad(key, "expected a word");
        break;
      case "thing.added": {
        const a = value as { kind?: unknown; at?: unknown; line?: unknown } | null;
        const kind = a?.kind;
        if (!ADDED_KINDS.includes(kind as AddedKind)) {
          bad(key, `kind must be one of ${ADDED_KINDS.join(", ")}`);
        } else if (kind === "fence") {
          if (Array.isArray(a?.line) && a.line.length >= 2 && a.line.every(isLonLat))
            claims.added = { kind: "fence", line: a.line as Pt[] };
          else bad(key, "a fence needs a line of at least two [lon, lat] points");
        } else if (isLonLat(a?.at)) claims.added = { kind: kind as AddedKind, at: a!.at as Pt };
        else bad(key, "expected a place as [lon, lat]");
        break;
      }
      default:
        bad(key, "not a key a thing can carry");
    }
  }
  return { claims, problems };
}

/** The layer an added kind is drawn by: the first drawn layer whose recipe (and kit) draws it, else null. */
export function layerForAdded<L extends { key: string; render: RenderSpec | null }>(
  kind: AddedKind,
  layers: readonly L[],
): L | null {
  const kit = { hydrant: "kit:hydrant", mailbox: "kit:mailbox", sign: "kit:street-sign" } as const;
  return (
    layers.find((l) => {
      const r = l.render;
      if (!r) return false;
      if (kind === "tree" || kind === "bush") return r.recipe === "tree";
      if (kind === "fence") return r.recipe === "barrier";
      return r.recipe === "prop" && r.model === kit[kind];
    }) ?? null
  );
}

/** A layer the release draws an added kind with when the town's packs have no layer of their own for it. */
export interface AddedLayer {
  key: string;
  title: string;
  entity_kind: string;
  geometry_type: "point" | "line";
  render: RenderSpec;
  inspect: { title: string; rows: string[] };
  pack_version_id: string;
}

const ADDED_LAYERS: Record<Exclude<AddedKind, "tree" | "bush">, AddedLayer> = {
  hydrant: addedLayer("hydrant", "Hydrants", "point", { recipe: "prop", model: "kit:hydrant" }),
  mailbox: addedLayer("mailbox", "Mailboxes", "point", { recipe: "prop", model: "kit:mailbox" }),
  sign: addedLayer("sign", "Street signs", "point", { recipe: "prop", model: "kit:street-sign" }),
  fence: addedLayer("fence", "Fences", "line", { recipe: "barrier", default_kind: "picket" }),
};

function addedLayer(
  kind: string,
  title: string,
  geometry_type: "point" | "line",
  render: RenderSpec,
): AddedLayer {
  return {
    key: `added-${kind}`,
    title,
    entity_kind: kind,
    geometry_type,
    render,
    inspect: { title, rows: [] },
    pack_version_id: "",
  };
}

/**
 * The layer an added kind is drawn by: one of the town's own drawn layers, else (for a kind the engine draws
 * with a kit of its own) a layer made for it. Null for a tree or bush in a town that draws no trees.
 */
export function layerForAddedOrOwn<L extends { key: string; render: RenderSpec | null }>(
  kind: AddedKind,
  layers: readonly L[],
): L | AddedLayer | null {
  const own = layerForAdded(kind, layers);
  if (own) return own;
  return kind === "tree" || kind === "bush" ? null : ADDED_LAYERS[kind];
}

/** The simplest honest shape of a kind that has no recipe of its own: a bush is a small round crown. */
export function addedDefaults(kind: AddedKind): Record<string, unknown> {
  if (kind === "bush")
    return {
      "tree.habit": "ornamental",
      "tree.height_m": 1.2,
      "tree.crown_spread_m": 1.4,
      "tree.species": "bush",
    };
  if (kind === "fence") return { "barrier.kind": "picket" };
  return {};
}

/** The property each recipe reads for each thing a claim can change, or null when the recipe does not draw it. */
function drawnKeys(spec: RenderSpec): Record<keyof ThingLook | "heading", string | null> {
  const s = (name: string, fallback: string) =>
    typeof spec[name] === "string" ? (spec[name] as string) : fallback;
  const none = {
    height_m: null,
    width_m: null,
    kind: null,
    species: null,
    color: null,
    material: null,
    heading: null,
  };
  switch (spec.recipe) {
    case "tree":
      return {
        ...none,
        height_m: s("height", "tree.height_m"),
        width_m: s("spread", "tree.crown_spread_m"),
        kind: "tree.habit",
        species: "tree.species",
      };
    case "pole":
      return {
        ...none,
        height_m: s("height", "pole.height_m"),
        kind: s("kind", "pole.kind"),
        material: s("material", "pole.material"),
        heading: s("heading", "pole.heading_deg"),
      };
    case "prop":
      // A prop is drawn from its kit: only its height and the way it faces come from the record.
      return { ...none, height_m: s("height", "pole.height_m"), heading: s("heading", "pole.heading_deg") };
    case "barrier":
      return {
        ...none,
        height_m: s("height", "barrier.height_m"),
        kind: s("kind", "barrier.kind"),
        color: s("finish", "barrier.finish"),
        material: s("finish", "barrier.finish"),
      };
    case "ribbon":
      return { ...none, width_m: s("width", "road.surface_width_m") };
    case "surface":
      return { ...none, kind: "driveway.kind" };
    default:
      return none;
  }
}

/** Why a value cannot be drawn by a recipe, or null when it can. */
function undrawable(recipe: string, field: keyof ThingLook, value: unknown): string | null {
  if (recipe === "tree" && field === "kind" && !(TREE_HABITS as readonly string[]).includes(String(value)))
    return `a tree is drawn in one of ${TREE_HABITS.join(", ")}`;
  if (
    recipe === "pole" &&
    field === "material" &&
    !Object.hasOwn(MATERIAL_COLOR, String(value).toLowerCase())
  )
    return `a pole is drawn in ${Object.keys(MATERIAL_COLOR).join(", ")}`;
  if (recipe === "surface" && field === "kind" && value !== "flat" && value !== "cut")
    return "a driveway is flat or cut";
  if (recipe === "barrier") {
    if (field === "kind" && !isBarrierKind(value))
      return "a fence is drawn as a picket, board, chain_link, post_rail, stone_wall, retaining_wall or hedge";
    if ((field === "color" || field === "material") && !isFinish(value))
      return "a fence finish is a known word or a #rrggbb colour";
  }
  return null;
}

const FIELD_KEY: Record<keyof ThingLook, string> = {
  height_m: "thing.height_m",
  width_m: "thing.width_m",
  kind: "thing.kind",
  species: "thing.species",
  color: "thing.color",
  material: "thing.material",
};

/** Sets what the claims change on a feature's properties; returns a problem for every value the recipe cannot draw. */
export function applyLook(
  props: Props,
  spec: RenderSpec,
  look: ThingLook,
  ref: string,
  lead: (thingKey: string) => unknown = () => undefined,
): string[] {
  const keys = drawnKeys(spec);
  const problems: string[] = [];
  // A colour says more than a material for a fence: apply the material first, then the colour over it.
  for (const field of ["height_m", "width_m", "kind", "species", "material", "color"] as const) {
    const value = look[field];
    if (value === undefined) continue;
    const target = keys[field];
    const why =
      target === null ? `the ${spec.recipe} recipe does not draw it` : undrawable(spec.recipe, field, value);
    if (why !== null) {
      problems.push(`${FIELD_KEY[field]} on ${ref}: ${why}`);
      continue;
    }
    props[target!] = value;
    // The value now comes from the claim: its provenance says so.
    const l = lead(FIELD_KEY[field]);
    if (props._p && l) props._p[target!] = l as never;
  }
  return problems;
}

const toPoint = (P: Projection, c: number[]): Pt => P.toLocal(c[0]!, c[1]!, 0).slice(0, 2) as Pt;
const toLonLat = (P: Projection, p: Pt): number[] => {
  const [lon, lat] = P.toLonLat(p[0], p[1], 0);
  return [round7(lon!), round7(lat!)];
};

type Geometry = { type: string; coordinates?: unknown; geometries?: unknown[] };

function mapCoords(g: unknown, fn: (c: number[]) => number[]): unknown {
  if (!Array.isArray(g)) return g;
  return typeof g[0] === "number" ? fn(g as number[]) : g.map((x) => mapCoords(x, fn));
}

/** The geometry moved by metres east and north. */
export function moveGeometry<G extends Geometry>(g: G, offset: Pt, P: Projection): G {
  if (g.type === "GeometryCollection")
    return { ...g, geometries: (g.geometries ?? []).map((x) => moveGeometry(x as Geometry, offset, P)) };
  return {
    ...g,
    coordinates: mapCoords(g.coordinates, (c) => {
      const p = toPoint(P, c);
      return toLonLat(P, [p[0] + offset[0], p[1] + offset[1]]);
    }),
  };
}

/** A line turned about the middle of its run until the run (first vertex to last) heads along `bearing`. */
export function turnLine<G extends Geometry>(g: G, bearingDeg: number, P: Projection): G {
  const all: number[][] = [];
  const collect = (x: unknown) => {
    if (!Array.isArray(x)) return;
    if (typeof x[0] === "number") all.push(x as number[]);
    else x.forEach(collect);
  };
  collect(g.coordinates);
  if (all.length < 2) return g;
  const a = toPoint(P, all[0]!);
  const b = toPoint(P, all[all.length - 1]!);
  const run = Math.atan2(b[0] - a[0], b[1] - a[1]);
  const by = (bearingDeg * Math.PI) / 180 - run;
  const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const [s, c] = [Math.sin(by), Math.cos(by)];
  return {
    ...g,
    coordinates: mapCoords(g.coordinates, (p) => {
      const q = toPoint(P, p);
      const [de, dn] = [q[0] - mid[0], q[1] - mid[1]];
      // A clockwise turn (bearings grow clockwise) of the offset from the middle.
      return toLonLat(P, [mid[0] + de * c + dn * s, mid[1] - de * s + dn * c]);
    }),
  };
}

/**
 * Applies the claims of one feature of a recipe: moves and turns its geometry, changes its look. Changes `props`.
 * A bearing turns what has a way it faces (a pole, a hydrant, a sign) or a run (a fence); a tree has none.
 */
export function applyThing(a: {
  geometry: Geometry;
  props: Props;
  spec: RenderSpec;
  claims: ThingClaims;
  P: Projection;
  ref: string;
  /** The provenance tuple of the claim for a `thing.*` key. */
  lead?: (thingKey: string) => unknown;
}): { geometry: Geometry; problems: string[] } {
  const { props, spec, claims, P, ref } = a;
  let geometry = a.geometry;
  const problems = applyLook(props, spec, claims.look, ref, a.lead);
  if (claims.bearing_deg !== undefined) {
    const heading = drawnKeys(spec).heading;
    if (heading !== null && geometry.type === "Point") {
      props[heading] = claims.bearing_deg;
      const l = a.lead?.("thing.bearing_deg");
      if (props._p && l) props._p[heading] = l as never;
    } else if (/LineString/.test(geometry.type)) geometry = turnLine(geometry, claims.bearing_deg, P);
    else problems.push(`thing.bearing_deg on ${ref}: the ${spec.recipe} recipe has no way it faces`);
  }
  if (claims.offset) geometry = moveGeometry(geometry, claims.offset, P);
  return { geometry, problems };
}

/** The stable key of a thing as a wire end names it: `<kind>:<key>`. */
export const wireEndOf = (kind: string, stableKey: string) => `${kind}:${stableKey}`;

/**
 * Takes out of the spans of the remaining poles every wire that ends at a pole that is gone, so none hangs in
 * the air. The wire is dropped, not re-strung: the next pole is not the one the wire was surveyed to. Returns the
 * number of wires taken out. Changes the features.
 */
export function dropWiresToGone(
  features: Iterable<ChunkFeature>,
  gone: ReadonlySet<string>,
  poleKind: string,
): number {
  let dropped = 0;
  if (!gone.size) return 0;
  for (const f of features) {
    const spans = f.properties["wire.spans"] as Record<string, unknown> | undefined;
    if (!spans || typeof spans !== "object") continue;
    const pe = f.properties._pe?.["wire.spans"] as Record<string, unknown> | undefined;
    for (const k of Object.keys(spans)) {
      const e = spanEnd(k);
      if (!e || e.kind !== poleKind || !gone.has(wireEndOf(e.kind, e.key))) continue;
      delete spans[k];
      if (pe) delete pe[k];
      dropped++;
    }
    if (!Object.keys(spans).length) {
      delete f.properties["wire.spans"];
      delete f.properties._p?.["wire.spans"];
      delete f.properties._pe?.["wire.spans"];
    } else if (pe) {
      const lead = (Object.values(pe) as unknown[][]).find((t) => t[0] === "seen") ?? Object.values(pe)[0];
      if (lead && f.properties._p) f.properties._p["wire.spans"] = lead as never;
    }
  }
  return dropped;
}

/**
 * Moves the end of every wire span that stands on a pole a pack moved, and re-scales the sag of every span whose
 * pole or end moved, so no wire is left hanging where a pole used to stand. `byEntity` holds the offsets (east, north,
 * metres) by the published id of each moved pole, `byEnd` by the way a span end names it. Changes the features.
 */
export function followMovedPoles(
  features: Iterable<ChunkFeature>,
  byEntity: ReadonlyMap<string, Pt>,
  byEnd: ReadonlyMap<string, Pt>,
  P: Projection,
): number {
  let moved = 0;
  if (!byEntity.size && !byEnd.size) return 0;
  for (const f of features) {
    const spans = f.properties["wire.spans"] as Record<string, Record<string, unknown>> | undefined;
    if (!spans || typeof spans !== "object") continue;
    const own = byEntity.get(String(f.properties._id)) ?? [0, 0];
    const at = (f.geometry as { coordinates?: number[] }).coordinates;
    if (!at) continue;
    for (const [k, sp] of Object.entries(spans)) {
      const e = spanEnd(k);
      const theirs = (e && byEnd.get(wireEndOf(e.kind, e.key))) || [0, 0];
      if (!Array.isArray(sp?.to) || (own[0] === 0 && own[1] === 0 && theirs[0] === 0 && theirs[1] === 0))
        continue;
      const to = sp.to as number[];
      const nowFrom = toPoint(P, at);
      const wasFrom: Pt = [nowFrom[0] - own[0], nowFrom[1] - own[1]];
      const wasTo = toPoint(P, to);
      const nowTo: Pt = [wasTo[0] + theirs[0], wasTo[1] + theirs[1]];
      sp.to = [...toLonLat(P, nowTo), ...to.slice(2)];
      const was = Math.hypot(wasTo[0] - wasFrom[0], wasTo[1] - wasFrom[1]);
      const now = Math.hypot(nowTo[0] - nowFrom[0], nowTo[1] - nowFrom[1]);
      if (typeof sp.sag_m === "number" && was > 0) sp.sag_m = round2(sp.sag_m * (now / was));
      moved++;
    }
  }
  return moved;
}

/** Whether a point (lon, lat) lies inside any of the rings. */
export function insideRings(p: Pt, rings: readonly (readonly (readonly number[])[])[]): boolean {
  return rings.some((ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]!;
      const [xj, yj] = ring[j]!;
      if (yi! > p[1] !== yj! > p[1] && p[0] < ((xj! - xi!) * (p[1] - yi!)) / (yj! - yi!) + xi!)
        inside = !inside;
    }
    return inside;
  });
}

/** One row of the town's list of things. */
export interface ThingRow {
  id: string;
  stable_key: string;
  kind: string;
  x: number;
  y: number;
  bearing_deg?: number;
  height_m?: number;
  spread_m?: number;
  width_m?: number;
  species?: string;
  color?: string;
  material?: string;
  present: boolean;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Builds a thing's row from what its layer's recipe reads, with its `thing.*` claims over it: the same values
 * the published town draws. `at` is where it stands now in lon/lat (before the offset).
 */
export function thingRow(a: {
  id: string;
  stableKey: string;
  layerKind: string;
  spec: RenderSpec;
  at: Pt;
  values: ReadonlyMap<string, unknown>;
  claims: ThingClaims;
  gone: boolean;
  P: Projection;
}): ThingRow {
  const { spec, values, claims } = a;
  const keys = drawnKeys(spec);
  const read = (k: string | null) => (k === null ? undefined : values.get(k));
  const num = (v: unknown) => (isNum(v) ? round2(v) : undefined);
  const word = (v: unknown) => (isWord(v) ? v : undefined);
  // A claim is shown only when the recipe draws it: the town prints what it publishes.
  const said = (field: keyof ThingLook) => {
    const v = claims.look[field];
    return v !== undefined && keys[field] !== null && undrawable(spec.recipe, field, v) === null
      ? v
      : undefined;
  };
  const [e, n] = toPoint(a.P, a.at);
  const off = claims.offset ?? [0, 0];
  const row: ThingRow = {
    id: a.id,
    stable_key: a.stableKey,
    kind: claims.added?.kind ?? a.layerKind,
    x: round2(e + off[0]),
    y: round2(n + off[1]),
    present: !a.gone,
  };
  const set = <K extends keyof ThingRow>(k: K, v: ThingRow[K] | undefined) => {
    if (v !== undefined) row[k] = v;
  };
  const turns = keys.heading !== null || spec.recipe === "barrier" || spec.recipe === "ribbon";
  set("bearing_deg", num((turns ? claims.bearing_deg : undefined) ?? read(keys.heading)));
  set("height_m", num(said("height_m") ?? read(keys.height_m)));
  set("spread_m", spec.recipe === "tree" ? num(said("width_m") ?? read(keys.width_m)) : undefined);
  set("width_m", spec.recipe === "tree" ? undefined : num(said("width_m") ?? read(keys.width_m)));
  set("species", word(said("species") ?? read(keys.species)));
  if (spec.recipe === "barrier") {
    // A fence's finish is one value: a #rrggbb colour is its colour, a word from the table its material.
    const finish = word(said("color") ?? said("material") ?? read(keys.color));
    if (finish !== undefined) set(finish.startsWith("#") ? "color" : "material", finish);
  } else {
    set("color", word(said("color") ?? read(keys.color)));
    set("material", word(said("material") ?? read(keys.material)));
  }
  return row;
}

/** The resolved keys a row reads, for the layers it covers. */
export function rowKeys(specs: readonly RenderSpec[]): string[] {
  const keys = new Set<string>([...THING_KEYS, "tree.standing"]);
  for (const s of specs) for (const k of Object.values(drawnKeys(s))) if (k) keys.add(k);
  return [...keys];
}

/** A fence line or point of an added thing as a published geometry. */
export function addedGeometry(a: Added): Geometry {
  return a.line
    ? { type: "LineString", coordinates: a.line.map((c) => [round7(c[0]), round7(c[1])]) }
    : { type: "Point", coordinates: [round7(a.at![0]), round7(a.at![1])] };
}

/** A layer as the release and the list read it. */
export interface DrawnLayer {
  key: string;
  entity_kind: string;
  geometry_type: string;
  render: RenderSpec | null;
  pack_version_id: string;
}

/**
 * One drawn layer set per entity kind: when two packs both render a kind, only the pack first in `versionIds`
 * (highest precedence) draws it, so an entity is never published twice.
 */
export function drawnLayersOf<L extends DrawnLayer>(
  layers: readonly L[],
  versionIds: readonly string[],
): L[] {
  const rank = new Map(versionIds.map((id, i) => [id, i]));
  const winner = new Map<string, L>();
  for (const l of layers) {
    if (!l.render) continue;
    const cur = winner.get(l.entity_kind);
    if (cur === undefined || rank.get(l.pack_version_id)! < rank.get(cur.pack_version_id)!)
      winner.set(l.entity_kind, l);
  }
  return layers.filter((l) => l.render && winner.get(l.entity_kind) === l);
}

const BATCH = 5000;

/** The resolved values of `keys` on the entities, by entity id, read in batches. */
export async function resolvedValues(
  sql: Sql,
  ids: readonly string[],
  keys: readonly string[],
  /** When given, filled with the provenance of each value: method, confidence, source key. */
  leads?: Map<string, Map<string, [string, string, string | null]>>,
): Promise<Map<string, Map<string, unknown>>> {
  const out = new Map<string, Map<string, unknown>>();
  for (let i = 0; i < ids.length; i += BATCH) {
    const part = ids.slice(i, i + BATCH);
    const rows = await sql<
      {
        id: string;
        key: string;
        value: unknown;
        method: string;
        confidence: string;
        source_key: string | null;
      }[]
    >`
      SELECT entity_id::text AS id, key, value, method, confidence, source_key FROM resolved
      WHERE entity_id IN ${sql(part)} AND key IN ${sql([...keys])}`;
    for (const r of rows) {
      const m = out.get(r.id) ?? new Map<string, unknown>();
      m.set(r.key, r.value);
      out.set(r.id, m);
      if (leads) {
        const l = leads.get(r.id) ?? new Map();
        l.set(r.key, [r.method, r.confidence, r.source_key]);
        leads.set(r.id, l);
      }
    }
  }
  return out;
}

/**
 * The entities that are gone: those a pack says are not there, and the survivor of every record joined to one
 * that is, so removing a tree joined from two records removes both. `suppressedBy` maps a joined record to its survivor.
 */
export function goneIds(
  values: ReadonlyMap<string, ReadonlyMap<string, unknown>>,
  suppressedBy: ReadonlyMap<string, string>,
): Set<string> {
  const gone = new Set<string>();
  for (const [id, m] of values)
    if (m.get("thing.present") === false) {
      gone.add(id);
      const survivor = suppressedBy.get(id);
      if (survivor) gone.add(survivor);
    }
  return gone;
}

/** A thing a pack put in, standing in one place, with the claims that came with it. */
export interface AddedRow {
  id: string;
  stable_key: string;
  /** Null when the claim could not be read; `problems` says why. */
  added: Added | null;
  values: Map<string, unknown>;
  /** The provenance of each of the claims, by key. */
  leads: Map<string, [string, string, string | null]>;
  problems: string[];
}

/**
 * The things the town's packs put in now: entities of kind `thing` whose `thing.added` claim still counts, that stand
 * inside a published area. One read of the entities by (town, kind), one of their values by entity.
 * A claim a newer version left out is no longer resolved, so the thing is not found.
 */
export async function addedThings(
  sql: Sql,
  townId: string,
  versionIds: readonly string[],
): Promise<AddedRow[]> {
  const entities = await sql<{ id: string; stable_key: string }[]>`
    SELECT id::text AS id, stable_key FROM entities WHERE town_id = ${townId} AND kind = ${ADDED_KIND} ORDER BY stable_key`;
  if (!entities.length) return [];
  const leads = new Map<string, Map<string, [string, string, string | null]>>();
  const values = await resolvedValues(
    sql,
    entities.map((e) => e.id),
    THING_KEYS,
    leads,
  );
  const found: AddedRow[] = [];
  for (const e of entities) {
    const v = values.get(e.id);
    if (!v?.has("thing.added")) continue;
    const read = readThingClaims(
      [...v].map(([key, value]) => ({ key, value })),
      `${ADDED_KIND} ${e.stable_key}`,
    );
    found.push({
      id: e.id,
      stable_key: e.stable_key,
      added: read.claims.added ?? null,
      values: v,
      leads: leads.get(e.id)!,
      problems: read.problems,
    });
  }
  const placed = found.filter((f) => f.added);
  if (!placed.length) return found;
  const mid = (a: Added): Pt => (a.at ?? a.line![0]!) as Pt;
  const inside = await sql<{ i: number }[]>`
    SELECT t.i::int AS i FROM unnest(${placed.map((f) => mid(f.added!)[0])}::float8[], ${placed.map((f) => mid(f.added!)[1])}::float8[])
      WITH ORDINALITY AS t(lon, lat, i)
    WHERE EXISTS (SELECT 1 FROM coverage_areas ca WHERE ca.town_id = ${townId} AND ca.published
      AND ca.pack_version_id IN ${sql([...versionIds])}
      AND ST_Within(ST_SetSRID(ST_MakePoint(t.lon, t.lat), 4326), ca.area))`;
  const ok = new Set(inside.map((r) => placed[r.i - 1]!.id));
  return found.filter((f) => !f.added || ok.has(f.id));
}

/**
 * The rows of one layer inside a published area: the entities and one point on each. A point is tested by a point on
 * its surface, a line by where it meets the area, a surface by a point on it; both state `&&` first so `resolved_geometry_geom` is used.
 * Not awaited here, so a test can ask the database for its plan.
 */
export function thingRowsQuery(
  sql: Sql,
  townId: string,
  l: { entity_kind: string; geometry_type: string },
  versionIds: readonly string[],
) {
  const inside =
    l.geometry_type === "line"
      ? sql`ST_Intersects(rg.geom, ca.area)`
      : sql`ST_Within(ST_PointOnSurface(rg.geom), ca.area)`;
  return sql<
    {
      id: string;
      stable_key: string;
      suppressed_by: string | null;
      source_key: string | null;
      flags: unknown;
      g: string;
    }[]
  >`
    SELECT DISTINCT ON (e.id) e.id::text AS id, e.stable_key, e.suppressed_by::text AS suppressed_by, rg.source_key, rg.flags,
      ST_AsGeoJSON(ST_PointOnSurface(rg.geom)) AS g
    FROM coverage_areas ca
    JOIN resolved_geometry rg ON rg.geom && ca.area AND ${inside}
    JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind = ${l.entity_kind}
    WHERE ca.town_id = ${townId} AND ca.published AND ca.pack_version_id IN ${sql([...versionIds])}
    ORDER BY e.id`;
}

/**
 * The town's things as JSON rows: every point or line a layer draws inside a published area, those marked gone too,
 * with the same values the release draws. Only reads.
 */
export async function listThings(sql: Sql, townId: string): Promise<ThingRow[]> {
  const [town] = await sql`SELECT origin_lon, origin_lat FROM towns WHERE id = ${townId}`;
  if (!town || town.origin_lon === null) throw new Error(`town ${townId} has no boundary yet`);
  const P = projector({ lon: town.origin_lon, lat: town.origin_lat, h_m: 0 });
  const versions = await sql<{ id: string }[]>`
    SELECT v.id FROM town_packs tp JOIN pack_versions v ON v.id = tp.active_version_id JOIN packs p ON p.id = tp.pack_id
    WHERE tp.town_id = ${townId} AND tp.enabled AND v.status <> 'revoked' ORDER BY tp.precedence DESC, p.name`;
  const versionIds = versions.map((v) => v.id);
  if (!versionIds.length) return [];
  const layers = await sql<DrawnLayer[]>`
    SELECT key, entity_kind, geometry_type, render, pack_version_id FROM layers
    WHERE pack_version_id IN ${sql(versionIds)} ORDER BY key`;
  const drawn = drawnLayersOf(layers, versionIds);
  // Points and lines, and the driveways (surfaces): a building is never listed, it is not moved or resized this way.
  const things = drawn.filter(
    (l) =>
      (l.geometry_type === "point" ||
        l.geometry_type === "line" ||
        (l.geometry_type === "polygon" && l.render?.recipe === "surface")) &&
      l.render?.recipe !== "building",
  );
  const policy = await loadPrivacyPolicy(sql, townId);
  // What a public release leaves out, by the name its facts carry: the list never names what the release does not.
  const forbidden = withheldOf(await standingSources(sql, townId)).refSet;
  const keys = rowKeys(things.map((l) => l.render!));
  const out: ThingRow[] = [];
  for (const l of things) {
    const rows = await thingRowsQuery(sql, townId, l, versionIds);
    const leads = new Map<string, Map<string, [string, string, string | null]>>();
    const values = await resolvedValues(
      sql,
      rows.map((r) => r.id),
      keys,
      leads,
    );
    // The release never hears a word from a source that may not be redistributed, so neither does the list.
    for (const [id, m] of values)
      for (const k of [...m.keys()]) {
        const from = leads.get(id)?.get(k)?.[2];
        if (k.startsWith("thing.") && from && forbidden.has(from)) m.delete(k);
      }
    const joined = new Map(rows.filter((r) => r.suppressed_by).map((r) => [r.id, r.suppressed_by!]));
    const gone = goneIds(values, joined);
    for (const r of rows) {
      if (
        (r.suppressed_by && !values.get(r.id)?.has("thing.offset_m")) ||
        policy.hidden.has(r.id) ||
        (r.source_key && forbidden.has(r.source_key))
      )
        continue;
      const left = (r.flags as Record<string, unknown> | null)?.left_out === true;
      const v = values.get(r.id) ?? new Map<string, unknown>();
      const { claims } = readThingClaims(
        [...v].map(([key, value]) => ({ key, value })),
        r.stable_key,
      );
      const c = (JSON.parse(r.g) as { coordinates: number[] }).coordinates;
      out.push(
        thingRow({
          id: r.id,
          stableKey: r.stable_key,
          layerKind: l.entity_kind,
          spec: l.render!,
          at: [c[0]!, c[1]!],
          values: v,
          claims,
          gone: gone.has(r.id) || left || v.get("tree.standing") === false,
          P,
        }),
      );
    }
  }
  for (const a of await addedThings(sql, townId, versionIds)) {
    if (!a.added || policy.hidden.has(a.id)) continue;
    const addedFrom = a.leads.get("thing.added")?.[2];
    if (addedFrom && forbidden.has(addedFrom)) continue;
    const layer = layerForAddedOrOwn(a.added.kind, things);
    if (!layer) continue;
    const { claims } = readThingClaims(
      [...a.values].map(([key, value]) => ({ key, value })),
      a.stable_key,
    );
    const at = (a.added.at ?? a.added.line![0]!) as Pt;
    out.push(
      thingRow({
        id: a.id,
        stableKey: a.stable_key,
        layerKind: a.added.kind,
        spec: layer.render!,
        at,
        values: new Map([...Object.entries(addedDefaults(a.added.kind)), ...a.values]),
        claims,
        gone: claims.present === false,
        P,
      }),
    );
  }
  return out.sort((a, b) =>
    a.kind < b.kind
      ? -1
      : a.kind > b.kind
        ? 1
        : a.stable_key < b.stable_key
          ? -1
          : a.stable_key > b.stable_key
            ? 1
            : 0,
  );
}
