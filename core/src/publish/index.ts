// Publish: for each published coverage area, select whole entities, assign each to the grid chunk
// holding its centroid, and write chunks and a release manifest as content-addressed blobs. Then
// flip the town's one mutable pointer. A release is immutable and records what it was built from.

import { createHash } from "node:crypto";
import {
  type BlobRef,
  type CameraSpec,
  type Chunk,
  type ChunkFeature,
  type ChunkIndex,
  chunkIdOfCm,
  emptyBox,
  type GroundNodes,
  growBox,
  LIVE_SEQ,
  type License,
  type MadeFrom,
  nodesOf,
  type PackManifest,
  packLook,
  projector,
  RELEASE_SCHEMA,
  type Redistribution,
  type ReleaseArea,
  type ReleaseLayer,
  ReleaseManifest,
  readModelClaim,
  SUPERCHUNK_M,
  sampleNodes,
  snapCm,
  superchunkIdOfChunkId,
  type Where,
} from "@opentown/contracts";
import { type AreaRow, cutArea, picksEntities, resolvedCandidates } from "../areas";
import { round7 } from "../compose/published";
import type { Sql } from "../db";
import { allocateSeq, claimOpen, envHighWaterSeq, geometryOpen } from "../db/intervals";
import { isStreetThing } from "../estimators/road-place";
import type { Tri } from "../estimators/wires";
import {
  type ArtifactKind,
  applyPrivacyFirewall,
  type EmittedBlob,
  LINEAGE_KINDS,
  loadPrivacyPolicy,
  loadRedactor,
  MASSING,
  recordArtifactEntities,
  runCanaryScan,
} from "../privacy";
import { townSettings } from "../resolve";
import { roofAboveEave } from "../resolve/currency";
import { type EntryProvenance, publicEntries } from "../resolve/entries";
import type { Store } from "../store";
import { effectiveTerms, standingSources, storedLicense, strictest, withheldOf } from "../terms";
import { assertTraceable } from "../trace";
import { splitChunkIndex } from "./area-index";
import { backdropInput, buildBackdrop } from "./backdrop";
import {
  type AddedRow,
  addedDefaults,
  addedGeometry,
  addedThings,
  applyThing,
  drawnLayersOf,
  dropWiresToGone,
  followMovedPoles,
  goneIds,
  insideRings,
  layerForAddedOrOwn,
  moveGeometry,
  readThingClaims,
  resolvedValues,
  type ThingClaims,
  turnLine,
  wireEndOf,
} from "./corrections";
import {
  addsUp,
  describeCount,
  type KindCount,
  reconcileKind,
  type SourceEntity,
  sourceEntities,
} from "./count-check";
import { endDropsOnModels, housesWithoutDrop } from "./drops";
import { roadsNearWalkEnds } from "./front-walk";
import { type BasePoint, cutGround, type GroundOut, packFolders, readPackGrids } from "./ground";
import { roughHeights } from "./grounding";
import { epochStartsOf } from "./history";
import { compactHomes, compactHouse } from "./homes";
import {
  assertNewerThanLive,
  assertPageCanRead,
  assertReadBack,
  finishPendingLive,
  type LivePage,
  liveKey,
  liveText,
  PublishRefused,
  packsProblems,
  purgeHiddenFiles,
  readLive,
  withdrawnText,
  writeTownList,
} from "./live";
import {
  CANOPY_SIDES,
  compilePyramid,
  JOIN_TOL_M,
  numericIds,
  type PyramidBlob,
  type PyramidFeature,
  type PyramidState,
  roughFileSize,
  roughKeys,
  simplifyLine,
} from "./lod";
import { lookOf } from "./look";
import { MADE_KEY, makeHouse, PLAN_KEY } from "./made";
import { blobUri, buildPyramidManifest, planPyramid, type WorldEventRow } from "./manifest";
import { isBuildingFinish, modelOnGround, modelTriangles } from "./model-tris";
import {
  landCellsOf,
  PAST_LINE_SIMPLIFY_M,
  pastLineRole,
  readPastLine,
  reconcilePastLine,
  trimNearOverlap,
} from "./past-line";
import { choosePoles } from "./poles";
import { confirmedDrops, confirmedDropsMessage, houseQuality } from "./quality";
import {
  backdropCodeHash,
  backdropKeyOf,
  loadRoughFiles,
  type RoughEntry,
  readBlob,
  readReuseIndex,
  roughCodeHash,
  roughEntryOf,
  writeReuseIndex,
} from "./reuse";
import type { GroundAt } from "./roads";
import {
  apronToPavementEdge,
  halfWidthOf,
  linesOf,
  type PublishedStreet,
  type RoadPair,
  STREET_STRETCH_M,
  streetQuality,
  streetReach,
  walkEnds,
} from "./street";
import { type Tileset, validateTileset } from "./tileset";

