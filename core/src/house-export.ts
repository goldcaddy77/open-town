// `opentown house export`: one building of a town as a `HouseFile`, made from the same claims, values and
// settings the estimate step composes from, through the same steps (`houseStepInput`, `houseParts`).
import { floorHeightM, type HouseFile, hasBlocks, projector } from "@opentown/contracts";
import { type HomesValue, homeIds, houseParts, type PlanSource } from "./compose/estimate-house";
import type { Sql } from "./db";
import {
  type EstimateInput,
  type HouseContext,
  houseContext,
  houseGuess,
  houseStepInput,
  palettePick,
} from "./estimators";
import { forbiddenSources, houseClaimsOf, sizeOf, townSettings } from "./resolve";

type Building = EstimateInput["buildings"][number];

interface Candidate {
  id: string;
  stable_key: string;
  home: string;
}

/** The building and home a label names: `KEY/HOME`, a building's key, or a home id only one building has. */
async function findHome(sql: Sql, townId: string, label: string): Promise<Candidate> {
  const rows = await sql<{ id: string; stable_key: string; homes: unknown }[]>`
    SELECT e.id, e.stable_key, r.value AS homes FROM entities e
    JOIN resolved f ON f.entity_id = e.id AND f.key = 'frame.front_bearing_deg'
    LEFT JOIN resolved r ON r.entity_id = e.id AND r.key = 'homes'
    WHERE e.town_id = ${townId} ORDER BY e.stable_key`;
  const found: Candidate[] = [];
  for (const r of rows) {
    const list = (r.homes as HomesValue | null)?.homes;
    const ids = list?.length ? homeIds(list) : ["main"];
    for (const home of ids) {
      if (
        label === `${r.stable_key}/${home}` ||
        label === home ||
        (label === r.stable_key && ids.length === 1)
      )
        found.push({ id: r.id, stable_key: r.stable_key, home });
    }
  }
  if (!found.length) throw new Error(`no home ${label} in town ${townId}`);
  if (found.length > 1)
    throw new Error(
      `home ${label} is in ${found.length} buildings; name one as KEY/HOME: ${found.map((f) => `${f.stable_key}/${f.home}`).join(", ")}`,
    );
  return found[0]!;
}

export async function exportHouse(sql: Sql, townId: string, label: string): Promise<HouseFile> {
  const target = await findHome(sql, townId, label);
  const [town] = await sql<{ origin_lon: number; origin_lat: number }[]>`
    SELECT origin_lon, origin_lat FROM towns WHERE id = ${townId}`;
  const P = projector({ lon: town!.origin_lon, lat: town!.origin_lat, h_m: 0 });
  const [fp] = await sql<{ ring: string }[]>`
    SELECT ST_AsGeoJSON(ST_ExteriorRing(ST_GeometryN(ST_Multi(rg.geom), 1))) AS ring
    FROM resolved_geometry rg WHERE rg.entity_id = ${target.id} AND rg.role = 'footprint' LIMIT 1`;
  if (!fp) throw new Error(`building ${target.stable_key} has no footprint`);
  const ring = (JSON.parse(fp.ring).coordinates as [number, number][]).map(
    ([lon, lat]) => P.toLocal(lon, lat, 0).slice(0, 2) as [number, number],
  );
  const forbidden = await forbiddenSources(sql, townId);
  const rows = await sql<{ key: string; value: unknown; method: string; source_id: string | null }[]>`
    SELECT r.key, r.value, r.method, c.source_id FROM resolved r
    LEFT JOIN claims c ON c.id = r.claim_id WHERE r.entity_id = ${target.id}`;
  const values: Record<string, unknown> = {};
  const finish: Record<string, unknown> = {};
  const methods: Record<string, never> = {};
  for (const r of rows) {
    if (r.key === "house") continue;
    values[r.key] = r.value;
    methods[r.key] = r.method as never;
    if (!(r.source_id && forbidden.has(r.source_id))) finish[r.key] = r.value;
  }
  const building: Building = {
    entity_id: target.id,
    stable_key: target.stable_key,
    ring,
    front_bearing_deg: null,
    values,
    finish_values: finish,
    methods,
  };
  // The plans the town has, with the claims on them, as the estimate step is given them.
  const planRows = await sql<{ id: string; stable_key: string; size: unknown }[]>`
    SELECT e.id, e.stable_key, r.value AS size FROM entities e
    LEFT JOIN resolved r ON r.entity_id = e.id AND r.key = 'plan.size'
    WHERE e.town_id = ${townId} AND e.kind = 'house_plan' ORDER BY e.stable_key`;
  const plans: PlanSource[] = planRows.map((p) => ({
    entity_id: p.id,
    stable_key: p.stable_key,
    size: sizeOf(p.size),
  }));
  const ctx: HouseContext = houseContext({
    settings: {},
    buildings: [],
    house_claims: await houseClaimsOf(sql, townId),
    plans,
    frame: P,
  });
  // The palette's finishes are not stored: the estimate step guesses them from the key, so the export does too.
  const settings = await townSettings(sql, townId);
  const { foundation: foundationSet, guess } = houseGuess(settings);
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const eave = num(values["height.eave_elevation_m"]);
  // As the estimate step does: a low house with blocks sits lower.
  const foundation =
    eave === null
      ? foundationSet
      : floorHeightM(
          foundationSet,
          eave - (num(values["height.base_elevation_m"]) ?? 0),
          hasBlocks(values["form.blocks"]),
        );
  const year = typeof values["built.year"] === "number" ? (values["built.year"] as number) : null;
  const guessed = new Set<string>();
  for (const [k, val] of Object.entries(
    palettePick(settings, target.stable_key, year, values["building.style"]),
  ))
    if (values[k] === undefined) {
      values[k] = val;
      finish[k] = val;
      guessed.add(k);
    }
  const prepared = houseStepInput(building, ctx, values, guessed, foundation, guess);
  if (!prepared) throw new Error(`building ${target.stable_key} has no front, so no house`);
  const p = houseParts(prepared.input);
  return {
    box: {
      width_m: p.box.width_m,
      depth_m: p.box.depth_m,
      ...(p.box.finishes ? { finishes: p.box.finishes as never } : {}),
    },
    frames: p.frames,
    own: p.own as never,
    plans: p.plans as never,
    refs: p.refs as never,
    mirrors: p.mirrors as never,
    previous_plans: {},
  };
}
