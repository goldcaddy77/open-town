// Deterministic matching of incoming features to the town's entities. Pure code: spatial arithmetic,
// minimum-cost 1:1 assignment and precedence rules. No model, no network, no clock, no randomness,
// and no step reads row order: features are put in a canonical order first and every tie breaks on ids.
import { methodStrength } from "@opentown/contracts";
import { stableStringify } from "../db/intervals";
import { minCostAssignment } from "./bipartite";
import {
  distCm,
  geomHash,
  overlap,
  type Pt,
  type Ring,
  ringArea,
  ringCentroid,
  snapPoint,
  snapRing,
} from "./geom";
import { boxOf, components, GridIndex } from "./spatial";
import type {
  Alias,
  ConflateOptions,
  ConflationResult,
  ExistingEntity,
  FeatureKind,
  Incoming,
  Lineage,
  LineageKind,
  MatchStage,
} from "./types";

// ---- tolerances (all lengths in metres unless the name says cm) ----
export const TREE_EXCLUSION_M = 1.0;
export const TREE_GATE_MIN_M = 2.5;
export const TREE_GATE_MAX_M = 6.0;
export const FURNITURE_GATE_MIN_M = 2.0;
export const POINT_ALIAS_MIN_M = 2.0;
export const BUILDING_ALIAS_IOU = 0.35;
export const BUILDING_ALIAS_SHIFT_M = 5.0;
export const BUILDING_MATCH_IOU = 0.5;
export const PART_OF_IOS = 0.7;
export const AMBIGUOUS_IOU = 0.2;
export const W_DIST = 1;
export const W_S = 0.5;
export const W_SIZE = 0.25;
/**
 * How much better the best thing must fit than the next one, by kind, for a record to be matched at all.
 * A building: overlap share. A tree or a street thing: metres of weighted distance. A line is never matched.
 */
export const AMBIGUITY_MARGIN: Record<FeatureKind, number> = {
  building: 0.05,
  tree: 0.1,
  furniture: 0.1,
  linear: 0,
};

const cm = (m: number) => Math.round(m * 100);

/**
 * Rows whose best two candidates cost within `margin` of each other, and the things they fit, best first.
 * `costs` is every allowed (row, column, cost) pair; the lower cost is the better fit.
 */
export function nearTies(
  costs: { r: number; c: number; cost: number }[],
  margin: number,
): Map<number, number[]> {
  const byRow = new Map<number, { c: number; cost: number }[]>();
  for (const p of costs) byRow.set(p.r, [...(byRow.get(p.r) ?? []), p]);
  const out = new Map<number, number[]>();
  for (const [r, list] of byRow) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.cost - b.cost || a.c - b.c);
    const near = list.filter((p) => p.cost - list[0]!.cost <= margin);
    if (near.length > 1)
      out.set(
        r,
        near.map((p) => p.c),
      );
  }
  return out;
}

function listAmbiguous(st: State, inc: CInc, candidates: string[]): void {
  st.res.ambiguous.push({
    source_namespace: inc.f.source_namespace,
    external_id: inc.f.external_id,
    candidates,
  });
  st.res.dropped.push({
    source_namespace: inc.f.source_namespace,
    external_id: inc.f.external_id,
    reason: "ambiguous",
  });
}

/** An incoming feature on the centimetre grid. */
export interface CInc {
  f: Incoming;
  /** `(source_namespace, external_id)`, the key claims stay under. */
  key: string;
  hash: string;
  origin: string;
  pt?: Pt;
  ring?: Ring;
  line?: Pt[];
}

/** An entity on the centimetre grid, with the flags this run adds. */
export interface CEnt {
  e: ExistingEntity;
  id: string;
  pt?: Pt;
  ring?: Ring;
  line?: Pt[];
  origin: string | null;
  valid_to: string | null;
}

export const aliasKey = (ns: string, ext: string) => `${ns}\u0000${ext}`;
const originOf = (ns: string, pv: string) => `${ns}\u0000${pv}`;
const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const yearOf = (d: string) => Number(d.slice(0, 4));

function snapGeom(g: ExistingEntity["geom"]): { pt?: Pt; ring?: Ring; line?: Pt[]; hash: string } {
  if (g.type === "point") {
    const pt = snapPoint(g);
    return { pt, hash: geomHash(pt) };
  }
  if (g.type === "polygon") {
    const ring = snapRing(g.ring);
    return { ring, hash: geomHash(ring) };
  }
  const line = g.pts.map(snapPoint);
  return { line, hash: geomHash(line) };
}

