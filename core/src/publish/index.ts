// Publish: for each published coverage area, select whole entities, assign each to the grid chunk
// holding its centroid, and write chunks and a release manifest as content-addressed blobs. Then
// flip the town's one mutable pointer. A release is immutable and records what it was built from.
import { createHash } from "node:crypto";
import {
  type CameraSpec,
  type Chunk,
  type ChunkFeature,
  type ChunkIndex,
  emptyBox,
  growBox,
  type PackManifest,
  projector,
  RELEASE_SCHEMA,
  type ReleaseArea,
  type ReleaseLayer,
  ReleaseManifest,
  readModelClaim,
  type Where,
} from "@opentown/contracts";
import { type AreaRow, cutArea, resolvedCandidates } from "../areas";
import type { Sql } from "../db";
import { claimOpen, envHighWaterSeq, geometryOpen } from "../db/intervals";
import { isStreetThing } from "../estimators/road-place";
import type { Tri } from "../estimators/wires";
import {
  type ArtifactKind,
  applyPrivacyFirewall,
  type EmittedBlob,
  loadPrivacyPolicy,
  loadRedactor,
  MASSING,
  recordArtifactEntities,
  runCanaryScan,
} from "../privacy";
import { townSettings } from "../resolve";
import { type EntryProvenance, publicEntries } from "../resolve/entries";
import type { Store } from "../store";
import { backdropInput, buildBackdrop } from "./backdrop";
import { endDropsOnModels, housesWithoutDrop } from "./drops";
import { type BasePoint, cutGround, packFolders, readPackGrids } from "./ground";
import { MADE_KEY, makeHouse, PLAN_KEY } from "./made";
import { isBuildingFinish, modelOnGround, modelTriangles } from "./model-tris";
import { choosePoles } from "./poles";
import { confirmedDrops, confirmedDropsMessage, houseQuality } from "./quality";
import {
  apronAfterShift,
  linesOf,
  type PublishedStreet,
  type RoadPair,
  STREET_SEARCH_M,
  STREET_STRETCH_M,
  streetQuality,
  streetReach,
  walkEnds,
} from "./street";