export interface PublishResult {
  seq: number;
  releaseId: string;
  manifestUrl: string;
  areas: { slug: string; entities: Record<string, number> }[];
  bytes: number;
  /** For each kind drawn: the source count, the published count and the reason for each gap. */
  countCheck: KindCount[];
  /** Every file of the release by its key in the store, sorted: a partial publish lists the same files a full one does. */
  files: string[];
  /** How many of those files this run sent to the store; a partial publish sends only the ones it did not hold. */
  written: number;
  /** The release number of an earlier run whose live file this run finished, when that run had not written it. */
  finishedSeq?: number;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

type Props = ChunkFeature["properties"];

const pick = (o: unknown, keep: (k: string) => boolean) =>
  Object.fromEntries(Object.entries((o as object) ?? {}).filter(([k]) => keep(k)));

/** The lead tuple of a by-entry key: a seen entry if any entry is seen, else the first. */
function leadOf(pe: Record<string, unknown>): unknown {
  const tuples = Object.values(pe) as unknown[][];
  return tuples.find((t) => t[0] === "seen") ?? tuples[0];
}

/** Keep only the chosen spans, and make the key's lead tuple describe what remains. */
export function trimSpans(props: Props, keep: ReadonlySet<string>): void {
  const spans = pick(props["wire.spans"], (k) => keep.has(k));
  const pe = props._pe?.["wire.spans"];
  const kept = pe ? pick(pe, (k) => keep.has(k)) : undefined;
  if (Object.keys(spans).length === 0) {
    // No span left: the pole carries no wire key at all, as if it had never been estimated.
    delete props["wire.spans"];
    delete props._p["wire.spans"];
    if (props._pe) {
      delete props._pe["wire.spans"];
      if (Object.keys(props._pe).length === 0) delete props._pe;
    }
    return;
  }
  props["wire.spans"] = spans;
  if (!kept) return;
  props._pe!["wire.spans"] = kept as never;
  const lead = leadOf(kept);
  if (lead) props._p["wire.spans"] = lead as never;
}

/** Add the spans another area kept for the same outside pole. */
function mergeSpans(into: Props, from: Props): void {
  into["wire.spans"] = { ...(into["wire.spans"] as object), ...(from["wire.spans"] as object) };
  const a = into._pe?.["wire.spans"];
  const b = from._pe?.["wire.spans"];
  if (!a && !b) return;
  const merged = { ...a, ...b };
  (into._pe ??= {})["wire.spans"] = merged as never;
  const lead = leadOf(merged);
  if (lead) into._p["wire.spans"] = lead as never;
}

/** Length of a line's cut in degrees: only to tell which of two cuts of one road is longer. */
function degreesLong(g: unknown): number {
  let n = 0;
  for (const ln of linesOf(g as Parameters<typeof linesOf>[0]))
    for (let i = 1; i < ln.length; i++)
      n += Math.hypot(ln[i]![0]! - ln[i - 1]![0]!, ln[i]![1]! - ln[i - 1]![1]!);
  return n;
}

function roundCoords(g: unknown): unknown {
  if (Array.isArray(g))
    return typeof g[0] === "number" ? g.map((n) => round7(n as number)) : g.map(roundCoords);
  return g;
}

/** A road with a stretch past the town line, its lines in lon/lat and the few values the pyramid reads. */
interface PastLineRoad {
  id: string;
  layer: string;
  lines: number[][][];
  props: Record<string, unknown>;
}

/** What a stretch past the town line reads of its road besides its width. */
const PAST_LINE_KEYS = ["road.bridge", "road.tunnel", "road.grade_separated"];

interface LayerRow {
  key: string;
  title: string;
  entity_kind: string;
  geometry_type: "point" | "line" | "polygon";
  render: ReleaseLayer["render"];
  inspect: ReleaseLayer["inspect"];
  pack_version_id: string;
}

interface SourceRow {
  /** The name facts carry for this source: its key, or `pack:key` where two packs share the key and differ in what may be published. */
  ref?: string;
  key: string;
  title: string;
  publisher: string;
  license: string;
  license_url: string | null;
  redistribution: string;
  attribution: string;
  url: string | null;
}

interface CardRow {
  id: string;
  key: string;
  title: string;
  publisher: string;
  url: string | null;
  attribution: string;
  license: string;
  license_url: string | null;
  license_name: string;
  license_attribution_required: boolean;
  license_share_alike: boolean;
  redistribution: Redistribution;
  licenses: License[] | null;
  card: { made_from?: MadeFrom[] } | null;
  current: boolean;
}

/** One credit per source key: two packs that read the same source (a public layer and a private copy of it) are credited once. */
export function attributionOf(sources: SourceRow[], forbidden: Set<string>) {
  const seen = new Set<string>();
  return sources
    .filter((s) => {
      const ref = s.ref ?? s.key;
      if (forbidden.has(ref) || seen.has(ref)) return false;
      seen.add(ref);
      return true;
    })
    .map((s) => ({
      key: s.ref ?? s.key,
      title: s.title,
      publisher: s.publisher,
      license: s.license,
      license_url: s.license_url,
      redistribution: s.redistribution,
      attribution: s.attribution,
      url: s.url,
    }));
}

/** A house model stands on its building: its origin is inside the outline's box or this near it, metres. */
const MODEL_REACH_M = 10;

/** Metres from a longitude and latitude to the box around a feature's geometry; 0 inside it. */
function metresToOutline(at: [number, number], geometry: unknown, P: ReturnType<typeof projector>): number {
  const [e, n] = P.toLocal(at[0], at[1], 0);
  const box = emptyBox();
  const visit = (c: unknown): void => {
    if (!Array.isArray(c)) return;
    if (typeof c[0] === "number") growBox(box, P.toLocal(c[0], c[1], 0));
    else c.forEach(visit);
  };
  visit((geometry as { coordinates?: unknown }).coordinates);
  const out = (k: 0 | 1, v: number) => Math.max(box.lo[k] - v, v - box.hi[k], 0);
  return Math.hypot(out(0, e), out(1, n));
}

/**
 * A merged piece of road (`parts.g`) turned to run the way its source line (`src.g`) does. The two directions are
 * compared by their bearings at the piece's middle, never by where its ends fall along the source: on a closed
 * loop a piece that wraps past the loop's first vertex has its quarter point near the end of the source and its
 * three-quarter point near the start, which would turn it backwards.
 */
const alongSource = (sql: Sql) => sql`(CASE WHEN cos(
    ST_Azimuth(ST_LineInterpolatePoint(parts.g, 0.499), ST_LineInterpolatePoint(parts.g, 0.501))
    - ST_Azimuth(
      ST_LineInterpolatePoint(src.g, GREATEST(ST_LineLocatePoint(src.g, ST_LineInterpolatePoint(parts.g, 0.5)) - 0.0001, 0)),
      ST_LineInterpolatePoint(src.g, LEAST(ST_LineLocatePoint(src.g, ST_LineInterpolatePoint(parts.g, 0.5)) + 0.0001, 1)))
  ) < 0 THEN ST_Reverse(parts.g) ELSE parts.g END)`;

export async function publishTown(
  sql: Sql,
  townId: string,
  store: Store,
  log?: (m: string) => void,
  /** `packDirs`: the folders the packs are installed from, where a pack's `data/ground` is read. */
  opts: {
    packDirs?: string[];
    /** `private`: a copy kept off the public site, which also carries the facts of sources a public release leaves out. */
    copy?: "public" | "private";
    /**
     * `partial`: send only the files the store does not hold yet. Every file is named by its content, so one that
     * is there cannot differ: the release lists exactly the files a full publish lists, and a change to one house
     * sends the few files that house is in.
     */
    partial?: boolean;
    /** The release's own id and time, for a run that must repeat byte for byte; each is made fresh when not given. */
    releaseId?: string;
    releasedAt?: Date;
    /** Which page version is live on the site; when given, a release that needs a newer page is refused. */
    livePage?: LivePage;
  } = {},
): Promise<PublishResult> {
  const [town] = await sql`SELECT * FROM towns WHERE id = ${townId}`;
  if (!town) throw new Error(`no town ${townId}`);
  if (town.origin_lon === null)
    throw new Error(`town ${townId} has no boundary yet: ingest its town pack first`);
  // A run that died after the database committed but before the live file was written is finished first.
  const finishedSeq =
    opts.copy === "private"
      ? null
      : await finishPendingLive(sql, townId, town.slug, store, { livePage: opts.livePage, log });
  const [run] = await sql`SELECT id FROM resolve_runs WHERE town_id = ${townId} AND finished_at IS NOT NULL
    ORDER BY finished_at DESC LIMIT 1`;
  if (!run) throw new Error(`town ${townId} has not been resolved`);
  await assertTraceable(sql, townId);
  const settings = await townSettings(sql, townId);
  const P = projector({ lon: town.origin_lon, lat: town.origin_lat, h_m: 0 });
  const chunkSize = Number(settings["publish.chunk_size_m"] ?? 200);
  const eye = Number(settings["walk.eye_height_m"] ?? 1.6);

  const versions = await sql<
    { id: string; name: string; version: string; precedence: number; manifest: PackManifest }[]
  >`
    SELECT v.id, p.name, v.version, tp.precedence, v.manifest FROM town_packs tp
    JOIN pack_versions v ON v.id = tp.active_version_id JOIN packs p ON p.id = tp.pack_id
    WHERE tp.town_id = ${townId} AND tp.enabled AND v.status <> 'revoked' ORDER BY tp.precedence DESC, p.name`;
  const versionIds = versions.map((v) => v.id);
  const manifestOf = new Map(versions.map((v) => [v.id, v.manifest]));
  const layers = await sql<LayerRow[]>`
    SELECT key, title, entity_kind, geometry_type, render, inspect, pack_version_id FROM layers
    WHERE pack_version_id IN ${sql(versionIds)} ORDER BY key`;
  // One drawn layer set per entity kind: when two packs both render a kind, only the pack with the
  // highest precedence draws it, so an entity is never published twice.
  const drawn = drawnLayersOf(layers, versionIds);
  // Interval claims stay open across a version bump with the source row of the version that wrote
  // them, so licences and credits are read from every standing version of the town's packs.
  const standing = await standingSources(sql, townId);
  const withheld = withheldOf(standing, opts.copy ?? "public");
  const cards = await sql<
    CardRow[]
  >`SELECT s.id, s.key, s.title, s.publisher, s.url, s.attribution, l.id AS license, l.url AS license_url,
      l.redistribution, l.name AS license_name, l.attribution_required AS license_attribution_required,
      l.share_alike AS license_share_alike, sv.manifest -> 'licenses' AS licenses,
      (SELECT x.value FROM jsonb_array_elements(sv.manifest -> 'sources') AS x WHERE x.value ->> 'key' = s.key LIMIT 1) AS card,
      (sv.id = stp.active_version_id OR EXISTS (
        SELECT 1 FROM claims c JOIN entities ce ON ce.id = c.entity_id AND ce.town_id = ${townId}
          WHERE c.source_id = s.id AND c.asserted_seq IS NOT NULL AND ${claimOpen(sql, "c")}
        UNION ALL SELECT 1 FROM geometry_claims g JOIN entities ge ON ge.id = g.entity_id AND ge.town_id = ${townId}
          WHERE g.source_id = s.id AND g.asserted_seq IS NOT NULL AND ${geometryOpen(sql, "g")}
      )) AS current
    FROM sources s JOIN licenses l ON l.id = s.license_id
    JOIN pack_versions sv ON sv.id = s.pack_version_id AND sv.status <> 'revoked'
    JOIN town_packs stp ON stp.town_id = ${townId} AND stp.pack_id = sv.pack_id AND stp.enabled
    ORDER BY s.key, (sv.id = stp.active_version_id) DESC, sv.installed_at DESC, s.pack_version_id`;
  // The terms that hold for a source are the strictest of its own license and those of what it was made from,
  // and every maker that must be credited is credited.
  const sources = cards.map((c) => {
    const t = effectiveTerms(
      c.licenses ?? [],
      { license: c.license, publisher: c.publisher, title: c.title, made_from: c.card?.made_from },
      storedLicense({
        id: c.license,
        name: c.license_name,
        url: c.license_url ?? undefined,
        attribution_required: c.license_attribution_required,
        share_alike: c.license_share_alike,
        redistribution: c.redistribution,
      }),
    );
    const others = t.credits.filter((x) => x.publisher !== c.publisher);
    // A source made from a stricter one is filed under that one's license and terms link, not its own looser one.
    const stricter = t.winner && t.winner.id !== c.license ? t.winner : undefined;
    return {
      ...c,
      ...(stricter ? { license: stricter.id, license_url: stricter.url ?? null } : {}),
      ref: withheld.refs.get(c.id) ?? c.key,
      redistribution: strictest(c.redistribution, t.redistribution),
      attribution: others.length
        ? `${c.attribution}; made from ${others.map((x) => `${x.title ?? ""} by ${x.publisher}`.trim()).join(", ")}`
        : c.attribution,
    };
  });
  const forbidden = withheld.refSet;
  const attrs = await sql<
    { key: string; label: string; value_type: string; unit: string | null; public: boolean }[]
  >`
    SELECT key, label, value_type, unit, public FROM attribute_defs ad
    -- A pack taken out (every version withdrawn) leaves none of its attributes in the files.
    WHERE EXISTS (SELECT 1 FROM pack_versions pv WHERE pv.pack_id = ad.defined_by_pack_id AND pv.status <> 'revoked')`;
  // The plan and description claims are read here too: makeHouse takes them out before anything is written.
  const publicKeys = new Set(attrs.filter((a) => a.public).map((a) => a.key));
  // What may not be published: read once, applied while choosing and again to every file before it is written.
  // A town with redactions needs the redaction key here, and stops with a clear message without it.
  const policy = await loadPrivacyPolicy(sql, townId);
  const redactor = await loadRedactor(sql, townId, {
    namespaces: [...new Set(sources.map((s) => s.key as string))],
  });

  const areaRows = await sql`SELECT * FROM coverage_areas WHERE town_id = ${townId} AND published
    AND pack_version_id IN ${sql(versionIds)} ORDER BY is_default DESC, slug`;
  if (!areaRows.length) throw new Error(`town ${townId} has no published coverage area`);
  /**
   * Whether a layer's roads belong past the town line (`clip_to_town: false`), and whether they are drawn nowhere else.
   * Only a release with an area that ends at the town line carries them: without one, every layer is drawn as before.
   */
  const hasTownLine = areaRows.some((a) => (a.selector as { edge?: string }).edge === "town_line");
  const pastRoleOf = (l: LayerRow) => (hasTownLine ? pastLineRole(l, manifestOf) : null);

  const chunks = new Map<string, Map<string, ChunkFeature[]>>();
  const areas: ReleaseArea[] = [];
  /** What each area publishes itself, by entity id: the background never draws it again. */
  const areaDrawn = new Map<string, Set<string>>();
  // The stretch zones of each area's home streets, by street id: the background leaves out what they draw.
  const areaZones = new Map<string, Map<string, string[]>>();
  const counts: PublishResult["areas"] = [];
  // Which area first made each grid cell's chunk. A later area keeps the files of an earlier one as they were:
  // what it adds to a cell the earlier area already holds goes to a chunk of its own, named `cell@slug`.
  const cellOwner = new Map<string, string>();
  const cellFor = (slug: string, base: string) => {
    const owner = cellOwner.get(base);
    if (owner === undefined) {
      cellOwner.set(base, slug);
      return base;
    }
    return owner === slug ? base : `${base}@${slug}`;
  };
  /** Each placed feature; a pole keeps whether it was placed from inside an area, so a later area can complete it. */
  const placed = new Map<
    string,
    {
      feature: ChunkFeature;
      inside: boolean;
      cid: string;
      /** The area that placed it first: a later area never changes what an earlier one published. */
      area: string;
      street?: (typeof drawnStreets)[number];
      /** The areas and zone polygons that cut this line, so a later area re-cuts it once from the whole road. */
      masks: { areas: string[]; zones: string[] };
    }
  >();
  /** Fuller copies of boundary poles a wider area placed in its own chunks, kept so wires are checked on them too. */
  const fullerPoles: { layer: string; feature: ChunkFeature }[] = [];
  /** Trees, poles and hydrants moved off the pavement, and those left out of the release (by layer and stable key). */
  const moved = new Set<string>();
  const leftOut = new Set<string>();
  // Buildings whose service drop a person removed: never counted as too far from a pole.
  const removedDrops = new Set<string>();
  /** What a pack's `thing.*` claims could not do, each naming its key: listed in the release, never dropped quietly. */
  const thingProblems: string[] = [];
  /** Poles a pack says are not there, as a wire end names them. */
  const gonePoles = new Set<string>();
  /** Poles a pack moved: the offset by pole id, and by the way a wire end names the pole. */
  const movedPoles = new Map<string, [number, number]>();
  const movedPoleEnds = new Map<string, [number, number]>();
  const polesChecked = new Set<string>();
  // A building's key by its entity id, to find the wires that serve it.
  const buildingKeyOf = new Map<string, string>();
  /** One entry per building the release draws: its published house value, or undefined. */
  const drawnBuildings: unknown[] = [];
  const drawnNames: string[] = [];
  /** The ends of the front walks of every building the release draws, in lon/lat, by building. */
  const walkEndsOf = new Map<string, [number, number][]>();
  /** The streets the release draws, to see which walk has none. */
  const drawnStreets: {
    props: Record<string, unknown>;
    geom: { type: string; coordinates?: unknown; geometries?: unknown[] };
  }[] = [];

  for (const a of areaRows) {
    const sel = a.selector as { layer: string; where: Where; buffer_m: number; edge?: string };
    const selLayer = layers.find((l) => l.key === sel.layer);
    if (!selLayer) throw new Error(`area ${a.slug} selects from unknown layer ${sel.layer}`);
    // Attribute conditions are evaluated in code against resolved values, the same function ingest uses.
    const geo = await cutArea(
      sql,
      a as unknown as AreaRow,
      picksEntities(sel) ? await resolvedCandidates(sql, townId, selLayer.entity_kind) : [],
    );
    // The start is a public place the pack names. Without one the walk would open on the longest street, which a town-wide area must never do.
    if (sel.edge === "town_line" && !a.start_camera)
      throw new Error(`area ${a.slug}: a town-line area needs a start_camera from its pack`);
    if (!geo) throw new Error(`area ${a.slug}: its selector matches nothing`);
    const areaIds = new Set<string>();
    const drawnHere = new Set<string>();
    areaDrawn.set(a.slug as string, drawnHere);
    const zonesHere = new Map<string, string[]>();
    areaZones.set(a.slug as string, zonesHere);
    const perLayer: Record<string, number> = {};
    // Buildings this area publishes, so poles just outside it can keep the wires that serve them.
    const areaBuildings = new Set<string>();
    // Walk ends of this area's published buildings: the streets they lead to are published with them.
    const areaWalkEnds: [number, number][] = [];
    // Streets go after the buildings, pole layers last: which streets and poles are published depends on the buildings.
    const rank = (l: LayerRow) => (l.render?.recipe === "pole" ? 2 : l.render?.recipe === "ribbon" ? 1 : 0);
    const order = [...drawn].sort((x, y) => rank(x) - rank(y));
    for (const l of order) {
      // A layer drawn only past the town line is never cut into a chunk: no walk, wire or street attaches to it.
      if (pastRoleOf(l) === "only") continue;
      const isPole = l.render?.recipe === "pole";
      // A published home's own street is published too: the stretch its front walk ends at, with the
      // rest of the road where the area already has it. Other roads are cut at the area's edge.
      const zoneIds: string[] = [];
      const zoneGeoms: string[] = [];
      if (l.render?.recipe === "ribbon" && l.geometry_type === "line" && areaWalkEnds.length) {
        const near = await roadsNearWalkEnds(sql, townId, l.entity_kind, areaWalkEnds, STREET_STRETCH_M);
        for (const n of near) {
          zoneIds.push(n.id);
          zoneGeoms.push(n.zone);
          zonesHere.set(n.id, [...(zonesHere.get(n.id) ?? []), n.zone]);
        }
      }
      // Whole polygons and points, by a point on their surface; lines are cut at the area edge,
      // so a walk ends where the published area ends.
      const found = await sql<
        {
          id: string;
          stable_key: string;
          suppressed_by: string | null;
          geom: string;
          flags: unknown;
          method: string;
          confidence: string;
          source_key: string | null;
          inside: boolean;
          suppressed: boolean;
        }[]
      >`
        SELECT e.id, e.stable_key, e.suppressed_by::text AS suppressed_by, e.suppressed_by IS NOT NULL AS suppressed, rg.flags, rg.method, rg.confidence, rg.source_key,
          -- GEOS 3.9.0 can return an empty line for a road wholly inside the shape: such a road stands whole.
          ST_AsGeoJSON(CASE WHEN ${l.geometry_type} = 'line'
            THEN CASE WHEN ST_CoveredBy(rg.geom, ca.area) THEN rg.geom ELSE ST_Intersection(rg.geom, ca.area) END
            ELSE rg.geom END) AS geom,
          (CASE WHEN ${l.geometry_type} = 'line' THEN ST_Intersects(rg.geom, ca.area)
            ELSE ST_Within(ST_PointOnSurface(rg.geom), ca.area) END) AS inside
        FROM resolved_geometry rg
        JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind = ${l.entity_kind}
        JOIN coverage_areas ca ON ca.id = ${a.id}
        WHERE CASE WHEN ${l.geometry_type} = 'line' THEN ST_Intersects(rg.geom, ca.area)
          ELSE ST_Within(ST_PointOnSurface(rg.geom), ca.area) END
          OR e.id::text = ANY(${zoneIds}::text[])
          OR (${isPole} AND EXISTS (
            SELECT 1 FROM resolved w, jsonb_object_keys(w.value || COALESCE(w.entries, '{}'::jsonb)) k
            WHERE w.entity_id = e.id AND w.key = 'wire.spans' AND jsonb_typeof(w.value) = 'object'
              AND k LIKE 'building:%'
              AND substring(k from '^building:(.*):[^:]*$') = ANY(${[...areaBuildings]}::text[])))
        ORDER BY e.stable_key`;
      // A record joined to another is not drawn, unless a pack placed it by hand: a spoken place is left alone.
      const joined = found.filter((r) => r.suppressed && !policy.hidden.has(r.id));
      const handLeads = new Map<string, Map<string, [string, string, string | null]>>();
      const placedByHand = new Set<string>();
      if (joined.length) {
        const said = await resolvedValues(
          sql,
          joined.map((r) => r.id),
          ["thing.offset_m"],
          handLeads,
        );
        // A word from a source that may not be redistributed is never heard, here or in the list.
        for (const id of said.keys()) {
          const from = handLeads.get(id)?.get("thing.offset_m")?.[2];
          if (!(from && forbidden.has(from))) placedByHand.add(id);
        }
      }
      const rows = found.filter((r) => !policy.hidden.has(r.id) && (!r.suppressed || placedByHand.has(r.id)));
      perLayer[l.key] = rows.length;
      if (found.length !== rows.length)
        log?.(
          `area ${a.slug}: ${l.key} ${found.length - rows.length} of ${found.length} found are joined or hidden`,
        );
      if (!rows.length) continue;
      // A home's street: the line cut to the area, plus the stretch each walk end asks for, in one geometry.
      const stretched = new Map<string, string>();
      if (zoneIds.length) {
        // Parts keep the street's digitized direction: the sidewalk sides are drawn from it.
        const more = await sql<{ id: string; geom: string }[]>`
          SELECT e.id::text AS id, ST_AsGeoJSON(ST_Collect(oriented.g)) AS geom
          FROM (SELECT t.id, ST_Union(ST_SetSRID(ST_GeomFromGeoJSON(t.g), 4326)) AS z
            FROM unnest(${zoneIds}::text[], ${zoneGeoms}::text[]) AS t(id, g) GROUP BY t.id) zn
          JOIN entities e ON e.id::text = zn.id
          JOIN resolved_geometry rg ON rg.entity_id = e.id
          JOIN coverage_areas ca ON ca.id = ${a.id}
          -- GEOS 3.9.0 can return an empty line for a road wholly inside the shape.
          CROSS JOIN LATERAL (SELECT ST_Union(ca.area, zn.z) AS g) reach
          CROSS JOIN LATERAL (SELECT (ST_Dump(ST_LineMerge(ST_CollectionExtract(
            CASE WHEN ST_CoveredBy(rg.geom, reach.g) THEN rg.geom ELSE ST_Intersection(rg.geom, reach.g) END, 2)))).geom AS g) parts
          CROSS JOIN LATERAL (SELECT d.geom AS g FROM ST_Dump(ST_CollectionExtract(rg.geom, 2)) d
            ORDER BY ST_Distance(d.geom, parts.g) LIMIT 1) src
          CROSS JOIN LATERAL (SELECT ${alongSource(sql)} AS g) oriented
          GROUP BY e.id`;
        for (const m of more) if (m.geom) stretched.set(m.id, m.geom);
      }
      const ids = rows.map((r) => r.id);
      const vals: {
        entity_id: string;
        key: string;
        value: unknown;
        method: string;
        confidence: string;
        source_key: string | null;
        seen_on: string | null;
        entries: Record<string, EntryProvenance> | null;
        flags: Record<string, unknown> | null;
      }[] = [];
      const capped = policy.capped;
      // Chunked: a town can hold more wired poles than one statement can bind.
      for (let i = 0; i < ids.length; i += 5000) {
        const part = ids.slice(i, i + 5000);
        vals.push(
          ...(await sql<(typeof vals)[number][]>`
            SELECT r.entity_id, r.key, r.value, r.method, r.confidence, r.source_key, r.entries, r.flags,
              CASE WHEN r.method = 'seen' THEN to_char(c.as_of, 'YYYY-MM-DD') END AS seen_on
            FROM resolved r JOIN claims c ON c.id = r.claim_id WHERE r.entity_id IN ${sql(part)} ORDER BY r.key`),
        );
      }
      const byEntity = new Map<string, (typeof vals)[number][]>();
      for (const v of vals) {
        const list = byEntity.get(v.entity_id) ?? [];
        list.push(v);
        byEntity.set(v.entity_id, list);
      }
      // A thing a pack says is not there is left out whole; so is the survivor of records joined to one that is.
      // A building is marked gone by its own key only.
      const isBuilding = l.render?.recipe === "building";
      const presence = new Map<string, Map<string, unknown>>();
      const heard = (from: string | null | undefined) => !(from && forbidden.has(from));
      for (const v of vals)
        if (v.key === "thing.present" && heard(v.source_key))
          presence.set(v.entity_id, new Map([[v.key, v.value]]));
      const joinedTo = new Map(found.filter((r) => r.suppressed_by).map((r) => [r.id, r.suppressed_by!]));
      if (joinedTo.size) {
        const dupLeads = new Map<string, Map<string, [string, string, string | null]>>();
        const dups = await resolvedValues(sql, [...joinedTo.keys()], ["thing.present"], dupLeads);
        for (const [id, m] of dups)
          if (heard(dupLeads.get(id)?.get("thing.present")?.[2])) presence.set(id, m);
      }
      const goneHere = isBuilding ? new Set<string>() : goneIds(presence, joinedTo);
      if (isPole) {
        for (const r of found) if (goneHere.has(r.id)) gonePoles.add(wireEndOf(l.entity_kind, r.stable_key));
        // A pole outside the published areas is not in `found`, but a span of a published pole may end at it.
        if (!polesChecked.has(l.entity_kind)) {
          polesChecked.add(l.entity_kind);
          // A pole the release never hears of (hidden, or said by a source that may not be redistributed) counts for nothing here.
          const off = await sql<{ id: string; stable_key: string; source_key: string | null }[]>`
            SELECT e.id::text AS id, e.stable_key, r.source_key FROM entities e
            JOIN resolved r ON r.entity_id = e.id AND r.key = 'thing.present' AND r.value = 'false'::jsonb
            WHERE e.town_id = ${townId} AND e.kind = ${l.entity_kind}`;
          for (const o of off)
            if (!policy.hidden.has(o.id) && heard(o.source_key))
              gonePoles.add(wireEndOf(l.entity_kind, o.stable_key));
          // Likewise a pole a pack moved: a wire that ends at it follows it.
          const shifted = await sql<
            { id: string; stable_key: string; source_key: string | null; value: unknown }[]
          >`
            SELECT e.id::text AS id, e.stable_key, r.source_key, r.value FROM entities e
            JOIN resolved r ON r.entity_id = e.id AND r.key = 'thing.offset_m'
            WHERE e.town_id = ${townId} AND e.kind = ${l.entity_kind}`;
          for (const o of shifted) {
            if (policy.hidden.has(o.id) || !heard(o.source_key)) continue;
            const read = readThingClaims([{ key: "thing.offset_m", value: o.value }], o.stable_key);
            if (read.claims.offset)
              movedPoleEnds.set(wireEndOf(l.entity_kind, o.stable_key), read.claims.offset);
          }
        }
      }
      // Poles: inside the area as ever; outside it only when a wire serves a building published here,
      // and then only the spans to published things.
      let poleSpans: Map<string, Set<string>> | null = null;
      if (isPole) {
        for (const v of vals)
          if (v.key === "wire.spans" && v.entries)
            for (const [k, e] of Object.entries(v.entries)) {
              const b = /^building:(.*):service_drop$/.exec(k)?.[1];
              if (b !== undefined && (e as { removed?: boolean }).removed) removedDrops.add(b);
            }
        // A pole whose geometry may not be redistributed is never published, so it is never a candidate.
        // A pole left out of the road's pavement is never a candidate: no wire or drop is strung to it.
        const cands = rows
          .filter((r) => !(r.source_key && forbidden.has(r.source_key)))
          .filter((r) => !(r.flags as Record<string, unknown> | null)?.left_out)
          .filter((r) => !goneHere.has(r.id))
          .map((r) => {
            const v = (byEntity.get(r.id) ?? []).find((x) => x.key === "wire.spans");
            const ok =
              v &&
              publicKeys.has("wire.spans") &&
              !capped.has(r.id) &&
              !(!v.entries && v.source_key && forbidden.has(v.source_key));
            const spans = ok
              ? v.entries
                ? publicEntries(v.value, v.entries, forbidden).value
                : v.value
              : null;
            return {
              id: r.id,
              stableKey: r.stable_key,
              inside: r.inside,
              spans: spans && typeof spans === "object" ? (spans as Record<string, unknown>) : {},
            };
          });
        poleSpans = new Map(
          [...choosePoles(cands, areaBuildings, l.entity_kind)].map(([id, keys]) => [id, new Set(keys)]),
        );
        perLayer[l.key] = poleSpans.size;
      }
      for (const r of rows) {
        if (goneHere.has(r.id)) continue;
        // A tree, pole or hydrant that stood too far into the pavement to move is left out, and listed.
        // A source that may not be redistributed leaks nothing, and a thing outside the area is not counted.
        const rflags = (r.flags ?? {}) as Record<string, unknown>;
        if (rflags.left_out && !(r.source_key && forbidden.has(r.source_key))) {
          if (!isPole || r.inside) leftOut.add(`${l.key}:${r.stable_key}`);
          continue;
        }
        if (poleSpans && !poleSpans.has(r.id)) continue;
        // A house someone has seen is gone: the town's outline stays in the database, not on the map.
        if ((byEntity.get(r.id) ?? []).some((v) => v.key === "building.standing" && v.value === false))
          continue;
        // An outline from a source whose licence forbids redistribution is never published.
        if (r.source_key && forbidden.has(r.source_key)) {
          log?.(`area ${a.slug}: ${l.key} ${r.stable_key} left out: its source may not be redistributed`);
          continue;
        }
        // The stretch only ever adds to the road cut to the area: if it leaves no line, the cut stands.
        let geom = JSON.parse(stretched.get(r.id) ?? r.geom);
        if (stretched.has(r.id) && !linesOf(geom ?? { type: "" }).some((ln) => ln.length >= 2))
          geom = JSON.parse(r.geom);
        if (!geom || (geom.type === "GeometryCollection" && !geom.geometries?.length)) {
          log?.(`area ${a.slug}: ${l.key} ${r.stable_key} left out: nothing of it inside the area`);
          continue;
        }
        if (l.geometry_type === "line") {
          // A line cut to the area keeps its lines only; a touch at one point leaves nothing to publish.
          const lines = linesOf(geom).filter((ln) => ln.length >= 2);
          if (!lines.length) {
            log?.(`area ${a.slug}: ${l.key} ${r.stable_key} left out: it meets the area at a point only`);
            continue;
          }
          if (geom.type !== "LineString" && geom.type !== "MultiLineString")
            geom = { type: "MultiLineString", coordinates: lines };
        }
        // What cut this road in this area: the area, and the zones asked for by walk ends.
        const masks = {
          areas: [a.id as string],
          zones: zoneGeoms.filter((_, i) => zoneIds[i] === r.id),
        };
        const props: ChunkFeature["properties"] = { _id: r.id, _kind: l.entity_kind, _p: {} };
        // A fact a newer, weaker one disagrees with (or that predates the house) is said, with the newer value.
        const doubts: Record<string, { why: unknown; newer_value?: unknown; built_year?: unknown }> = {};
        for (const v of byEntity.get(r.id) ?? []) {
          if (!publicKeys.has(v.key) || (!v.entries && v.source_key && forbidden.has(v.source_key))) continue;
          if (
            capped.has(r.id) &&
            (!MASSING.test(v.key) ||
              v.method === "estimated" ||
              v.method === "observed_photo" ||
              v.method === "seen")
          )
            continue;
          let lead: [string, string, string | null, ...string[]] = v.seen_on
            ? [v.method, v.confidence, v.source_key, v.seen_on]
            : [v.method, v.confidence, v.source_key];
          if (v.entries) {
            // A by-entry value: each entry carries its own provenance and its own licence check.
            const pub = publicEntries(v.value, v.entries, forbidden);
            const first = Object.values(pub.p)[0];
            if (!first) continue;
            props[v.key] = pub.value;
            (props._pe ??= {})[v.key] = pub.p;
            // The key's own tuple never names a source that may not be redistributed.
            if (v.source_key && forbidden.has(v.source_key)) lead = first;
          } else props[v.key] = v.value;
          props._p[v.key] = lead as never;
          if (v.flags?.currency === "possibly_outdated") {
            const src = v.flags.newer_source as string | null | undefined;
            const hidden = !!src && forbidden.has(src);
            doubts[v.key] = {
              why: v.flags.why,
              ...("newer_value" in v.flags && !hidden ? { newer_value: v.flags.newer_value } : {}),
              ...("built_year" in v.flags ? { built_year: v.flags.built_year } : {}),
            };
          }
        }
        // A roof below its eave is never published: the top is raised to the eave, as an estimate.
        const eaveM = props["height.eave_elevation_m"];
        const topM = props["height.top_elevation_m"];
        // A capped house skips its estimated top above, so a missing top beside an eave is raised the same way.
        if (
          !roofAboveEave(typeof eaveM === "number" ? eaveM : null, typeof topM === "number" ? topM : null) ||
          (capped.has(r.id) && typeof eaveM === "number" && topM === undefined)
        ) {
          props["height.top_elevation_m"] = eaveM;
          props._p["height.top_elevation_m"] = ["estimated", "low", null];
          delete doubts["height.top_elevation_m"];
        }
        if (props.homes !== undefined) props.homes = compactHomes(props.homes);
        // The quality report counts the building's whole house, not the shortened value the chunk carries.
        const wholeHouse = props.house;
        if (props.house !== undefined) props.house = compactHouse(props.house);
        // What a pack says about this one thing: where it stands, which way, and what it looks like.
        let spoken: ThingClaims | undefined;
        const thingValues = (byEntity.get(r.id) ?? []).filter(
          (v) => v.key.startsWith("thing.") && !(v.source_key && forbidden.has(v.source_key)),
        );
        if (thingValues.length) {
          const ref = `${l.key} ${r.stable_key}`;
          const read = readThingClaims(thingValues, ref);
          if (!isBuilding) thingProblems.push(...read.problems);
          if (isBuilding)
            thingProblems.push(
              ...thingValues.map(
                (v) => `${v.key} on ${ref}: a building is changed by its own keys, never by a thing claim`,
              ),
            );
          else {
            const leads = new Map(
              thingValues.map((v) => [
                v.key,
                v.seen_on
                  ? [v.method, v.confidence, v.source_key, v.seen_on]
                  : [v.method, v.confidence, v.source_key],
              ]),
            );
            const done = applyThing({
              geometry: geom,
              props,
              spec: l.render!,
              claims: read.claims,
              P,
              ref,
              lead: (k) => leads.get(k),
            });
            geom = done.geometry;
            spoken = read.claims;
            thingProblems.push(...done.problems);
            if (isPole && read.claims.offset) {
              movedPoles.set(r.id, read.claims.offset);
              movedPoleEnds.set(wireEndOf(l.entity_kind, r.stable_key), read.claims.offset);
            }
          }
        }
        const flags: Record<string, unknown> = { ...((r.flags as object) ?? {}) };
        // A newer competing outline is for `opentown flagged`, not for the map.
        delete flags.newer_outline;
        if (Object.keys(doubts).length) flags.doubts = doubts;
        // An outline older than the house may show the one before it: drawn as an estimate, never measured.
        props._p._geometry =
          flags.currency === "possibly_outdated"
            ? ["estimated", "low", r.source_key]
            : [r.method as never, r.confidence as never, r.source_key];
        if (poleSpans) {
          // Keep only the spans chosen above: outside the area, and a drop to a house this area does not draw.
          const keep = poleSpans.get(r.id)!;
          const have = Object.keys((props["wire.spans"] as object | undefined) ?? {});
          if (!r.inside || have.some((k) => !keep.has(k))) trimSpans(props, keep);
        }
        if (capped.has(r.id)) flags.detail_cap = true;
        if (Object.keys(flags).length) props._f = flags;
        if (flags.moved_from) moved.add(`${l.key}\u0000${r.id}`);
        // The recorded line of a placed road is kept in the database for the finished houses' aprons; the tap says only that it is an estimate.
        if (flags.road_place)
          flags.road_place = { source: (flags.road_place as { source?: unknown }).source };
        const feature: ChunkFeature = {
          type: "Feature",
          geometry: { ...geom, coordinates: roundCoords(geom.coordinates) },
          properties: props,
        };
        drawnHere.add(r.id);
        if (l.render?.recipe === "building") {
          areaBuildings.add(r.stable_key);
          buildingKeyOf.set(r.id, r.stable_key);
          areaWalkEnds.push(...walkEnds(props));
        }
        // Each entity lands in exactly one chunk, even when two areas overlap.
        const placeKey = `${l.key}\u0000${r.id}`;
        const prev = placed.get(placeKey);
        const cid = prev ? prev.cid : cellFor(a.slug as string, chunkOf(geom, P, chunkSize));
        areaIds.add(cid);
        if (prev && prev.area !== a.slug) {
          // Placed by an earlier area: its feature and its chunk stay untouched. This area's own cut of a road
          // that reaches further goes to a chunk of this area; the tile pyramid joins the two by entity.
          if (isPole) {
            // A pole an earlier area kept with only some of its spans: this area's fuller pole goes to a
            // chunk of this area, so the houses and poles it serves outside the earlier area keep their wires.
            const spanKeys = (f: ChunkFeature) =>
              Object.keys((f.properties["wire.spans"] as object | undefined) ?? {}).length;
            if (spanKeys(feature) > spanKeys(prev.feature)) {
              const extra = cellFor(a.slug as string, chunkOf(geom, P, chunkSize));
              areaIds.add(extra);
              let c = chunks.get(extra);
              if (!c) chunks.set(extra, (c = new Map()));
              let list = c.get(l.key);
              if (!list) c.set(l.key, (list = []));
              list.push(feature);
              fullerPoles.push({ layer: l.key, feature });
            }
          }
          if (l.geometry_type === "line") {
            const have = new Set(
              linesOf(prev.feature.geometry as Parameters<typeof linesOf>[0]).map((ln) => JSON.stringify(ln)),
            );
            const more = linesOf(feature.geometry as Parameters<typeof linesOf>[0]).some(
              (ln) => !have.has(JSON.stringify(ln)),
            );
            if (more) {
              const extra = cellFor(a.slug as string, chunkOf(geom, P, chunkSize));
              areaIds.add(extra);
              let c = chunks.get(extra);
              if (!c) chunks.set(extra, (c = new Map()));
              let list = c.get(l.key);
              if (!list) c.set(l.key, (list = []));
              list.push(feature);
              // The quality checks see the longer cut of the road, not only the stub the first area drew.
              if (prev.street && degreesLong(geom) > degreesLong(prev.street.geom))
                prev.street.geom = geom as typeof prev.street.geom;
            }
          }
          continue;
        }
        if (prev) {
          // A street seen first as an outside stretch keeps the lines a later area adds to it.
          if (l.geometry_type === "line") {
            const have = linesOf(prev.feature.geometry as Parameters<typeof linesOf>[0]);
            const seen = new Set(have.map((ln) => JSON.stringify(ln)));
            const add = linesOf(feature.geometry as Parameters<typeof linesOf>[0]).filter(
              (ln) => !seen.has(JSON.stringify(ln)),
            );
            prev.masks.areas.push(a.id as string);
            prev.masks.zones.push(...masks.zones);
            if (add.length) {
              // Stretches of one road from two areas may overlap: cut the road once to the union of every
              // area and zone that reached it (never union already-cut copies), then merge and orient it.
              const [m] = await sql<{ geom: string | null }[]>`
                SELECT ST_AsGeoJSON(ST_Collect(oriented.g)) AS geom
                FROM resolved_geometry rg
                CROSS JOIN LATERAL (SELECT ST_Union(q.m) AS m FROM (
                  SELECT ca.area AS m FROM coverage_areas ca WHERE ca.id::text = ANY(${prev.masks.areas}::text[])
                  UNION ALL
                  SELECT ST_SetSRID(ST_GeomFromGeoJSON(z), 4326) FROM unnest(${prev.masks.zones}::text[]) AS z) q) mask
                CROSS JOIN LATERAL (SELECT (ST_Dump(ST_LineMerge(ST_CollectionExtract(
                  CASE WHEN ST_CoveredBy(rg.geom, mask.m) THEN rg.geom ELSE ST_Intersection(rg.geom, mask.m) END, 2)))).geom AS g) parts
                CROSS JOIN LATERAL (SELECT d.geom AS g FROM ST_Dump(ST_CollectionExtract(rg.geom, 2)) d
                  ORDER BY ST_Distance(d.geom, parts.g) LIMIT 1) src
                CROSS JOIN LATERAL (SELECT ${alongSource(sql)} AS g) oriented
                WHERE rg.entity_id = ${r.id}`;
              const merged = m?.geom ? linesOf(JSON.parse(m.geom)).filter((ln) => ln.length >= 2) : [];
              const all = merged.length
                ? merged.map((ln) => ln.map(([x, y]) => [round7(x!), round7(y!)]))
                : [...have, ...add];
              prev.feature.geometry = {
                type: "MultiLineString",
                coordinates: all,
              } as ChunkFeature["geometry"];
              // The merge reads the recorded line again: what a pack said about it is applied again.
              if (merged.length && spoken?.bearing_deg !== undefined)
                prev.feature.geometry = turnLine(prev.feature.geometry, spoken.bearing_deg, P);
              if (merged.length && spoken?.offset)
                prev.feature.geometry = moveGeometry(prev.feature.geometry, spoken.offset, P);
              if (prev.street) prev.street.geom = prev.feature.geometry as typeof prev.street.geom;
            }
          }
          // A pole seen first from outside one area may stand inside, or serve more, in a later one.
          if (isPole && !prev.inside) {
            if (r.inside) {
              prev.feature.properties = props;
              prev.inside = true;
            } else mergeSpans(prev.feature.properties, props);
          }
          continue;
        }
        const street = l.render?.recipe === "ribbon" ? { props, geom } : undefined;
        placed.set(placeKey, { feature, inside: r.inside, cid, area: a.slug as string, street, masks });
        if (l.render?.recipe === "building") {
          drawnBuildings.push(wholeHouse);
          drawnNames.push(r.stable_key);
          walkEndsOf.set(r.id, walkEnds(props));
        }
        if (street) drawnStreets.push(street);
        let c = chunks.get(cid);
        if (!c) chunks.set(cid, (c = new Map()));
        let list = c.get(l.key);
        if (!list) c.set(l.key, (list = []));
        list.push(feature);
      }
    }
    counts.push({ slug: a.slug, entities: perLayer });
    const outline = JSON.parse(geo.area);
    const polys = outline.type === "MultiPolygon" ? outline.coordinates : [outline.coordinates];
    areas.push({
      slug: a.slug,
      title: a.title,
      bounds: [geo.w, geo.s, geo.e, geo.n],
      outline: polys.map((p: number[][][]) =>
        p[0]!.map(([x, y]) => [round7(x!), round7(y!)] as [number, number]),
      ),
      start_camera:
        (a.start_camera as CameraSpec) ?? (await startCamera(sql, townId, geo.chosen, drawn, a.id, P, eye)),
      chunks: [...areaIds].sort(),
      default: a.is_default,
      listed: a.listed,
    });
    log?.(`area ${a.slug}: ${JSON.stringify(perLayer)}`);
  }
  if (!areas.some((a) => a.default)) areas[0]!.default = true;

  // The things a pack puts in: each stands where its claim says, in the area that holds the place. A claim a
  // newer version left out is not resolved any more, so the thing is not found and is not drawn.
  const addedRows: AddedRow[] = await addedThings(sql, townId, versionIds);
  for (const a of addedRows) {
    const ref = `thing ${a.stable_key}`;
    thingProblems.push(...a.problems);
    if (!a.added || policy.hidden.has(a.id)) continue;
    const values = [...a.values].map(([key, value]) => ({ key, value }));
    const read = readThingClaims(values, ref);
    if (read.claims.present === false) continue;
    const layer = layerForAddedOrOwn(a.added.kind, drawn);
    if (!layer) {
      thingProblems.push(`thing.added on ${ref}: no layer of this town draws a ${a.added.kind}`);
      continue;
    }
    const lead = a.leads.get("thing.added")!;
    if (lead[2] && forbidden.has(lead[2])) continue;
    // A kind the town's packs have no layer for is drawn by its own kit, in a layer made when one is put in.
    if (!drawn.some((d) => d.key === layer.key)) drawn.push({ ...layer, pack_version_id: "" } as LayerRow);
    const props: ChunkFeature["properties"] = { _id: a.id, _kind: layer.entity_kind, _p: {} };
    for (const [k, v] of Object.entries(addedDefaults(a.added.kind))) {
      props[k] = v;
      props._p[k] = lead as never;
    }
    props._p._geometry = lead as never;
    const leadOf = (k: string) => a.leads.get(k);
    const done = applyThing({
      geometry: addedGeometry(a.added),
      props,
      spec: layer.render!,
      claims: read.claims,
      P,
      ref,
      lead: leadOf,
    });
    thingProblems.push(...done.problems);
    const geom = done.geometry as ChunkFeature["geometry"];
    const feature: ChunkFeature = { type: "Feature", geometry: geom, properties: props };
    const first = (a.added.at ?? a.added.line![0]!) as [number, number];
    const here = areas.find((x) => insideRings(first, x.outline)) ?? areas.find((x) => x.default)!;
    const cid = cellFor(here.slug, chunkOf(geom, P, chunkSize));
    if (!here.chunks.includes(cid)) here.chunks = [...here.chunks, cid].sort();
    areaDrawn.get(here.slug)?.add(a.id);
    placed.set(`${layer.key}\u0000${a.id}`, {
      feature,
      inside: true,
      cid,
      area: here.slug,
      masks: { areas: [], zones: [] },
    });
    let c = chunks.get(cid);
    if (!c) chunks.set(cid, (c = new Map()));
    let list = c.get(layer.key);
    if (!list) c.set(layer.key, (list = []));
    list.push(feature);
  }
  // No wire hangs from a pole that is gone.
  for (const l of drawn) {
    if (l.render?.recipe !== "pole") continue;
    const own = [...placed].filter(([k]) => k.startsWith(`${l.key}\u0000`)).map(([, p]) => p.feature);
    for (const f of fullerPoles) if (f.layer === l.key) own.push(f.feature);
    dropWiresToGone(own, gonePoles, l.entity_kind);
    followMovedPoles(own, movedPoles, movedPoleEnds, P);
  }
  for (const problem of thingProblems) log?.(`thing claim not drawn: ${problem}`);
  // Roads past the town line: the part of each road of a far layer that lies past the edge of an area that ends at the
  // town line, over the land the release publishes. Read once for the release, never cut into a chunk.
  const pastLine = new Map<string, PastLineRoad>();
  const sourceOfLayer = new Map<string, SourceEntity[]>();
  const pastLineIds = new Map<string, Set<string>>();
  const landCells = landCellsOf(chunks.keys(), chunkSize);
  for (const l of drawn) {
    if (!l.pack_version_id) continue;
    const role = pastRoleOf(l);
    if (!role) continue;
    const source = await sourceEntities(
      sql,
      townId,
      l.entity_kind,
      l.geometry_type,
      policy.hidden,
      forbidden,
      versionIds,
      false,
    );
    sourceOfLayer.set(l.key, source);
    const ids = new Set<string>();
    pastLineIds.set(l.key, ids);
    const tally = new Map(source.map((e) => [e.id, e]));
    for (const a of areaRows) {
      if ((a.selector as { edge?: string }).edge !== "town_line" || !landCells.length) continue;
      // One ring for each superchunk that gets a land file: the far road is published only where the land is.
      const rings = landCells.map(([w, so]) =>
        [
          [w, so],
          [w + SUPERCHUNK_M, so],
          [w + SUPERCHUNK_M, so + SUPERCHUNK_M],
          [w, so + SUPERCHUNK_M],
          [w, so],
        ].map(([x, y]) => P.toLonLat(x!, y!, 0).slice(0, 2).map(round7)),
      );
      const rows = await readPastLine(sql, townId, a.id as string, l.entity_kind, rings, linesOf);
      const ok = rows.filter((r) => {
        const t = tally.get(r.id);
        return t && !t.hidden && !t.suppressed && !t.forbidden && !t.gone && !pastLine.has(r.id);
      });
      const leads = new Map<string, Map<string, [string, string, string | null]>>();
      const said = await resolvedValues(
        sql,
        ok.map((r) => r.id),
        [...PAST_LINE_KEYS, typeof l.render?.width === "string" ? l.render.width : "road.surface_width_m"],
        leads,
      );
      for (const r of ok) {
        ids.add(r.id);
        // A value from a source that may not be redistributed is never published, as in a chunk.
        const props = Object.fromEntries(
          [...(said.get(r.id) ?? [])].filter(([key]) => {
            const from = leads.get(r.id)?.get(key)?.[2];
            return !(from && forbidden.has(from));
          }),
        );
        pastLine.set(r.id, { id: r.id, layer: l.key, lines: r.lines, props });
      }
    }
    log?.(`past the town line: ${l.key} ${ids.size} roads`);
  }
  // The count check: every kind the packs draw, source against published, each gap with its reason.
  const countCheck: KindCount[] = [];
  for (const l of drawn) {
    if (!l.pack_version_id) continue;
    const role = pastRoleOf(l);
    if (role !== "only") {
      const prefix = `${l.key}\u0000`;
      const published = new Set(
        [...placed.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)),
      );
      const check = reconcileKind(
        l.key,
        sourceOfLayer.get(l.key) ??
          (await sourceEntities(
            sql,
            townId,
            l.entity_kind,
            l.geometry_type,
            policy.hidden,
            forbidden,
            versionIds,
            l.render?.recipe === "building",
          )),
        published,
      );
      countCheck.push(check);
      log?.(`count check ${describeCount(check)}${addsUp(check) ? "" : " (DOES NOT ADD UP)"}`);
    }
    if (role) {
      const far = reconcilePastLine(l.key, sourceOfLayer.get(l.key)!, pastLineIds.get(l.key)!);
      countCheck.push(far);
      log?.(`count check ${describeCount(far)}${addsUp(far) ? "" : " (DOES NOT ADD UP)"}`);
    }
  }