/**
 * The canonical pre-pass: snap every shape to the centimetre grid, normalise ring winding and start
 * vertex, and sort by (source_namespace, canonical_geom_hash, external_id) so row order never matters.
 * A second row with the same (namespace, external id) is dropped.
 */
export function canonicalize(incoming: Incoming[]): { feats: CInc[]; duplicates: Incoming[] } {
  const all = incoming.map((f): CInc => {
    const g = snapGeom(f.geom);
    return {
      f,
      key: aliasKey(f.source_namespace, f.external_id),
      origin: originOf(f.source_namespace, f.pack_version),
      ...g,
    };
  });
  // Every field that could differ between two rows with one key is in the order, so which row of a
  // duplicate pair survives never depends on the order they arrived in.
  const tie = new Map(all.map((c) => [c, stableStringify([c.f.as_of, c.f.precedence, c.f.attrs ?? null])]));
  all.sort(
    (a, b) =>
      cmpStr(a.f.source_namespace, b.f.source_namespace) ||
      cmpStr(a.hash, b.hash) ||
      cmpStr(a.f.external_id, b.f.external_id) ||
      cmpStr(a.f.pack_version, b.f.pack_version) ||
      cmpStr(tie.get(a)!, tie.get(b)!),
  );
  // A row repeats only within one pack version: two versions of a pack each keep their feature.
  const seen = new Set<string>();
  const feats: CInc[] = [];
  const duplicates: Incoming[] = [];
  for (const c of all) {
    const k = `${c.origin}\u0000${c.f.external_id}`;
    if (seen.has(k)) duplicates.push(c.f);
    else {
      seen.add(k);
      feats.push(c);
    }
  }
  return { feats, duplicates };
}

export function canonEntity(e: ExistingEntity): CEnt {
  const g = snapGeom(e.geom);
  return {
    e,
    id: e.id,
    pt: g.pt,
    ring: g.ring,
    line: g.line,
    origin: e.origin ? originOf(e.origin.source_namespace, e.origin.pack_version) : null,
    valid_to: e.valid_to,
  };
}

/** Everything one conflation run reads and builds up. Groups (packs) are matched one after another. */
export interface State {
  ents: Map<string, CEnt>;
  aliases: Map<string, Alias>;
  lineage: Lineage[];
  claimed: Map<string, Set<string>>;
  linearAuthority: Map<string, string>;
  /** Matches the same-pack rule refused, held until the group is done. */
  blocks: { inc: CInc; ent: CEnt }[];
  /** `aliasKey` and entity of every record a person took off a thing: it never goes back to it. */
  handDetached: Set<string>;
  bornSeq: number;
  opts: ConflateOptions;
  res: ConflationResult;
}

export interface Decision {
  inc: CInc;
  /** The entity it matched; null when it mints a new one or is dropped. */
  entity_id: string | null;
  stage?: MatchStage;
  minted?: string;
  dropped?: boolean;
}

const sortedEnts = (st: State, pred: (c: CEnt) => boolean): CEnt[] =>
  [...st.ents.values()].filter(pred).sort((a, b) => cmpStr(a.id, b.id));

function blocked(st: State, ent: CEnt, inc: CInc): boolean {
  return (
    ent.origin === inc.origin ||
    !!st.claimed.get(ent.id)?.has(inc.origin) ||
    st.handDetached.has(`${inc.key}\u0000${ent.id}`)
  );
}
function claim(st: State, ent: CEnt, inc: CInc): void {
  const s = st.claimed.get(ent.id) ?? new Set();
  s.add(inc.origin);
  st.claimed.set(ent.id, s);
}

/** A feature blocked by cannot-link is only recorded if it ends up with no entity; see `matchGroup`. */
function recordCannotLink(st: State, inc: CInc, ent: CEnt) {
  st.blocks.push({ inc, ent });
}