export interface PublishResult {
  seq: number;
  releaseId: string;
  manifestUrl: string;
  areas: { slug: string; entities: Record<string, number> }[];
  bytes: number;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const round7 = (n: number) => Math.round(n * 1e7) / 1e7;

type Props = ChunkFeature["properties"];

const pick = (o: unknown, keep: (k: string) => boolean) =>
  Object.fromEntries(Object.entries((o as object) ?? {}).filter(([k]) => keep(k)));

/** The lead tuple of a by-entry key: a seen entry if any entry is seen, else the first. */
function leadOf(pe: Record<string, unknown>): unknown {
  const tuples = Object.values(pe) as unknown[][];
  return tuples.find((t) => t[0] === "seen") ?? tuples[0];
}

/** Keep only the chosen spans, and make the key's lead tuple describe what remains. */
function trimSpans(props: Props, keep: ReadonlySet<string>): void {
  props["wire.spans"] = pick(props["wire.spans"], (k) => keep.has(k));
  const pe = props._pe?.["wire.spans"];
  if (!pe) return;
  const kept = pick(pe, (k) => keep.has(k));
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

function roundCoords(g: unknown): unknown {
  if (Array.isArray(g))
    return typeof g[0] === "number" ? g.map((n) => round7(n as number)) : g.map(roundCoords);
  return g;
}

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
  key: string;
  title: string;
  publisher: string;
  license: string;
  license_url: string | null;
  redistribution: string;
  attribution: string;
  url: string | null;
}

/** One credit per source key: two packs that read the same source (a public layer and a private copy of it) are credited once. */
export function attributionOf(sources: SourceRow[], forbidden: Set<string>) {
  const seen = new Set<string>();
  return sources
    .filter((s) => {
      if (forbidden.has(s.key) || seen.has(s.key)) return false;
      seen.add(s.key);
      return true;
    })
    .map((s) => ({
      key: s.key,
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

export async function publishTown(
  sql: Sql,
  townId: string,
  store: Store,
  log?: (m: string) => void,
  /** `packDirs`: the folders the packs are installed from, where a pack's `data/ground` is read. */
  opts: { packDirs?: string[] } = {},
): Promise<PublishResult> {
  const [town] = await sql`SELECT * FROM towns WHERE id = ${townId}`;
  if (!town) throw new Error(`no town ${townId}`);
  if (town.origin_lon === null)
    throw new Error(`town ${townId} has no boundary yet: ingest its town pack first`);
  const [run] = await sql`SELECT id FROM resolve_runs WHERE town_id = ${townId} AND finished_at IS NOT NULL
    ORDER BY finished_at DESC LIMIT 1`;
  if (!run) throw new Error(`town ${townId} has not been resolved`);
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
  const layers = await sql<LayerRow[]>`
    SELECT key, title, entity_kind, geometry_type, render, inspect, pack_version_id FROM layers
    WHERE pack_version_id IN ${sql(versionIds)} ORDER BY key`;
  // One drawn layer set per entity kind: when two packs both render a kind, only the pack with the
  // highest precedence draws it, so an entity is never published twice.
  const versionRank = new Map(versionIds.map((id, i) => [id, i]));
  const winner = new Map<string, LayerRow>();
  for (const l of layers) {
    if (!l.render) continue;
    const cur = winner.get(l.entity_kind);
    if (cur === undefined || versionRank.get(l.pack_version_id)! < versionRank.get(cur.pack_version_id)!)
      winner.set(l.entity_kind, l);
  }
  const drawn = layers.filter((l) => l.render && winner.get(l.entity_kind) === l);
  // Interval claims stay open across a version bump with the source row of the version that wrote
  // them, so licences and credits are read from every standing version of the town's packs.
  const sources =
    await sql`SELECT s.key, s.title, s.publisher, s.url, s.attribution, l.id AS license, l.url AS license_url,
      l.redistribution, (sv.id = stp.active_version_id OR EXISTS (
        SELECT 1 FROM claims c JOIN entities ce ON ce.id = c.entity_id AND ce.town_id = ${townId}
          WHERE c.source_id = s.id AND c.asserted_seq IS NOT NULL AND ${claimOpen(sql, "c")}
        UNION ALL SELECT 1 FROM geometry_claims g JOIN entities ge ON ge.id = g.entity_id AND ge.town_id = ${townId}
          WHERE g.source_id = s.id AND g.asserted_seq IS NOT NULL AND ${geometryOpen(sql, "g")}
      )) AS current
    FROM sources s JOIN licenses l ON l.id = s.license_id
    JOIN pack_versions sv ON sv.id = s.pack_version_id AND sv.status <> 'revoked'
    JOIN town_packs stp ON stp.town_id = ${townId} AND stp.pack_id = sv.pack_id AND stp.enabled
    ORDER BY s.key, (sv.id = stp.active_version_id) DESC, sv.installed_at DESC, s.pack_version_id`;
  const forbidden = new Set(
    sources.filter((s) => s.redistribution === "forbidden").map((s) => s.key as string),
  );
  const attrs = await sql<
    { key: string; label: string; value_type: string; unit: string | null; public: boolean }[]
  >`
    SELECT key, label, value_type, unit, public FROM attribute_defs`;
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

  const chunks = new Map<string, Map<string, ChunkFeature[]>>();
  const areas: ReleaseArea[] = [];
  /** What each area publishes itself, by entity id: the background never draws it again. */
  const areaDrawn = new Map<string, Set<string>>();
  // The stretch zones of each area's home streets, by street id: the background leaves out what they draw.
  const areaZones = new Map<string, Map<string, string[]>>();
  const counts: PublishResult["areas"] = [];
  /** Each placed feature; a pole keeps whether it was placed from inside an area, so a later area can complete it. */
  const placed = new Map<
    string,
    {
      feature: ChunkFeature;
      inside: boolean;
      cid: string;
      street?: (typeof drawnStreets)[number];
      /** The areas and zone polygons that cut this line, so a later area re-cuts it once from the whole road. */
      masks: { areas: string[]; zones: string[] };
    }
  >();
  /** Trees, poles and hydrants moved off the pavement, and those left out of the release (by layer and stable key). */
  const moved = new Set<string>();
  const leftOut = new Set<string>();
  // Buildings whose service drop a person removed: never counted as too far from a pole.
  const removedDrops = new Set<string>();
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
    const sel = a.selector as { layer: string; where: Where; buffer_m: number };
    const selLayer = layers.find((l) => l.key === sel.layer);
    if (!selLayer) throw new Error(`area ${a.slug} selects from unknown layer ${sel.layer}`);
    // Attribute conditions are evaluated in code against resolved values, the same function ingest uses.
    const geo = await cutArea(
      sql,
      a as unknown as AreaRow,
      await resolvedCandidates(sql, townId, selLayer.entity_kind),
    );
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
      const isPole = l.render?.recipe === "pole";
      // A published home's own street is published too: the stretch its front walk ends at, with the
      // rest of the road where the area already has it. Other roads are cut at the area's edge.
      const zoneIds: string[] = [];
      const zoneGeoms: string[] = [];
      if (l.render?.recipe === "ribbon" && l.geometry_type === "line" && areaWalkEnds.length) {
        const near = await sql<{ id: string; zone: string }[]>`
          SELECT DISTINCT ON (ends.i) e.id::text AS id,
            ST_AsGeoJSON(ST_Buffer(ends.p::geography, ${STREET_STRETCH_M})::geometry) AS zone
          FROM (SELECT t.i, ST_SetSRID(ST_MakePoint(t.lon, t.lat), 4326) AS p
            FROM unnest(${areaWalkEnds.map((x) => x[0])}::float8[], ${areaWalkEnds.map((x) => x[1])}::float8[])
              WITH ORDINALITY AS t(lon, lat, i)) ends
          JOIN resolved_geometry rg ON ST_DWithin(rg.geom::geography, ends.p::geography, ${STREET_SEARCH_M})
          JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId} AND e.kind = ${l.entity_kind}
          ORDER BY ends.i, ST_Distance(rg.geom::geography, ends.p::geography), e.stable_key`;
        for (const n of near) {
          zoneIds.push(n.id);
          zoneGeoms.push(n.zone);
          zonesHere.set(n.id, [...(zonesHere.get(n.id) ?? []), n.zone]);
        }
      }
      // Whole polygons and points, by a point on their surface; lines are cut at the area edge,
      // so a walk ends where the published area ends.
      const rows = (
        await sql<
          {
            id: string;
            stable_key: string;
            geom: string;
            flags: unknown;
            method: string;
            confidence: string;
            source_key: string | null;
            inside: boolean;
            suppressed: boolean;
          }[]
        >`
        SELECT e.id, e.stable_key, e.suppressed_by IS NOT NULL AS suppressed, rg.flags, rg.method, rg.confidence, rg.source_key,
          ST_AsGeoJSON(CASE WHEN ${l.geometry_type} = 'line' THEN ST_Intersection(rg.geom, ca.area) ELSE rg.geom END) AS geom,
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
        ORDER BY e.stable_key`
      ).filter((r) => !policy.hidden.has(r.id) && !r.suppressed);
      perLayer[l.key] = rows.length;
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
          CROSS JOIN LATERAL (SELECT (ST_Dump(ST_LineMerge(ST_CollectionExtract(
            ST_Intersection(rg.geom, ST_Union(ca.area, zn.z)), 2)))).geom AS g) parts
          CROSS JOIN LATERAL (SELECT d.geom AS g FROM ST_Dump(ST_CollectionExtract(rg.geom, 2)) d
            ORDER BY ST_Distance(d.geom, parts.g) LIMIT 1) src
          CROSS JOIN LATERAL (SELECT CASE WHEN ST_LineLocatePoint(src.g, ST_LineInterpolatePoint(parts.g, 0.25))
              > ST_LineLocatePoint(src.g, ST_LineInterpolatePoint(parts.g, 0.75)) THEN ST_Reverse(parts.g) ELSE parts.g END AS g) oriented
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
      }[] = [];
      const capped = policy.capped;
      // Chunked: a town can hold more wired poles than one statement can bind.
      for (let i = 0; i < ids.length; i += 5000) {
        const part = ids.slice(i, i + 5000);
        vals.push(
          ...(await sql<(typeof vals)[number][]>`
            SELECT r.entity_id, r.key, r.value, r.method, r.confidence, r.source_key, r.entries,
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
        if (r.source_key && forbidden.has(r.source_key)) continue;
        // The stretch only ever adds to the road cut to the area: if it leaves no line, the cut stands.
        let geom = JSON.parse(stretched.get(r.id) ?? r.geom);
        if (stretched.has(r.id) && !linesOf(geom ?? { type: "" }).some((ln) => ln.length >= 2))
          geom = JSON.parse(r.geom);
        if (!geom || (geom.type === "GeometryCollection" && !geom.geometries?.length)) continue;
        if (l.geometry_type === "line") {
          // A line cut to the area keeps its lines only; a touch at one point leaves nothing to publish.
          const lines = linesOf(geom).filter((ln) => ln.length >= 2);
          if (!lines.length) continue;
          if (geom.type !== "LineString" && geom.type !== "MultiLineString")
            geom = { type: "MultiLineString", coordinates: lines };
        }
        // What cut this road in this area: the area, and the zones asked for by walk ends.
        const masks = {
          areas: [a.id as string],
          zones: zoneGeoms.filter((_, i) => zoneIds[i] === r.id),
        };
        const props: ChunkFeature["properties"] = { _id: r.id, _kind: l.entity_kind, _p: {} };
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
        }
        const flags: Record<string, unknown> = { ...((r.flags as object) ?? {}) };
        // An outline older than the house may show the one before it: drawn as an estimate, never measured.
        props._p._geometry =
          flags.currency === "possibly_outdated"
            ? ["estimated", "low", r.source_key]
            : [r.method as never, r.confidence as never, r.source_key];
        if (poleSpans && !r.inside) {
          // Outside the area: keep only the spans chosen above.
          const keep = poleSpans.get(r.id)!;
          trimSpans(props, keep);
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
        areaIds.add(prev ? prev.cid : chunkOf(geom, P, chunkSize));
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
                  ST_Intersection(rg.geom, mask.m), 2)))).geom AS g) parts
                CROSS JOIN LATERAL (SELECT d.geom AS g FROM ST_Dump(ST_CollectionExtract(rg.geom, 2)) d
                  ORDER BY ST_Distance(d.geom, parts.g) LIMIT 1) src
                CROSS JOIN LATERAL (SELECT CASE WHEN ST_LineLocatePoint(src.g, ST_LineInterpolatePoint(parts.g, 0.25))
                    > ST_LineLocatePoint(src.g, ST_LineInterpolatePoint(parts.g, 0.75)) THEN ST_Reverse(parts.g) ELSE parts.g END AS g) oriented
                WHERE rg.entity_id = ${r.id}`;
              const merged = m?.geom ? linesOf(JSON.parse(m.geom)).filter((ln) => ln.length >= 2) : [];
              const all = merged.length
                ? merged.map((ln) => ln.map(([x, y]) => [round7(x!), round7(y!)]))
                : [...have, ...add];
              prev.feature.geometry = {
                type: "MultiLineString",
                coordinates: all,
              } as ChunkFeature["geometry"];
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
        const cid = chunkOf(geom, P, chunkSize);
        const street = l.render?.recipe === "ribbon" ? { props, geom } : undefined;
        placed.set(placeKey, { feature, inside: r.inside, cid, street, masks });
        if (l.render?.recipe === "building") {
          drawnBuildings.push(props.house);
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

  let bytes = 0;
  // Nothing is written until every file has passed the canary scan: each goes through the firewall here
  // and waits in memory.
  const emitted = new Map<string, EmittedBlob>();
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
    ...new Set(drawn.filter((l) => l.render?.recipe === "ribbon").map((l) => l.entity_kind)),
  ];
  const roadPairs: RoadPair[] = (
    await sql<{ drawn: string; recorded: number[][][] | null }[]>`
      SELECT ST_AsGeoJSON(rg.geom) AS drawn, rg.flags -> 'road_place' -> 'recorded' AS recorded
      FROM resolved_geometry rg JOIN entities e ON e.id = rg.entity_id AND e.town_id = ${townId}
      WHERE e.kind IN ${sql(roadKinds.length ? roadKinds : [""])}`
  ).map((x) => {
    const drawn = toLocalLines(JSON.parse(x.drawn));
    return { drawn, recorded: x.recorded ? toLocalLines(x.recorded) : drawn };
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
          const apron = apronAfterShift(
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
  const ground = cutGround({ chunkSize, ids: [...chunks.keys()], P, originH, grids, bases, fillBox: true });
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
      const { file, dropped, kept } = buildBackdrop({
        ...input,
        ...(ground && ground.chunks.size ? { originH } : {}),
      });
      areas[i]!.backdrop = await put(file, "mesh", [
        ...kept.buildings,
        ...kept.trees,
        ...kept.woods,
        ...kept.roads,
      ]);
      log?.(`area ${a.slug}: background ${areas[i]!.backdrop!.bytes} bytes, ${dropped} left out`);
    } catch (e) {
      log?.(`area ${a.slug}: no background (${e instanceof Error ? e.message : e})`);
    }
  }
  const index: ChunkIndex[] = [];
  for (const cid of [...new Set([...chunks.keys(), ...(ground?.chunks.keys() ?? [])])].sort((a, b) =>
    a.localeCompare(b),
  )) {
    const entry: ChunkIndex = { id: cid, bounds: chunkBounds(cid, P, chunkSize), layers: {} };
    for (const [lk, features] of [...(chunks.get(cid) ?? [])].sort(([a], [b]) => a.localeCompare(b))) {
      const chunk = applyPrivacyFirewall(policy, { type: "FeatureCollection", layer: lk, features } as Chunk);
      entry.layers[lk] = { ...(await put(chunk, "live")), count: chunk.features.length };
    }
    const g = ground?.chunks.get(cid);
    if (g) entry.ground = await put(g);
    index.push(entry);
  }

  const usedKeys = new Set<string>();
  for (const l of layers) for (const k of l.inspect?.rows ?? []) usedKeys.add(k);
  const [{ seq }] =
    (await sql`SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM releases WHERE town_id = ${townId}`) as unknown as [
      { seq: number },
    ];
  const releaseId = crypto.randomUUID();
  const features =
    await sql`SELECT feature_id, settings FROM town_features WHERE town_id = ${townId} AND enabled ORDER BY feature_id`;
  const allEnds = [...walkEndsOf.values()]
    .flat()
    .map(([lon, lat]) => P.toLocal(lon, lat, 0).slice(0, 2) as [number, number]);
  const defaultSurface = Number(settings["estimate.road_surface_m"]) || 7;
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
    reach_m: streetReach(props, defaultSurface),
    surface_m:
      typeof props["road.surface_width_m"] === "number" ? props["road.surface_width_m"] : defaultSurface,
    walk_left_m: typeof props["road.sidewalk_left_m"] === "number" ? props["road.sidewalk_left_m"] : 0,
    walk_right_m: typeof props["road.sidewalk_right_m"] === "number" ? props["road.sidewalk_right_m"] : 0,
  }));
  const manifest = ReleaseManifest.parse({
    schema: RELEASE_SCHEMA,
    town: { id: town.id, slug: town.slug, name: town.name },
    release: { id: releaseId, seq, created_at: new Date().toISOString() },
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
    chunks: index,
    ground: ground?.summary,
    features: features.map((f) => ({ id: f.feature_id, settings: f.settings })),
    settings: Object.fromEntries(Object.entries(settings).filter(([k]) => !k.startsWith("estimate."))),
    attribution: attributionOf(
      (sources as unknown as (SourceRow & { current: boolean })[]).filter((s) => s.current),
      forbidden,
    ),
    packs: versions.map((v) => ({ name: v.name, version: v.version, precedence: v.precedence })),
    quality: {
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
  // The highest world event number this release carries: the floor every later allocation stays above,
  // taken also from OPENTOWN_HIGH_WATER_SEQ when the database was restored from an older backup.
  const [{ hw }] = (await sql`SELECT GREATEST(
      (SELECT max(seq) FROM world_events WHERE town_id = ${townId}),
      (SELECT max(high_water_seq) FROM releases),
      ${envHighWaterSeq()}::bigint, 0)::text AS hw`) as unknown as [{ hw: string }];
  // Last gate before anything is written or flipped: no hidden entity and no erased value in any file.
  const blobs = [...emitted.values()];
  runCanaryScan(blobs, { hiddenIds: policy.hidden, redactor });
  for (const b of blobs) await store.put(`data/blobs/${b.hash}.json`, b.text, "application/json");
  await sql.begin(async (tx) => {
    await tx`UPDATE releases SET status = 'superseded' WHERE town_id = ${townId} AND status = 'live'`;
    await tx`INSERT INTO releases (id, town_id, seq, resolve_run_id, engine_schema, manifest_sha256, manifest_url, status, high_water_seq)
      VALUES (${releaseId}, ${townId}, ${seq}, ${run.id}, ${RELEASE_SCHEMA}, ${ref.sha256}, ${ref.url}, 'live', ${hw}::bigint)`;
    await recordArtifactEntities(tx as unknown as Sql, townId, blobs, hw);
    for (const v of versions)
      await tx`INSERT INTO release_packs (release_id, pack_version_id, precedence) VALUES (${releaseId}, ${v.id}, ${v.precedence})`;
    await tx`UPDATE towns SET live_release_id = ${releaseId}, status = 'published' WHERE id = ${townId}`;
  });
  await store.put(
    `data/${town.slug}/live.json`,
    JSON.stringify({ town: town.slug, seq, manifest: ref, high_water_seq: Number(hw) }),
    "application/json",
  );
  return { seq, releaseId, manifestUrl: ref.url, areas: counts, bytes };
}

/** Takes a town off the web: its pointer says withdrawn and no release is live. */
export async function withdrawTown(sql: Sql, townId: string, store: Store): Promise<void> {
  const [town] = await sql`SELECT slug FROM towns WHERE id = ${townId}`;
  if (!town) throw new Error(`no town ${townId}`);
  await store.put(
    `data/${town.slug}/live.json`,
    JSON.stringify({ town: town.slug, withdrawn: true }),
    "application/json",
  );
  await sql.begin(async (tx) => {
    await tx`UPDATE releases SET status = 'superseded' WHERE town_id = ${townId} AND status = 'live'`;
    await tx`UPDATE towns SET live_release_id = NULL, status = 'withdrawn' WHERE id = ${townId}`;
  });
}

/** Published areas from the town's active pack versions only: the same set publish uses. */
export async function publishedAreaCount(sql: Sql, townId: string): Promise<number> {
  const [r] = await sql`SELECT count(*)::int AS n FROM coverage_areas ca
    JOIN town_packs tp ON tp.town_id = ca.town_id AND tp.active_version_id = ca.pack_version_id AND tp.enabled
    JOIN pack_versions v ON v.id = ca.pack_version_id AND v.status <> 'revoked'
    WHERE ca.town_id = ${townId} AND ca.published`;
  return r!.n as number;
}

function centroidOf(geom: { type: string; coordinates: unknown }): [number, number] {
  const pts: number[][] = [];
  const walk = (c: unknown) => {
    if (Array.isArray(c) && typeof c[0] === "number") pts.push(c as number[]);
    else if (Array.isArray(c)) for (const x of c) walk(x);
  };
  walk(geom.coordinates);
  const lon = pts.reduce((s, p) => s + p[0]!, 0) / pts.length;
  const lat = pts.reduce((s, p) => s + p[1]!, 0) / pts.length;
  return [lon, lat];
}

function chunkOf(
  geom: { type: string; coordinates: unknown },
  P: ReturnType<typeof projector>,
  size: number,
): string {
  const [lon, lat] = centroidOf(geom);
  const [e, n] = P.toLocal(lon, lat, 0);
  return `${Math.floor(e / size)}_${Math.floor(n / size)}`;
}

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