  // A partial publish reuses what an earlier one made from the same inputs by the same code (see ./reuse).
  // Every publish records its lookups (so the first partial one after it has something to read); only a partial
  // one reads them. The code hashes are worked out once per run.
  const reusing = opts.partial === true && Boolean(store.get);
  const backdropCode = backdropCodeHash();
  const roughCode = roughCodeHash();
  const reused = {
    backdrop: {} as Record<string, { hash: string; kept: string[] }>,
    rough: {} as Record<string, RoughEntry>,
  };
  let bytes = 0;
  // Nothing is written until every file has passed the canary scan: each goes through the firewall here
  // and waits in memory.
  const emitted = new Map<string, EmittedBlob>();
  /** A binary file: named by the hash of its bytes; the scan and the entity index read a text description of it. */
  const putBinary = async (bytes: Uint8Array, kind: ArtifactKind, entityIds: string[]): Promise<BlobRef> => {
    const h = createHash("sha256").update(bytes).digest("hex");
    const seen = emitted.get(h);
    if (!seen) {
      emitted.set(h, {
        kind,
        hash: h,
        text: JSON.stringify({ binary: kind, bytes: bytes.length, entities: [...entityIds] }),
        entityIds: [...entityIds],
        bytes,
      });
      binaryBytes += bytes.length;
    }
    return { url: `blobs/${h}.bin`, sha256: h, bytes: bytes.length };
  };
  let binaryBytes = 0;
  const put = async (obj: unknown, kind: ArtifactKind = "live", entityIds?: string[]) => {
    const text = JSON.stringify(applyPrivacyFirewall(policy, obj));
    const h = sha256(text);
    const seen = emitted.get(h);
    if (!seen) {
      emitted.set(h, { kind, hash: h, text, ...(entityIds?.length ? { entityIds: [...entityIds] } : {}) });
      bytes += text.length;
    } else if (entityIds?.length) seen.entityIds = [...new Set([...(seen.entityIds ?? []), ...entityIds])];
    return { url: `blobs/${h}.json`, sha256: h, bytes: text.length };
  };
  // The roads drawn off their recorded line, whole, in local metres: the finished houses' aprons follow them.
  const toLocalLines = (g: { type: string; coordinates?: unknown } | number[][][]) =>
    (Array.isArray(g) ? g : linesOf(g as Parameters<typeof linesOf>[0])).map((l) =>
      l.map(([lon, lat]) => P.toLocal(lon!, lat!, 0).slice(0, 2) as [number, number]),
    );
  // Every road with its recorded and drawn lines (the same where it did not move): a house's apron follows its own street only.
  const roadKinds = [
    ...new Set(
      drawn
        .filter((l) => l.render?.recipe === "ribbon" && pastRoleOf(l) !== "only")
        .map((l) => l.entity_kind),
    ),
  ];
  const roadSurfaceDefaultM = Number(settings["estimate.road_surface_m"]) || 7;
  const roadPairs: RoadPair[] = (
    await sql<{ id: string; drawn: string; recorded: number[][][] | null; width: unknown }[]>`
      SELECT rg.entity_id::text AS id, ST_AsGeoJSON(rg.geom) AS drawn, rg.flags -> 'road_place' -> 'recorded' AS recorded,
        (SELECT r.value FROM resolved r WHERE r.entity_id = rg.entity_id AND r.key = 'road.surface_width_m') AS width
      FROM resolved_geometry rg JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId}
      WHERE e.kind IN ${sql(roadKinds.length ? roadKinds : [""])}`
  ).map((x) => {
    const drawn = toLocalLines(JSON.parse(x.drawn));
    // Half the pavement's width, as published for that street: the apron ends at the edge, not the centre line.
    // Every road is read at its own recorded width, a street no published area draws included: the backdrop draws it so.
    const halfWidthM = halfWidthOf(x.width, roadSurfaceDefaultM);
    return { drawn, recorded: x.recorded ? toLocalLines(x.recorded) : drawn, half_width_m: halfWidthM };
  });
  // A finished house model's mesh is a file of its own, so the chunk that holds the building stays small.
  const modelTris = new Map<string, Tri[]>();
  for (const byLayer of chunks.values())
    for (const f of [...byLayer.values()].flat()) {
      // A house made from data becomes its finished file here; its plan and description stay with the pack.
      makeHouse(f.properties);
      if (!f.properties["house.model"]) continue;
      try {
        const { glb, ...rest } = readModelClaim(f.properties["house.model"]);
        const away = metresToOutline(rest.at, f.geometry, P);
        if (!(away <= MODEL_REACH_M))
          throw new Error(`it stands ${Math.round(away)} m from the building's outline`);
        // The apron paves on to the street: when the street was drawn elsewhere than recorded, it follows.
        if (rest.drive?.apron_m && roadPairs.length) {
          // The drive's street end, in local metres, by the model's own frame (x along the front, z out of it).
          const [e, n] = P.toLocal(rest.at[0], rest.at[1], 0);
          const b = (rest.front_bearing_deg * Math.PI) / 180;
          const mid = (rest.drive.x[0] + rest.drive.x[1]) / 2;
          const out = (z: number): [number, number] => [
            e! - mid * Math.cos(b) + z * Math.sin(b),
            n! + mid * Math.sin(b) + z * Math.cos(b),
          ];
          const apron = apronToPavementEdge(
            rest.drive.apron_m,
            out(rest.drive.z[1] + rest.drive.apron_m),
            roadPairs,
            20,
            out(rest.drive.z[1]),
          );
          rest.drive = { ...rest.drive, apron_m: apron };
        }
        const key = buildingKeyOf.get(f.properties._id);
        if (key !== undefined) {
          const origin = P.toLocal(rest.at[0], rest.at[1], 0);
          modelTris.set(
            key,
            modelOnGround(
              await modelTriangles(glb, (finish) => isBuildingFinish(finish, rest.finishes)),
              [origin[0]!, origin[1]!],
              rest.front_bearing_deg,
            ),
          );
        }
        f.properties["house.model"] = {
          ...rest,
          mesh: await put({ glb }, "mesh", [f.properties._id as string]),
        };
      } catch (e) {
        throw new Error(`house.model of ${f.properties._id}: ${e instanceof Error ? e.message : e}`);
      }
    }
  // A wire to a house with a finished model ends on that model; a house with no point to end on gets none.
  const allFeatures = [...chunks.values()].flatMap((byLayer) => [...byLayer.values()].flat());
  const unwired = endDropsOnModels(allFeatures, modelTris, P);
  // Every published house is held to the limit when the release draws poles at all; without poles none is.
  const hasPoles = drawn.some((l) => l.render?.recipe === "pole");
  const tooFar = hasPoles
    ? housesWithoutDrop(
        allFeatures,
        [...drawnNames.filter((_, i) => drawnBuildings[i] !== undefined), ...modelTris.keys()],
        unwired,
        removedDrops,
      )
    : [];
  // A part someone confirmed that the composer refused stops the release, naming the building and part.
  const lost = confirmedDrops(drawnBuildings.map((house, i) => ({ building: drawnNames[i]!, house })));
  if (lost.length) throw new Error(confirmedDropsMessage(lost));
  // The ground: a pack's grid, or with none (and the town asking for it) the building bases.
  const originH = town.origin_h_m ?? 0;
  const folders = packFolders(opts.packDirs ?? []);
  const projections = Object.assign({}, ...[...versions].reverse().map((v) => v.manifest.projections ?? {}));
  const grids = versions.flatMap((v) =>
    folders.has(v.name) ? readPackGrids(folders.get(v.name)!, projections) : [],
  );
  const bases: BasePoint[] = [];
  if (!grids.length && settings["publish.ground_from_bases"] === true)
    for (const byLayer of chunks.values())
      for (const f of [...byLayer.values()].flat()) {
        const b = f.properties["height.base_elevation_m"];
        if (typeof b !== "number" || !Number.isFinite(b)) continue;
        const [e, n] = P.toLocal(...centroidOf(f.geometry), 0);
        bases.push({ e, n, h: b - originH });
      }
  const ground = cutGround({
    chunkSize,
    ids: [...new Set([...chunks.keys()].map(baseCell))],
    P,
    originH,
    grids,
    bases,
    fillBox: true,
  });
  assertGroundCut(grids.length, ground);
  const backdropStartedAt = Date.now();
  const backdropEntries = reusing
    ? await readReuseIndex<{ hash: string; kept: string[] }>(store, town.slug, "backdrop", backdropCode)
    : {};
  // The town past each area's edge: one small file an area, a failure leaves the area without one.
  for (const [i, a] of areaRows.entries()) {
    try {
      // Everything in a chunk the area lists is drawn with it, whichever area put it there.
      const inArea = new Set(areaDrawn.get(a.slug as string)!);
      for (const cid of areas[i]!.chunks)
        for (const feats of chunks.get(cid)?.values() ?? [])
          for (const f of feats) if (f.properties._id) inArea.add(f.properties._id);
      const input = await backdropInput(
        sql,
        townId,
        a.id as string,
        P,
        layers,
        forbidden,
        inArea,
        areaZones.get(a.slug as string),
        policy.hidden,
      );
      if (!input.area.length) continue;
      const built = {
        ...input,
        ...(ground?.chunks.size ? { originH } : {}),
      };
      // The same inputs made by the same code are the same file: read it back instead of working it out again.
      const key = backdropKeyOf(backdropCode, built, policy);
      const before = reusing ? backdropEntries[key] : undefined;
      const text = before ? await readBlob(store, before.hash, false) : null;
      if (before && text) {
        const h = before.hash;
        emitted.set(h, {
          kind: "mesh",
          hash: h,
          text: new TextDecoder().decode(text),
          entityIds: [...before.kept],
        });
        bytes += text.length;
        areas[i]!.backdrop = { url: `blobs/${h}.json`, sha256: h, bytes: text.length };
        reused.backdrop[key] = before;
        log?.(`area ${a.slug}: background reused, ${text.length} bytes`);
        continue;
      }
      const { file, dropped, kept } = buildBackdrop(built);
      const keptIds = [...kept.buildings, ...kept.trees, ...kept.woods, ...kept.roads];
      areas[i]!.backdrop = await put(file, "mesh", keptIds);
      reused.backdrop[key] = { hash: areas[i]!.backdrop!.sha256, kept: keptIds };
      log?.(`area ${a.slug}: background ${areas[i]!.backdrop!.bytes} bytes, ${dropped} left out`);
    } catch (e) {
      log?.(`area ${a.slug}: no background (${e instanceof Error ? e.message : e})`);
    }
  }
  log?.(`step backgrounds: ${((Date.now() - backdropStartedAt) / 1000).toFixed(1)} s`);
  const allIndex: ChunkIndex[] = [];
  for (const cid of [...new Set([...chunks.keys(), ...(ground?.chunks.keys() ?? [])])].sort((a, b) =>
    a.localeCompare(b),
  )) {
    const entry: ChunkIndex = { id: cid, bounds: chunkBounds(baseCell(cid), P, chunkSize), layers: {} };
    for (const [lk, features] of [...(chunks.get(cid) ?? [])].sort(([a], [b]) => a.localeCompare(b))) {
      const chunk = applyPrivacyFirewall(policy, { type: "FeatureCollection", layer: lk, features } as Chunk);
      entry.layers[lk] = { ...(await put(chunk, "live")), count: chunk.features.length };
    }
    // A cell's ground rides with its first chunk only, so it is never loaded twice.
    const g = cid === baseCell(cid) ? ground?.chunks.get(cid) : undefined;
    if (g) entry.ground = await put(g);
    allIndex.push(entry);
  }