function setAlias(st: State, inc: CInc, entityId: string): void {
  const k = inc.key;
  const old = st.aliases.get(k);
  if (old && !old.detached && old.entity_id === entityId) return;
  if (old && !old.detached && old.entity_id !== entityId)
    st.res.alias_detaches.push({
      source_namespace: inc.f.source_namespace,
      external_id: inc.f.external_id,
      entity_id: old.entity_id,
      reason: "reassigned",
    });
  st.aliases.set(k, {
    source_namespace: inc.f.source_namespace,
    external_id: inc.f.external_id,
    entity_id: entityId,
    pack_version: inc.f.pack_version,
  });
  st.res.alias_upserts.push({
    source_namespace: inc.f.source_namespace,
    external_id: inc.f.external_id,
    entity_id: entityId,
    pack_version: inc.f.pack_version,
    id_stability: inc.f.id_stability,
  });
}

function detachAlias(st: State, inc: CInc, entityId: string, reason: string): void {
  const a = st.aliases.get(inc.key);
  if (a) st.aliases.set(inc.key, { ...a, detached: true });
  st.res.alias_detaches.push({
    source_namespace: inc.f.source_namespace,
    external_id: inc.f.external_id,
    entity_id: entityId,
    reason,
  });
}

function geomOk(ent: CEnt, inc: CInc): boolean {
  if (inc.ring && ent.ring) {
    if (overlap(inc.ring, ent.ring).iou >= BUILDING_ALIAS_IOU) return true;
    return distCm(ringCentroid(inc.ring), ringCentroid(ent.ring)) <= cm(BUILDING_ALIAS_SHIFT_M);
  }
  if (inc.pt && ent.pt) {
    const acc = Math.max(inc.f.accuracy_m ?? 0, 0);
    return distCm(inc.pt, ent.pt) <= cm(Math.max(POINT_ALIAS_MIN_M, 2 * acc));
  }
  if (inc.line && ent.line) {
    const c = (l: Pt[]) => ({
      x: l.reduce((s, p) => s + p.x, 0) / l.length,
      y: l.reduce((s, p) => s + p.y, 0) / l.length,
    });
    return distCm(c(inc.line), c(ent.line)) <= cm(BUILDING_ALIAS_SHIFT_M);
  }
  return false;
}

/**
 * The building was torn down and rebuilt: the data says it was built, or permitted, after the footprint we
 * hold. Only dated outlines can say so: with no date for the held outline, or none for the new record
 * (which is what closes the old one), nothing is decided, and the day a thing was loaded stands in for neither.
 */
export function teardown(ent: CEnt, inc: CInc): boolean {
  if (ent.e.kind !== "building") return false;
  const held = ent.e.as_of;
  if (held === null || inc.f.as_of === null) return false;
  const { built_year, permit_date } = inc.f;
  return (built_year != null && built_year > yearOf(held)) || (permit_date != null && permit_date > held);
}

/** Why an alias hit cannot be trusted, or null when geometry and time both agree. */
function aliasFailure(ent: CEnt, inc: CInc): string | null {
  if (ent.e.kind !== inc.f.kind) return "kind_changed";
  if (ent.valid_to !== null && inc.f.as_of !== null && inc.f.as_of > ent.valid_to) return "entity_closed";
  if (teardown(ent, inc)) return "teardown";
  if (!geomOk(ent, inc)) return "geometry_moved";
  return null;
}

/** Open entities this one became, following replaced_by / split_into / merged_into edges. */
function successors(st: State, id: string): CEnt[] {
  const seen = new Set<string>([id]);
  const out: CEnt[] = [];
  const queue = [id];
  while (queue.length) {
    const cur = queue.shift()!;
    const next = st.lineage
      .filter((l) => l.from === cur && l.kind !== "part_of")
      .map((l) => l.to)
      .sort();
    for (const n of next) {
      if (seen.has(n)) continue;
      seen.add(n);
      const e = st.ents.get(n);
      if (!e) continue;
      if (e.valid_to === null) out.push(e);
      else queue.push(n);
    }
  }
  return out.sort((a, b) => cmpStr(a.id, b.id));
}

function geomScore(ent: CEnt, inc: CInc): number {
  if (inc.ring && ent.ring) return overlap(inc.ring, ent.ring).iou * 1e6;
  if (inc.pt && ent.pt) return -distCm(inc.pt, ent.pt);
  return 0;
}

export function addLineage(st: State, from: string, to: string, kind: LineageKind): void {
  if (st.lineage.some((l) => l.from === from && l.to === to && l.kind === kind)) return;
  const l = { from, to, kind };
  st.lineage.push(l);
  st.res.lineage.push(l);
}

/** Stage 1: a verified exact alias. Unstable ids skip it; a failed check detaches and re-matches on lineage. */
function stageOne(st: State, feats: CInc[], out: Decision[]): CInc[] {
  const rest: CInc[] = [];
  for (const inc of feats) {
    const a = st.aliases.get(inc.key);
    const usable =
      inc.f.id_stability !== "none" &&
      a &&
      !a.detached &&
      (inc.f.id_stability === "stable" || a.pack_version === inc.f.pack_version);
    const ent = usable ? st.ents.get(a.entity_id) : undefined;
    if (!usable || !ent) {
      rest.push(inc);
      continue;
    }
    const fail = aliasFailure(ent, inc);
    if (!fail) {
      if (st.claimed.get(ent.id)?.has(inc.origin)) {
        recordCannotLink(st, inc, ent);
        rest.push(inc);
        continue;
      }
      claim(st, ent, inc);
      out.push({ inc, entity_id: ent.id, stage: "alias" });
      continue;
    }
    detachAlias(st, inc, ent.id, fail);
    const heirs = successors(st, ent.id)
      .filter(
        (s) => s.e.kind === inc.f.kind && !aliasFailure(s, inc) && !st.claimed.get(s.id)?.has(inc.origin),
      )
      .sort((x, y) => geomScore(y, inc) - geomScore(x, inc) || cmpStr(x.id, y.id));
    if (heirs.length) {
      const h = heirs[0]!;
      claim(st, h, inc);
      setAlias(st, inc, h.id);
      out.push({ inc, entity_id: h.id, stage: "rematch" });
    } else rest.push(inc);
  }
  return rest;
}

/** Create the entity a feature starts. */
export function mint(st: State, inc: CInc): string {
  const id = `new:${inc.f.source_namespace}:${inc.f.external_id}`;
  const e: ExistingEntity = {
    id,
    kind: inc.f.kind,
    class: inc.f.class,
    geom: inc.f.geom,
    accuracy_m: inc.f.accuracy_m,
    as_of: inc.f.as_of,
    born_seq: ++st.bornSeq,
    valid_to: null,
    origin: { source_namespace: inc.f.source_namespace, pack_version: inc.f.pack_version },
    precedence: inc.f.precedence,
    road_id: inc.f.road_id,
    curb_side: inc.f.curb_side,
    s_m: inc.f.s_m,
    size: inc.f.size,
    in_row: inc.f.in_row,
    coverage_area: inc.f.coverage_area,
    claims: [],
  };
  const ent: CEnt = { e, id, pt: inc.pt, ring: inc.ring, line: inc.line, origin: inc.origin, valid_to: null };
  st.ents.set(id, ent);
  claim(st, ent, inc);
  st.res.minted.push({
    entity_id: id,
    source_namespace: inc.f.source_namespace,
    external_id: inc.f.external_id,
    kind: inc.f.kind,
    geom_hash: inc.hash,
    born_seq: e.born_seq!,
    valid_from: inc.f.as_of,
  });
  setAlias(st, inc, id);
  return id;
}

// ---------------------------------------------------------------- buildings