  // A wide area's own chunks are listed in a file of its own: a small area never downloads them.
  const index = splitChunkIndex(allIndex, areas);
  for (const a of areas) {
    const own = index.wide.get(a.slug);
    if (own) a.index = await put(own);
  }

  const usedKeys = new Set<string>();
  for (const l of layers) for (const k of l.inspect?.rows ?? []) usedKeys.add(k);
  const [{ seq }] =
    (await sql`SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM releases WHERE town_id = ${townId}`) as unknown as [
      { seq: number },
    ];
  const releaseId = opts.releaseId ?? crypto.randomUUID();
  const features =
    await sql`SELECT feature_id, settings FROM town_features WHERE town_id = ${townId} AND enabled ORDER BY feature_id`;
  const allEnds = [...walkEndsOf.values()]
    .flat()
    .map(([lon, lat]) => P.toLocal(lon, lat, 0).slice(0, 2) as [number, number]);
  // Where the trees, poles and hydrants of the release stand, to count any on a pavement.
  const thingLayers = new Set(drawn.filter((l) => isStreetThing(l.render)).map((l) => l.key));
  const thingPoints: [number, number][] = [];
  for (const [key, p] of placed) {
    if (!thingLayers.has(key.split("\u0000")[0]!)) continue;
    // A tree seen removed is published but not drawn: it stands on nothing.
    if (p.feature.properties["tree.standing"] === false) continue;
    const g = p.feature.geometry as { type: string; coordinates: number[] };
    if (g.type === "Point")
      thingPoints.push(P.toLocal(g.coordinates[0]!, g.coordinates[1]!, 0).slice(0, 2) as [number, number]);
  }
  const streets: PublishedStreet[] = drawnStreets.map(({ props, geom }) => ({
    lines: linesOf(geom).map((l) =>
      l.map(([lon, lat]) => P.toLocal(lon!, lat!, 0).slice(0, 2) as [number, number]),
    ),
    reach_m: streetReach(props, roadSurfaceDefaultM),
    surface_m:
      typeof props["road.surface_width_m"] === "number" ? props["road.surface_width_m"] : roadSurfaceDefaultM,
    walk_left_m: typeof props["road.sidewalk_left_m"] === "number" ? props["road.sidewalk_left_m"] : 0,
    walk_right_m: typeof props["road.sidewalk_right_m"] === "number" ? props["road.sidewalk_right_m"] : 0,
  }));
  // The highest world event number this release carries: the floor every later allocation stays above,
  // taken also from OPENTOWN_HIGH_WATER_SEQ when the database was restored from an older backup.
  // The release's own beat in the story takes its number now, so the pyramid lists it and the mark covers it.
  // A private copy takes no number from the town's story: it is never recorded, so nothing public moves.
  const privateCopy = opts.copy === "private";
  const releaseEventSeq = privateCopy
    ? (
        (await sql`SELECT (GREATEST(COALESCE(max(seq), 0), 0) + 1)::text AS s FROM world_events
          WHERE town_id = ${townId}`) as unknown as [{ s: string }]
      )[0].s
    : await allocateSeq(sql);
  const releaseEventAt = opts.releasedAt ?? new Date();
  const [{ hw }] = (await sql`SELECT GREATEST(
      (SELECT max(seq) FROM world_events WHERE town_id = ${townId}),
      (SELECT max(high_water_seq) FROM releases),
      ${envHighWaterSeq()}::bigint, ${releaseEventSeq}::bigint, 0)::text AS hw`) as unknown as [
    { hw: string },
  ];
  const pyramidStartedAt = Date.now();
  const reuseOfRough = {
    store,
    slug: town.slug as string,
    entries: reused.rough,
    read: reusing,
    code: roughCode,
    taken: 0,
  };
  const pyramid = await compileTown({
    sql,
    reuse: reuseOfRough,
    townId,
    forbidden,
    forbiddenIds: withheld.ids,
    P,
    chunks,
    pastLine: [...pastLine.values()],
    drawn,
    ground,
    chunkSize,
    originH,
    policy,
    hw: Number(hw),
    pendingEvent: {
      seq: Number(releaseEventSeq),
      kind: "era_upgrade",
      title: `release ${seq}`,
      occurred_at: releaseEventAt.toISOString(),
      era_level: 1,
      era_extras: null,
    },
    startAt: areas.find((a) => a.default)?.start_camera.position
      ? ([
          areas.find((a) => a.default)!.start_camera.position.e,
          areas.find((a) => a.default)!.start_camera.position.n,
        ] as [number, number])
      : null,
    settings,
    keyOf: buildingKeyOf,
    put,
    putBinary,
    log,
  });
  log?.(
    `step rough files: ${((Date.now() - pyramidStartedAt) / 1000).toFixed(1)} s, ${reuseOfRough.taken} reused`,
  );
  const manifest = ReleaseManifest.parse({
    schema: RELEASE_SCHEMA,
    town: { id: town.id, slug: town.slug, name: town.name },
    release: { id: releaseId, seq, created_at: releaseEventAt.toISOString() },
    frame: {
      origin: { lon: town.origin_lon, lat: town.origin_lat, h_m: town.origin_h_m ?? 0 },
      working_srid: town.working_srid,
      vertical_datum: town.vertical_datum,
    },
    chunk_size_m: chunkSize,
    layers: drawn.map((l) => ({
      key: l.key,
      title: l.title,
      entity_kind: l.entity_kind,
      geometry: l.geometry_type,
      render: l.render,
      inspect: l.inspect,
    })),
    attributes: Object.fromEntries(
      attrs
        .filter((a) => a.public && a.key !== PLAN_KEY && a.key !== MADE_KEY)
        .map((a) => [a.key, { label: a.label, type: a.value_type, unit: a.unit }]),
    ),
    areas,
    chunks: index.main,
    ground: ground?.summary,
    ...(pyramid ? { pyramid } : {}),
    features: features.map((f) => ({ id: f.feature_id, settings: f.settings })),
    settings: Object.fromEntries(Object.entries(settings).filter(([k]) => !k.startsWith("estimate."))),
    attribution: attributionOf(
      (sources as unknown as (SourceRow & { current: boolean })[]).filter((s) => s.current),
      forbidden,
    ),
    packs: versions.map((v) => ({ name: v.name, version: v.version, precedence: v.precedence })),
    quality: {
      ...(thingProblems.length ? { things: { problems: [...new Set(thingProblems)].sort() } } : {}),
      house: houseQuality(drawnBuildings),
      street: streetQuality(
        allEnds,
        streets,
        {
          points: thingPoints,
          placed: { moved: moved.size, left_out_keys: [...leftOut].sort() },
        },
        unwired,
        tooFar,
      ),
    },
  });
  const ref = await put(manifest, "manifest");
  // Last gate before anything is written or flipped: no hidden entity and no erased value in any file.
  const blobs = [...emitted.values()];
  runCanaryScan(blobs, { hiddenIds: policy.hidden, hiddenKeys: policy.hiddenKeys, redactor });
  // Refused before a file is sent when the live release is not older or the live page cannot read this one;
  // both are checked again right before the flip.
  if (!privateCopy) assertNewerThanLive(await readLive(store, town.slug), seq);
  await assertPageCanRead(opts.livePage);
  const keyOfBlob = (b: EmittedBlob) => `data/blobs/${b.hash}.${b.bytes ? "bin" : "json"}`;
  // A binary file already stored is never sent again; a partial publish holds every file to that.
  const skippable = (b: EmittedBlob) => Boolean(b.bytes) || opts.partial === true;
  const held = new Set<string>();
  const PER_BATCH = 32;
  const checkable = blobs.filter(skippable);
  for (let i = 0; i < checkable.length; i += PER_BATCH)
    await Promise.all(
      checkable.slice(i, i + PER_BATCH).map(async (b) => {
        if (await store.has?.(keyOfBlob(b))) held.add(b.hash);
      }),
    );
  let written = 0;
  for (const b of blobs) {
    if (held.has(b.hash)) continue;
    await store.put(
      keyOfBlob(b),
      b.bytes ?? b.text,
      b.bytes ? "application/octet-stream" : "application/json",
    );
    written++;
  }
  // The lookups are written only once the files they name are stored, so one never names a file that is missing.
  await writeReuseIndex(store, town.slug, "backdrop", backdropCode, reused.backdrop, policy.hidden);
  await writeReuseIndex(store, town.slug, "rough", roughCode, reused.rough, policy.hidden);
  const skipped = blobs.length - written;
  if (skipped) log?.(`${skipped} files already stored, not sent again`);
  // Every check a site deploy runs, before anything is flipped: the files read back, the packs still stand,
  // the release is newer than the live one, and the live page can read it.
  await assertReadBack(
    store,
    blobs.filter((b) => !held.has(b.hash)).map((b) => ({ key: keyOfBlob(b), hash: b.hash })),
  );
  const problems = await packsProblems(sql, townId, versions);
  if (problems.length)
    throw new PublishRefused(
      "packs",
      `the packs are not sound, nothing was made live: ${problems.join("; ")}`,
    );
  if (!privateCopy) assertNewerThanLive(await readLive(store, town.slug), seq);
  await assertPageCanRead(opts.livePage);
  // A private copy only writes its files and pointer to its own store: the public releases, the live pointer,
  // the town's story and the index of which file holds which entity stay exactly as they were.
  if (!privateCopy)
    await sql.begin(async (tx) => {
      await tx`UPDATE releases SET status = 'superseded' WHERE town_id = ${townId} AND status = 'live'`;
      await tx`INSERT INTO releases (id, town_id, seq, resolve_run_id, engine_schema, manifest_sha256, manifest_url, status, high_water_seq)
        VALUES (${releaseId}, ${townId}, ${seq}, ${run.id}, ${RELEASE_SCHEMA}, ${ref.sha256}, ${ref.url}, 'live', ${hw}::bigint)`;
      // Every release is its own beat in the town's story, as the backfill writes for the ones before it.
      await tx`INSERT INTO world_events (seq, town_id, occurred_at, kind, title, release_id, order_hint, era_level)
        VALUES (${releaseEventSeq}::bigint, ${townId}, ${releaseEventAt}, 'era_upgrade', ${`release ${seq}`}, ${releaseId}, 1, 1)`;
      await recordArtifactEntities(tx as unknown as Sql, townId, blobs, hw);
      for (const v of versions)
        await tx`INSERT INTO release_packs (release_id, pack_version_id, precedence) VALUES (${releaseId}, ${v.id}, ${v.precedence})`;
      await tx`UPDATE towns SET live_release_id = ${releaseId}, status = 'published' WHERE id = ${townId}`;
    });
  // If this write fails the database already holds the release: the next run finishes it.
  await store.put(liveKey(town.slug), liveText(town.slug, seq, ref, Number(hw)), "application/json");
  // A home hidden since an older release was published has no file left on the public site.
  if (!privateCopy) {
    await writeTownList(sql, store);
    await purgeHiddenFiles(
      sql,
      store,
      policy.hidden,
      new Set(blobs.map((b) => b.hash)),
      log,
      town.slug as string,
    );
  }
  return {
    seq,
    releaseId,
    manifestUrl: ref.url,
    areas: counts,
    bytes: bytes + binaryBytes,
    countCheck,
    files: blobs.map(keyOfBlob).sort(),
    written,
    ...(finishedSeq !== null ? { finishedSeq } : {}),
  };
}