function matchBuildings(st: State, feats: CInc[], out: Decision[]): void {
  const pool0 = sortedEnts(st, (c) => c.e.kind === "building" && c.valid_to === null && !!c.ring);
  const index = new GridIndex();
  for (const c of pool0) index.insert(c.id, boxOf(c.ring!));
  const near = (inc: CInc) => index.query(boxOf(inc.ring!)).map((id) => st.ents.get(id)!);
  const overlapsEnough = (o: { iou: number; ios: number }) => o.iou >= AMBIGUOUS_IOU || o.ios >= PART_OF_IOS;

  // Temporal teardown first: a building built or permitted after the footprint we hold is a new incarnation.
  const remaining: CInc[] = [];
  const torn = new Set<string>();
  const successorCount = new Map<string, string[]>();
  for (const inc of feats) {
    const olds = near(inc).filter((c) => teardown(c, inc) && overlapsEnough(overlap(inc.ring!, c.ring!)));
    if (!olds.length) {
      remaining.push(inc);
      continue;
    }
    const id = mint(st, inc);
    out.push({ inc, entity_id: null, minted: id });
    for (const o of olds) {
      torn.add(o.id);
      if (o.valid_to === null) {
        // `teardown` only holds for a dated record, so the day it closes on is known.
        o.valid_to = inc.f.as_of!;
        st.res.closed.push({ entity_id: o.id, valid_to: inc.f.as_of! });
      }
      addLineage(st, o.id, id, "replaced_by");
      successorCount.set(o.id, [...(successorCount.get(o.id) ?? []), id]);
    }
  }
  // A torn-down building that several new ones came from was split, not replaced.
  for (const [old, heirs] of successorCount)
    if (heirs.length > 1)
      for (const h of heirs) {
        const l = st.lineage.find((x) => x.from === old && x.to === h && x.kind === "replaced_by")!;
        l.kind = "split_into";
      }

  // 1:1 assignment maximising IoU among pairs at or above 0.50.
  const cols = pool0.filter((c) => !torn.has(c.id));
  const rows = [...remaining].sort(
    (a, b) => cmpStr(a.f.external_id, b.f.external_id) || cmpStr(a.f.source_namespace, b.f.source_namespace),
  );
  const colIdx = new Map(cols.map((c, i) => [c.id, i]));
  const cost: (number | null)[][] = rows.map(() => cols.map(() => null));
  const pairs: { r: number; c: number }[] = [];
  rows.forEach((inc, r) => {
    for (const ent of near(inc)) {
      const c = colIdx.get(ent.id);
      if (c === undefined) continue;
      const o = overlap(inc.ring!, ent.ring!);
      if (o.iou < BUILDING_MATCH_IOU) continue;
      if (blocked(st, ent, inc)) {
        recordCannotLink(st, inc, ent);
        continue;
      }
      cost[r]![c] = -Math.round(o.iou * 1e6);
      pairs.push({ r, c });
    }
  });
  // A record that overlaps two buildings almost equally is listed and left alone: either match could be wrong.
  const margin = (st.opts.ambiguity_margin?.building ?? AMBIGUITY_MARGIN.building) * 1e6;
  const ties = nearTies(
    pairs.map((p) => ({ ...p, cost: cost[p.r]![p.c]! })),
    margin,
  );
  const live = pairs.filter((p) => !ties.has(p.r));
  const assigned = new Map<number, number>();
  for (const comp of components(live)) {
    const sub = comp.rows.map((r) => comp.cols.map((c) => cost[r]![c]!));
    for (const a of minCostAssignment(sub)) assigned.set(comp.rows[a.row]!, comp.cols[a.col]!);
  }
  const mintedNow: CInc[] = [];
  rows.forEach((inc, r) => {
    const c = assigned.get(r);
    if (ties.has(r)) {
      listAmbiguous(
        st,
        inc,
        ties.get(r)!.map((i) => cols[i]!.id),
      );
      out.push({ inc, entity_id: null, dropped: true });
      return;
    }
    if (c === undefined) {
      mintedNow.push(inc);
      return;
    }
    const ent = cols[c]!;
    claim(st, ent, inc);
    setAlias(st, inc, ent.id);
    out.push({ inc, entity_id: ent.id, stage: "hungarian" });
  });
  for (const inc of mintedNow) out.push({ inc, entity_id: null, minted: mint(st, inc) });

  // Overlaps that stayed separate: containment becomes part_of, the rest is suppressed by precedence.
  const fresh = [...out.filter((d) => d.minted).map((d) => d.minted!)].sort();
  const done = new Set<string>();
  const open = sortedEnts(st, (c) => c.e.kind === "building" && c.valid_to === null && !!c.ring);
  const idx = new GridIndex();
  for (const c of open) idx.insert(c.id, boxOf(c.ring!));
  for (const id of fresh) {
    const n = st.ents.get(id)!;
    if (!n.ring) continue;
    for (const oid of idx.query(boxOf(n.ring))) {
      if (oid === id) continue;
      const k = [id, oid].sort().join("|");
      if (done.has(k)) continue;
      done.add(k);
      const o = st.ents.get(oid)!;
      const ov = overlap(n.ring, o.ring!);
      const nSmaller = ringArea(n.ring) <= ringArea(o.ring!);
      if (ov.iou >= BUILDING_MATCH_IOU) suppressLower(st, n, o);
      else if (ov.ios >= PART_OF_IOS)
        addLineage(st, nSmaller ? n.id : o.id, nSmaller ? o.id : n.id, "part_of");
      else if (ov.iou >= AMBIGUOUS_IOU) suppressLower(st, n, o);
    }
  }
}

/** The one order for two shells: strength, dated before undated, newest date, pack rank, then id. */
export function outranks(a: ExistingEntity, aId: string, b: ExistingEntity, bId: string): boolean {
  const sa = methodStrength(a.method ?? "recorded");
  const sb = methodStrength(b.method ?? "recorded");
  if (sa !== sb) return sa < sb;
  if (a.as_of !== b.as_of) return !b.as_of ? true : !a.as_of ? false : a.as_of > b.as_of;
  const pa = a.precedence ?? 0;
  const pb = b.precedence ?? 0;
  return pa !== pb ? pa > pb : aId < bId;
}

/** The lower (strength, as_of, precedence, id) of two overlapping shells is hidden; nothing is deleted. */
function suppressLower(st: State, a: CEnt, b: CEnt): void {
  const aWins = outranks(a.e, a.id, b.e, b.id);
  const [win, lose] = aWins ? [a, b] : [b, a];
  if (!st.res.suppressed_overlap.some((s) => s.entity_id === lose.id))
    st.res.suppressed_overlap.push({ entity_id: lose.id, by: win.id });
}

// ------------------------------------------------------------------- points

interface PointRules {
  exclusion_m: number | null;
  gate_m: (a: number, b: number) => number;
  sameClass: boolean;
  weights: boolean;
}
const TREE_RULES: PointRules = {
  exclusion_m: TREE_EXCLUSION_M,
  gate_m: (a, b) => Math.min(Math.max(TREE_GATE_MIN_M, a + b), TREE_GATE_MAX_M),
  sameClass: false,
  weights: true,
};
const FURNITURE_RULES: PointRules = {
  exclusion_m: TREE_EXCLUSION_M,
  gate_m: (a, b) => Math.max(FURNITURE_GATE_MIN_M, a + b),
  sameClass: true,
  weights: false,
};

function compatible(ent: CEnt, inc: CInc, rules: PointRules): boolean {
  if (rules.sameClass && (ent.e.class ?? "") !== (inc.f.class ?? "")) return false;
  const ra = ent.e.road_id;
  const rb = inc.f.road_id;
  if (ra != null && rb != null && ra !== rb) return false;
  const sa = ent.e.curb_side;
  const sb = inc.f.curb_side;
  return !(sa != null && sb != null && sa !== sb);
}