/** Takes a town off the web: its pointer says withdrawn and no release is live. */
export async function withdrawTown(sql: Sql, townId: string, store: Store): Promise<void> {
  const [town] = await sql`SELECT slug FROM towns WHERE id = ${townId}`;
  if (!town) throw new Error(`no town ${townId}`);
  await store.put(liveKey(town.slug), withdrawnText(town.slug), "application/json");
  await sql.begin(async (tx) => {
    await tx`UPDATE releases SET status = 'superseded' WHERE town_id = ${townId} AND status = 'live'`;
    await tx`UPDATE towns SET live_release_id = NULL, status = 'withdrawn' WHERE id = ${townId}`;
  });
  await writeTownList(sql, store);
}

/** Published areas from the town's active pack versions only: the same set publish uses. */
export async function publishedAreaCount(sql: Sql, townId: string): Promise<number> {
  const [r] = await sql`SELECT count(*)::int AS n FROM coverage_areas ca
    JOIN town_packs tp ON tp.town_id = ca.town_id AND tp.active_version_id = ca.pack_version_id AND tp.enabled
    JOIN pack_versions v ON v.id = ca.pack_version_id AND v.status <> 'revoked'
    WHERE ca.town_id = ${townId} AND ca.published`;
  return r!.n as number;
}