function matchPoints(st: State, feats: CInc[], kind: FeatureKind, out: Decision[]): void {
  const rules = kind === "tree" ? TREE_RULES : FURNITURE_RULES;
  // A hidden duplicate is no place for another source's record to land: the one drawn there is.
  const pool = sortedEnts(st, (c) => c.e.kind === kind && c.valid_to === null && !!c.pt && !c.e.suppressed);
  const index = new GridIndex();
  for (const c of pool) index.insert(c.id, boxOf([c.pt!]));
  const near = (inc: CInc, m: number) => index.query(boxOf([inc.pt!]), cm(m)).map((id) => st.ents.get(id)!);
  const matched = new Set<string>();

  // A record that fits two things within the margin is listed and neither matched nor added.
  const marginM = st.opts.ambiguity_margin?.[kind] ?? AMBIGUITY_MARGIN[kind];
  const unsure = new Set<string>();
  // Hard physical exclusion: within 1.0 m is the same thing, whatever else disagrees. Two things that are
  // both nearly as close as the closest are a tie, and the record is listed rather than given to the lower id.
  const ex: { d: number; ent: CEnt; inc: CInc }[] = [];
  const reach = rules.exclusion_m! + marginM;
  const exByKey = new Map<string, { d: number; ent: CEnt; inc: CInc }[]>();
  for (const inc of feats)
    for (const ent of near(inc, reach)) {
      const d = distCm(inc.pt!, ent.pt!);
      if (d > cm(reach) || (rules.sameClass && (ent.e.class ?? "") !== (inc.f.class ?? ""))) continue;
      const entry = { d, ent, inc };
      exByKey.set(inc.key, [...(exByKey.get(inc.key) ?? []), entry]);
      if (d <= cm(rules.exclusion_m!)) ex.push(entry);
    }
  for (const [key, list] of exByKey) {
    list.sort((a, b) => a.d - b.d || cmpStr(a.ent.id, b.ent.id));
    const open = list.filter((x) => !blocked(st, x.ent, x.inc));
    const best = open[0];
    if (!best || best.d > cm(rules.exclusion_m!)) continue;
    const tied = open.filter((x) => x.d - best.d <= cm(marginM));
    if (tied.length < 2) continue;
    unsure.add(key);
    listAmbiguous(
      st,
      best.inc,
      tied.map((x) => x.ent.id),
    );
  }
  ex.sort(
    (a, b) =>
      a.d - b.d ||
      cmpStr(a.ent.id, b.ent.id) ||
      cmpStr(a.inc.f.external_id, b.inc.f.external_id) ||
      cmpStr(a.inc.f.source_namespace, b.inc.f.source_namespace),
  );
  const byKey = new Map<string, Decision>();
  for (const { ent, inc } of ex) {
    if (byKey.has(inc.key) || unsure.has(inc.key)) continue;
    if (blocked(st, ent, inc)) {
      recordCannotLink(st, inc, ent);
      continue;
    }
    claim(st, ent, inc);
    setAlias(st, inc, ent.id);
    byKey.set(inc.key, { inc, entity_id: ent.id, stage: "exclusion" });
    matched.add(inc.key);
  }

  // Curb-order 1:1 assignment within the accuracy gate, on the same road and side.
  // An explicit community add is only ever stopped by the 1.0 m exclusion, never swallowed by the wider gate.
  const rows = feats
    .filter((i) => !matched.has(i.key) && !unsure.has(i.key) && !i.f.explicit_add)
    .sort(
      (a, b) =>
        cmpStr(a.f.external_id, b.f.external_id) || cmpStr(a.f.source_namespace, b.f.source_namespace),
    );
  const cols = pool;
  const maxAcc = pool.reduce((m, c) => Math.max(m, c.e.accuracy_m ?? 0), 0);
  const colIdx = new Map(cols.map((c, i) => [c.id, i]));
  const cost: (number | null)[][] = rows.map(() => cols.map(() => null));
  const pairs: { r: number; c: number }[] = [];
  rows.forEach((inc, r) => {
    for (const ent of near(inc, rules.gate_m(inc.f.accuracy_m ?? 0, maxAcc))) {
      const c = colIdx.get(ent.id);
      if (c === undefined || !compatible(ent, inc, rules)) continue;
      const gate = cm(rules.gate_m(inc.f.accuracy_m ?? 0, ent.e.accuracy_m ?? 0));
      const d = distCm(inc.pt!, ent.pt!);
      if (d > gate) continue;
      if (blocked(st, ent, inc)) {
        recordCannotLink(st, inc, ent);
        continue;
      }
      let w = W_DIST * (d / 100);
      if (rules.weights) {
        if (inc.f.s_m != null && ent.e.s_m != null) w += W_S * Math.abs(inc.f.s_m - ent.e.s_m);
        if (inc.f.size != null && ent.e.size != null) w += W_SIZE * Math.abs(inc.f.size - ent.e.size);
      }
      cost[r]![c] = Math.round(w * 1000);
      pairs.push({ r, c });
    }
  });
  const margin = marginM * 1000;
  const ties = nearTies(
    pairs.map((p) => ({ ...p, cost: cost[p.r]![p.c]! })),
    margin,
  );
  rows.forEach((inc, r) => {
    const t = ties.get(r);
    if (!t) return;
    unsure.add(inc.key);
    listAmbiguous(
      st,
      inc,
      t.map((i) => cols[i]!.id),
    );
  });
  const live = pairs.filter((p) => !ties.has(p.r));
  const assigned = new Map<number, number>();
  for (const comp of components(live)) {
    const sub = comp.rows.map((r) => comp.cols.map((c) => cost[r]![c] ?? null));
    for (const a of minCostAssignment(sub)) assigned.set(comp.rows[a.row]!, comp.cols[a.col]!);
  }
  rows.forEach((inc, r) => {
    const c = assigned.get(r);
    if (c === undefined) return;
    const ent = cols[c]!;
    claim(st, ent, inc);
    setAlias(st, inc, ent.id);
    byKey.set(inc.key, { inc, entity_id: ent.id, stage: "bipartite" });
    matched.add(inc.key);
  });

  // What is left: zone existence authority decides whether it may start a new entity.
  for (const inc of feats) {
    const d = byKey.get(inc.key);
    if (d) {
      out.push(d);
      continue;
    }
    if (unsure.has(inc.key)) {
      out.push({ inc, entity_id: null, dropped: true });
      continue;
    }
    const refinerInRow =
      kind === "tree" && inc.f.in_row && inc.f.tree_authority === "refiner" && !inc.f.explicit_add;
    if (refinerInRow) {
      st.res.dropped.push({
        source_namespace: inc.f.source_namespace,
        external_id: inc.f.external_id,
        reason: "row_no_mint",
      });
      out.push({ inc, entity_id: null, dropped: true });
    } else out.push({ inc, entity_id: null, minted: mint(st, inc) });
  }
}

/** A standing tree (or other point) as the overlap rule sees it: metres in the working projection. */
export interface PointFact {
  id: string;
  x: number;
  y: number;
  /** How many distinct facts the town holds about it. */
  facts: number;
}

/**
 * No two drawn points stand within the exclusion distance of each other. Points are taken best first
 * (more facts, then the lower id); one that has a drawn point that close is suppressed by it, so of a
 * pair on one spot the one with more facts stays. Pure: the same points in any order give the same marks.
 */
export function suppressPointOverlaps(
  points: PointFact[],
  exclusion_m: number = TREE_EXCLUSION_M,
): { entity_id: string; by: string }[] {
  const ranked = points
    .map((p) => ({ ...p, pt: snapPoint(p) }))
    .sort((a, b) => b.facts - a.facts || cmpStr(a.id, b.id));
  const index = new GridIndex();
  const drawn = new Map<string, Pt>();
  const out: { entity_id: string; by: string }[] = [];
  for (const p of ranked) {
    const near = index
      .query(boxOf([p.pt]), cm(exclusion_m))
      .filter((id) => distCm(p.pt, drawn.get(id)!) <= cm(exclusion_m))
      .sort(cmpStr);
    if (near.length) out.push({ entity_id: p.id, by: near[0]! });
    else {
      drawn.set(p.id, p.pt);
      index.insert(p.id, boxOf([p.pt]));
    }
  }
  return out.sort((a, b) => cmpStr(a.entity_id, b.entity_id));
}

// ------------------------------------------------------------------- lines

function matchLines(st: State, feats: CInc[], out: Decision[]): void {
  for (const inc of feats) {
    const k = `${inc.f.class ?? ""}|${inc.f.coverage_area ?? ""}`;
    let auth = st.opts.linear_authority?.[k] ?? st.linearAuthority.get(k);
    if (!auth) {
      const owners = sortedEnts(
        st,
        (c) => c.e.kind === "linear" && `${c.e.class ?? ""}|${c.e.coverage_area ?? ""}` === k && !!c.e.origin,
      ).sort(
        (a, b) =>
          (b.e.precedence ?? 0) - (a.e.precedence ?? 0) ||
          cmpStr(a.e.origin!.source_namespace, b.e.origin!.source_namespace),
      );
      auth = owners[0]?.e.origin?.source_namespace ?? inc.f.source_namespace;
      st.linearAuthority.set(k, auth);
    }
    if (auth !== inc.f.source_namespace) {
      st.res.dropped.push({
        source_namespace: inc.f.source_namespace,
        external_id: inc.f.external_id,
        reason: "not_authoritative",
      });
      out.push({ inc, entity_id: null, dropped: true });
    } else out.push({ inc, entity_id: null, minted: mint(st, inc) });
  }
}

/** Match one pack's canonical features: Stage 1 aliases, then the Stage 2 rules for each kind. */
export function matchGroup(st: State, feats: CInc[]): Decision[] {
  const out: Decision[] = [];
  const rest = stageOne(st, feats, out);
  for (const kind of ["building", "tree", "furniture", "linear"] as const) {
    const of = rest.filter((c) => c.f.kind === kind);
    if (!of.length) continue;
    if (kind === "building") matchBuildings(st, of, out);
    else if (kind === "linear") matchLines(st, of, out);
    else matchPoints(st, of, kind, out);
  }
  // A feature that was refused one entity but matched another is not blocked: only the unmatched are.
  const placed = new Set(out.filter((d) => d.entity_id).map((d) => d.inc.key));
  for (const { inc, ent } of st.blocks.sort(
    (a, b) => cmpStr(a.inc.key, b.inc.key) || cmpStr(a.ent.id, b.ent.id),
  )) {
    if (placed.has(inc.key)) continue;
    if (
      !st.res.cannot_link.some(
        (c) => c.source_namespace === inc.f.source_namespace && c.external_id === inc.f.external_id,
      )
    )
      st.res.cannot_link.push({
        source_namespace: inc.f.source_namespace,
        external_id: inc.f.external_id,
        blocked_entity: ent.id,
      });
  }
  st.blocks = [];
  return out;
}