/** A release whose packs hold ground heights and that got no ground stops: every house would stand from sea level. */
export function assertGroundCut(gridCount: number, ground: GroundOut | null): void {
  if (gridCount > 0 && !ground)
    throw new Error("the packs hold ground heights, but this release got no ground");
}

/** The mean of a shape's corners, a collection's included. */
export function centroidOf(geom: {
  type: string;
  coordinates?: unknown;
  geometries?: unknown;
}): [number, number] {
  const pts: number[][] = [];
  const walk = (c: unknown) => {
    if (Array.isArray(c) && typeof c[0] === "number") pts.push(c as number[]);
    else if (Array.isArray(c)) for (const x of c) walk(x);
  };
  const into = (g: { coordinates?: unknown; geometries?: unknown }) => {
    walk(g.coordinates);
    if (Array.isArray(g.geometries)) for (const x of g.geometries) into(x as typeof g);
  };
  into(geom);
  const lon = pts.reduce((s, p) => s + p[0]!, 0) / pts.length;
  const lat = pts.reduce((s, p) => s + p[1]!, 0) / pts.length;
  return [lon, lat];
}

export function chunkOf(
  geom: { type: string; coordinates?: unknown; geometries?: unknown },
  P: ReturnType<typeof projector>,
  size: number,
): string {
  const [lon, lat] = centroidOf(geom);
  const [e, n] = P.toLocal(lon, lat, 0);
  // One thing with no place used to make a cell called NaN, and the whole release then lost its ground without a word.
  if (!Number.isFinite(e) || !Number.isFinite(n))
    throw new Error(`a ${geom.type} has no place on the map: ${JSON.stringify(geom).slice(0, 200)}`);
  return `${Math.floor(e / size)}_${Math.floor(n / size)}`;
}

/** The grid cell of a chunk id: `i_j`, or `i_j@area` for what a later area adds to a cell. */
const baseCell = (id: string) => id.split("@")[0]!;

function chunkBounds(
  id: string,
  P: ReturnType<typeof projector>,
  size: number,
): [number, number, number, number] {
  const [i, j] = id.split("_").map(Number) as [number, number];
  const [w, s] = P.toLonLat(i * size, j * size, 0);
  const [e, n] = P.toLonLat((i + 1) * size, (j + 1) * size, 0);
  return [round7(w), round7(s), round7(e), round7(n)];
}

/** On the walkable road nearest the selection's centre, facing along it. */
async function startCamera(
  sql: Sql,
  townId: string,
  chosen: string[],
  drawn: LayerRow[],
  areaId: string,
  P: ReturnType<typeof projector>,
  eye: number,
): Promise<CameraSpec> {
  const walkKinds = drawn.filter((l) => l.render?.walkable).map((l) => l.entity_kind);
  const [c] = await sql`SELECT ST_X(c) AS lon, ST_Y(c) AS lat FROM (SELECT ST_Centroid(ST_Collect(geom)) AS c
    FROM resolved_geometry WHERE entity_id IN ${sql(chosen)}) t`;
  let at: [number, number] = [c!.lon, c!.lat];
  let yaw = 0;
  if (walkKinds.length) {
    const [road] = await sql`
      SELECT ST_AsGeoJSON(ST_Intersection(rg.geom, ca.area)) AS g FROM resolved_geometry rg
      JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind IN ${sql(walkKinds)}
      JOIN coverage_areas ca ON ca.id = ${areaId}
      WHERE ST_Intersects(rg.geom, ca.area)
      ORDER BY ST_Length(ST_Intersection(rg.geom, ca.area)::geography) DESC LIMIT 1`;
    if (road) {
      const g = JSON.parse(road.g);
      const lines: number[][][] =
        g.type === "MultiLineString" ? g.coordinates : g.type === "LineString" ? [g.coordinates] : [];
      const pts = lines.flat().map(([lon, lat]) => P.toLocal(lon!, lat!, 0));
      if (pts.length >= 2) {
        // Start a step in from one end of the longest walkable road in the area, looking along it.
        const a = pts[0]!;
        const b = pts[1]!;
        yaw = (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI;
        const step =
          Math.min(4, Math.hypot(b[0] - a[0], b[1] - a[1]) / 2) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
        const [lon, lat] = P.toLonLat(a[0] + (b[0] - a[0]) * step, a[1] + (b[1] - a[1]) * step, 0);
        at = [lon, lat];
      }
    }
  }
  const [e, n] = P.toLocal(at[0], at[1], 0);
  return { position: { e, n, u: eye }, yaw_deg: yaw, pitch_deg: 0, roll_deg: 0, vfov_deg: 60 };
}

/** A road's surface width as the pyramid stores it, centimetres: the record's own width, else the layer's default, else 7 m. */
export function roadWidthCm(
  props: Record<string, unknown>,
  spec: Record<string, unknown> | null | undefined,
): number {
  const key = typeof spec?.width === "string" ? spec.width : "road.surface_width_m";
  const own = props[key];
  const m =
    typeof own === "number" && Number.isFinite(own) && own > 0 ? own : Number(spec?.default_width_m ?? 7);
  return Math.max(1, Math.min(65535, Math.round((Number.isFinite(m) && m > 0 ? m : 7) * 100)));
}

/**
 * Ground height, metres above sea level, at a point: the release's ground files, or the town's origin height where there
 * are none. Past the edge of the ground, and over a chunk with no file, it carries the nearest chunk's edge height, as
 * the viewer's own ground does, so a coarse land never falls off a cliff to the datum at the town's border.
 */
export function groundSampler(ground: GroundOut | null, chunkSize: number, originH: number): GroundAt {
  if (!ground) return () => originH;
  const cache = new Map<string, GroundNodes>();
  const cells = [...ground.chunks.keys()].map((id) => {
    const [i, j] = id.split("_").map(Number) as [number, number];
    return { id, i, j };
  });
  // The chunk whose file answers for a cell that has none: the nearest by grid distance, found once per cell.
  const nearest = new Map<string, string | null>();
  const answering = (i: number, j: number): string | null => {
    const id = `${i}_${j}`;
    if (ground.chunks.has(id)) return id;
    const known = nearest.get(id);
    if (known !== undefined) return known;
    let best: string | null = null;
    let bestD = Number.POSITIVE_INFINITY;
    for (const c of cells) {
      const d = Math.hypot(c.i - i, c.j - j);
      if (d < bestD || (d === bestD && best !== null && c.id < best)) [best, bestD] = [c.id, d];
    }
    nearest.set(id, best);
    return best;
  };
  return (e, n) => {
    const [i, j] = [Math.floor(e / chunkSize), Math.floor(n / chunkSize)];
    const id = answering(i, j);
    if (id === null) return originH;
    let g = cache.get(id);
    if (!g) cache.set(id, (g = nodesOf(ground.chunks.get(id)!)));
    // A point past the answering chunk's edge takes the height at that edge.
    return originH + sampleNodes(g, e, n);
  };
}

/** The outer rings of a polygon or multipolygon, in local metres. */
function outerRings(
  g: { type?: string; coordinates?: unknown } | null,
  P: ReturnType<typeof projector>,
): [number, number][][] {
  const toLocal = (c: number[]) => P.toLocal(c[0]!, c[1]!, 0).slice(0, 2) as [number, number];
  if (g?.type === "Polygon") return [(g.coordinates as number[][][])[0]!.map(toLocal)];
  if (g?.type === "MultiPolygon") return (g.coordinates as number[][][][]).map((p) => p[0]!.map(toLocal));
  return [];
}

const KIND_OF_ROLE = { lod0: "live", lod1: "live", lod2: "overview", far: "live", past: "past" } as const;
/** Roles whose bytes are a JSON file, written like any other and read as text. */
const JSON_ROLES = { inspect: "inspect", land: "overview" } as const;

/**
 * The town LOD pyramid, compiled whole from everything the release draws: one street-detail file per 200 m
 * chunk, one neighbourhood and one overview file per 800 m superchunk, a provenance file and a past sidecar per
 * superchunk, and the tile index that links them. Everything comes from the features already past the privacy
 * firewall, and each file is named by its content. Returns the pyramid manifest's reference, or nothing when the
 * release draws nothing the pyramid holds.
 */
async function compileTown(a: {
  sql: Sql;
  /** On a partial publish: where the rough files of an earlier one are read from, and where this run's are listed. */
  reuse: {
    store: Store;
    slug: string;
    entries: Record<string, RoughEntry>;
    read: boolean;
    code: string;
    taken: number;
  };
  townId: string;
  P: ReturnType<typeof projector>;
  chunks: Map<string, Map<string, ChunkFeature[]>>;
  /** Road stretches past the town line, for the rough and middle levels only. */
  pastLine: PastLineRoad[];
  drawn: LayerRow[];
  ground: GroundOut | null;
  chunkSize: number;
  originH: number;
  policy: Awaited<ReturnType<typeof loadPrivacyPolicy>>;
  hw: number;
  /** The release's own event, not yet stored: listed with the others so the manifest carries it. */
  pendingEvent: WorldEventRow;
  forbidden: Set<string>;
  /** Row ids of the sources whose facts a public release leaves out: the exact rows, where a bare key may be shared by two packs. */
  forbiddenIds: Set<string>;
  startAt: [number, number] | null;
  /** The town's settings: the palette a colour nobody knows is guessed from. */
  settings: Record<string, unknown>;
  /** A building's stable key by entity id. */
  keyOf: ReadonlyMap<string, string>;
  put: (
    obj: unknown,
    kind?: ArtifactKind,
    entityIds?: string[],
  ) => Promise<{ url: string; sha256: string; bytes: number }>;
  putBinary: (bytes: Uint8Array, kind: ArtifactKind, entityIds: string[]) => Promise<BlobRef>;
  log?: (m: string) => void;
}): Promise<BlobRef | undefined> {
  const { sql, townId, P, policy } = a;
  const groundAt = groundSampler(a.ground, a.chunkSize, a.originH);
  const layerOf = new Map(a.drawn.map((l) => [l.key, l]));
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const features: PyramidFeature[] = [];
  const buildingIds: string[] = [];
  const seenIds = new Map<string, PyramidFeature>();
  for (const cid of [...a.chunks.keys()].sort()) {
    const byLayer = a.chunks.get(cid)!;
    for (const lk of [...byLayer.keys()].sort()) {
      const recipe = layerOf.get(lk)?.render?.recipe;
      const water = recipe === "surface" && layerOf.get(lk)?.render?.level === true;
      const cls = water
        ? "water"
        : recipe === "building"
          ? "building"
          : recipe === "ribbon"
            ? "road"
            : recipe === "barrier"
              ? "line"
              : recipe === "tree"
                ? "canopy"
                : null;
      if (!cls) continue;
      const fc = applyPrivacyFirewall(policy, {
        type: "FeatureCollection",
        layer: lk,
        features: byLayer.get(lk)!,
      } as Chunk);
      for (const f of fc.features) {
        const id = f.properties._id as string;
        const props = f.properties;
        const geom = f.geometry as { type: string; coordinates: unknown };
        let parts: [number, number][][] = [];
        if (cls === "building" || cls === "water") parts = outerRings(geom, P);
        else if (cls === "canopy") {
          if (props["tree.standing"] === false) continue;
          if (geom.type !== "Point") continue;
          const [e, n] = P.toLocal((geom.coordinates as number[])[0]!, (geom.coordinates as number[])[1]!, 0);
          const r = (num(props["tree.crown_spread_m"]) ?? 6) / 2;
          parts = [
            Array.from({ length: CANOPY_SIDES }, (_, k): [number, number] => [
              e + r * Math.cos((k * 2 * Math.PI) / CANOPY_SIDES),
              n + r * Math.sin((k * 2 * Math.PI) / CANOPY_SIDES),
            ]),
          ];
        } else
          parts = linesOf(geom as Parameters<typeof linesOf>[0])
            .filter((ln) => ln.length >= 2)
            .map((ln) => ln.map(([lon, lat]) => P.toLocal(lon!, lat!, 0).slice(0, 2) as [number, number]));
        if (!parts.length) continue;
        // A road a later area carries further is here twice, by entity: the longer cut stands.
        const seen = seenIds.get(id);
        if (seen) {
          const size = (ps: [number, number][][]) =>
            ps.reduce(
              (n, ln) =>
                n + ln.slice(1).reduce((m, [x, y], k) => m + Math.hypot(x - ln[k]![0], y - ln[k]![1]), 0),
              0,
            );
          if (size(parts) > size(seen.states[0]!.parts)) seen.states[0]!.parts = parts;
          continue;
        }
        const [fe, fn] = parts[0]![0]!;
        // A building stands on the release ground when there is one, with its recorded eave and top moved by the
        // same amount; a tree or water level keeps its recorded base.
        const heights = roughHeights(
          {
            base: num(props["height.base_elevation_m"]),
            eave: num(props["height.eave_elevation_m"]),
            top: num(props["height.top_elevation_m"]),
          },
          groundAt(fe, fn),
          cls === "building" && a.ground !== null,
        );
        const { base, eave, top } = heights;
        const roof =
          cls === "building"
            ? eave !== undefined && top !== undefined
              ? (eave + top) / 2
              : top
            : cls === "canopy"
              ? base + (num(props["tree.height_m"]) ?? 8)
              : undefined;
        const stories = num(props.stories);
        const entry: PyramidFeature = {
          id,
          cls,
          states: [{ born_seq: 0, parts, z: base, ...(roof !== undefined ? { top: roof } : {}) }],
          p: JSON.stringify(props._p ?? {}),
          ...(cls === "building"
            ? {
                facade: {
                  ...(stories !== undefined
                    ? { floors: Math.max(0, Math.min(255, Math.round(stories))) }
                    : {}),
                  ...packLook(
                    lookOf(
                      props,
                      a.keyOf.get(id) ?? id,
                      a.settings,
                      parts[0],
                      eave !== undefined && top !== undefined ? top - eave : undefined,
                    ),
                  ),
                },
              }
            : {}),
          ...(cls === "road" ? { facade: { uv_cm: roadWidthCm(props, layerOf.get(lk)?.render) } } : {}),
          ...(cls === "road" &&
          (props["road.bridge"] === true ||
            props["road.tunnel"] === true ||
            props["road.grade_separated"] === true)
            ? { grade_separated: true }
            : {}),
        };
        features.push(entry);
        seenIds.set(id, entry);
        if (cls === "building") buildingIds.push(id);
      }
    }
  }
  // Roads past the town line: a road the chunks hold gets its far stretch, a road only drawn past the line is a feature
  // with no near part. Corners are thinned so a long road past the town stays a few triangles.
  for (const r of a.pastLine) {
    const local = r.lines
      .map((ln) => ln.map(([lon, lat]) => P.toLocal(lon!, lat!, 0).slice(0, 2) as [number, number]))
      .filter((ln) => ln.length >= 2);
    const own = seenIds.get(r.id);
    // What the road's own cut already draws past the line is not drawn a second time: taken off the full-detail line,
    // before its corners are thinned, so a gentle curve still follows the cut's corners.
    const stretch = (own ? trimNearOverlap(own.states[0]!.parts, local, JOIN_TOL_M) : local)
      .map((ln) => simplifyLine(ln, PAST_LINE_SIMPLIFY_M))
      .filter((ln) => ln.length >= 2);
    const far = stretch;
    if (!stretch.length) continue;
    if (own) {
      own.states[0]!.far = stretch;
      continue;
    }
    const entry: PyramidFeature = {
      id: r.id,
      cls: "road",
      states: [{ born_seq: 0, parts: [], far, z: groundAt(far[0]![0]![0], far[0]![0]![1]) }],
      p: "{}",
      facade: { uv_cm: roadWidthCm(r.props, layerOf.get(r.layer)?.render) },
      ...(r.props["road.bridge"] === true ||
      r.props["road.tunnel"] === true ||
      r.props["road.grade_separated"] === true
        ? { grade_separated: true }
        : {}),
    };
    features.push(entry);
    seenIds.set(r.id, entry);
  }
  if (!features.length) return undefined;

  // A building's earlier outlines: each closed geometry claim is a state that held from its event until it was retracted.
  const byId = new Map(features.map((f) => [f.id, f]));
  for (let i = 0; i < buildingIds.length; i += 5000) {
    const part = buildingIds.slice(i, i + 5000);
    const live = await sql<{ id: string; born: string | null }[]>`
      SELECT rg.entity_id::text AS id, g.asserted_seq::text AS born FROM resolved_geometry rg
      JOIN geometry_claims g ON g.id = rg.geometry_claim_id WHERE rg.role = 'footprint' AND rg.entity_id::text = ANY(${part}::text[])`;
    for (const r of live) if (r.born !== null) byId.get(r.id)!.states[0]!.born_seq = Number(r.born);
    const closed = await sql<{ id: string; born: string; died: string; geom: string }[]>`
      SELECT g.entity_id::text AS id, g.asserted_seq::text AS born, rr.retracted_seq::text AS died, ST_AsGeoJSON(g.geom) AS geom
      FROM geometry_claims g
      JOIN pack_versions gv ON gv.id = g.pack_version_id AND gv.status <> 'revoked'
      JOIN town_packs gtp ON gtp.town_id = ${townId} AND gtp.pack_id = gv.pack_id AND gtp.enabled
      JOIN geometry_claim_retractions rr ON rr.geometry_claim_id = g.id
      LEFT JOIN pack_versions rv ON rv.id = rr.pack_version_id
      WHERE g.role = 'footprint' AND g.asserted_seq IS NOT NULL AND (rv.id IS NULL OR rv.status <> 'revoked')
        AND (g.source_id IS NULL OR g.source_id <> ALL(${[...a.forbiddenIds]}::uuid[]))
        AND g.entity_id::text = ANY(${part}::text[]) ORDER BY g.entity_id, g.asserted_seq, g.id`;
    for (const r of closed) {
      const f = byId.get(r.id)!;
      const parts = outerRings(JSON.parse(r.geom), P);
      if (!parts.length || Number(r.born) >= Number(r.died)) continue;
      const now = f.states[0]!;
      f.states.push({
        born_seq: Number(r.born),
        died_seq: Number(r.died),
        parts,
        z: now.z,
        ...(now.top !== undefined ? { top: now.top } : {}),
      } as PyramidState);
    }
  }

  // Clock 2: incarnations a later building replaced, split or merged into, and who replaced whom.
  const links = await sql<
    {
      from_id: string;
      to_id: string;
      rel: string;
      year: number | null;
      lon: number | null;
      lat: number | null;
    }[]
  >`
    SELECT l.from_entity_id::text AS from_id, l.to_entity_id::text AS to_id, l.kind AS rel,
      extract(year FROM upper(fe.valid_to_window) - 1)::int AS year, ST_X(g.c) AS lon, ST_Y(g.c) AS lat
    FROM entity_lineage l
    JOIN entities fe ON fe.id = l.from_entity_id AND fe.town_id = ${townId}
    JOIN entities te ON te.id = l.to_entity_id AND te.town_id = ${townId}
    LEFT JOIN LATERAL (
      SELECT ST_Centroid(c.geom) AS c FROM (
        SELECT rg.geom, 0 AS o FROM resolved_geometry rg WHERE rg.entity_id = l.from_entity_id
        UNION ALL
        SELECT gc.geom, 1 AS o FROM geometry_claims gc WHERE gc.entity_id = l.from_entity_id AND gc.role = 'footprint'
        UNION ALL
        SELECT rg2.geom, 2 AS o FROM resolved_geometry rg2 WHERE rg2.entity_id = l.to_entity_id
      ) c ORDER BY c.o LIMIT 1) g ON true
    WHERE l.kind = ANY(${[...LINEAGE_KINDS]}::text[])
    ORDER BY l.from_entity_id, l.to_entity_id, l.kind`;
  const unknown: [number, number] = [0, LIVE_SEQ];
  const past = new Map<
    string,
    { id: string; superchunk_id: number; valid_from: [number, number]; valid_to: [number, number] }
  >();
  const lineage: { from: string; to: string; kind: number }[] = [];
  for (const l of links) {
    if (l.lon === null || l.lat === null || policy.hidden.has(l.from_id) || policy.hidden.has(l.to_id))
      continue;
    const [e, n] = P.toLocal(l.lon, l.lat, 0);
    past.set(l.from_id, {
      id: l.from_id,
      superchunk_id: superchunkIdOfChunkId(chunkIdOfCm(snapCm(e), snapCm(n))),
      valid_from: unknown,
      valid_to: l.year !== null ? [l.year, l.year] : unknown,
    });
    lineage.push({
      from: l.from_id,
      to: l.to_id,
      kind: LINEAGE_KINDS.indexOf(l.rel as (typeof LINEAGE_KINDS)[number]) + 1,
    });
  }

  const events = (
    await sql<
      {
        seq: string;
        kind: string;
        title: string;
        occurred_at: Date;
        era_level: number;
        era_extras: unknown;
      }[]
    >`
      SELECT seq::text AS seq, kind, title, occurred_at, era_level, era_extras FROM world_events
      WHERE town_id = ${townId} AND visible ORDER BY seq`
  ).map(
    (e): WorldEventRow => ({
      seq: Number(e.seq),
      kind: e.kind,
      title: e.title,
      occurred_at: new Date(e.occurred_at).toISOString(),
      era_level: e.era_level,
      era_extras: e.era_extras ?? null,
    }),
  );
  events.push(a.pendingEvent);
  events.sort((x, y) => x.seq - y.seq);

  const ids = numericIds([...features.map((f) => f.id), ...past.keys(), ...lineage.map((l) => l.to)]);
  const pyramidInput = {
    features: features.sort((x, y) => x.id.localeCompare(y.id)),
    groundAt,
    ...(a.ground ? { land: { originH: a.originH } } : {}),
    ids,
    epochStarts: epochStartsOf(events),
    past: [...past.values()],
    lineage,
  };
  const roughCode = a.reuse.code;
  const found = a.reuse.read
    ? await loadRoughFiles(a.reuse.store, a.reuse.slug, roughKeys(pyramidInput, roughCode), roughCode)
    : new Map<string, PyramidBlob>();
  const blobs = compilePyramid(pyramidInput, { code: roughCode, found });
  a.reuse.taken = blobs.filter((b) => b.reuse_key && found.has(b.reuse_key)).length;
  const refs = new Map<PyramidBlob, BlobRef>();
  for (const b of blobs)
    refs.set(
      b,
      b.role === "inspect" || b.role === "land"
        ? await a.put(JSON.parse(new TextDecoder().decode(b.bytes)), JSON_ROLES[b.role], b.entities)
        : await a.putBinary(b.bytes, KIND_OF_ROLE[b.role], b.entities),
    );
  for (const b of blobs) if (b.reuse_key) a.reuse.entries[b.reuse_key] = roughEntryOf(b, refs.get(b)!.sha256);
  const plan = planPyramid(blobs, refs);
  const known = new Set([...refs.values()].map((r) => blobUri(r)));
  const problems = validateTileset(plan.tileset as Tileset, (uri) => known.has(uri));
  if (problems.length) throw new Error(`the tile index is not sound: ${problems.slice(0, 3).join("; ")}`);
  const tilesetRef = await a.put(plan.tileset, "manifest");
  const manifest = buildPyramidManifest({
    plan,
    tilesetRef,
    highWaterSeq: a.hw,
    originH: a.originH,
    worldEvents: events,
    startAt: a.startAt,
  });
  const rough = roughFileSize(blobs);
  a.log?.(`rough file: ${rough.files} files, ${rough.bytes} bytes, ${rough.gzipBytes} bytes compressed`);
  a.log?.(
    `pyramid: ${blobs.length} files in ${plan.entries.length} superchunks; the first street view fetches ${manifest.first_view.files} files`,
  );
  return a.put(manifest, "manifest");
}
