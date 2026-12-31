// Draws a House for the scene book with the live town's own code: the shell and roof the `building` recipe draws
// (`houseShell`, `buildShells`) and each part by `buildHouse` and its part builders, with no renderer and no
// browser, so a box with no database can prove it. A part kind with no builder yet is listed as not drawn and is
// never replaced by a box. Frames follow docs/house.md: on each side `u` runs left to right as seen from outside,
// `v` up from the first floor. Local metres: right-handed like the engine: x along the front (right as seen from
// the street), y up, the front wall at z = 0 facing +z, so the body fills z from -depth to 0.
import type { House, Part } from "@opentown/contracts";
import { buildShells, ROOF, TRIANGLE_FLOATS } from "../../oc/building-geometry.mjs";
import { FOOT_M } from "../adapters/frame";
import { buildHouse, type HouseBuilt } from "../house/build";
import { setBackOutline } from "../house/outline";
import { BUILDERS } from "../house/parts";
import { FLOOR_M } from "../house/parts/porch";
import { houseShell } from "../house/shell";
import type { RoofForm } from "../recipes/building-form";
import { type Level, SMALL } from "./level";

export { type Level, SMALL };

export interface HouseBox {
  width_m: number;
  depth_m: number;
  height_m: number;
}
export interface Placed {
  /** Where the house's front left corner sits, local metres (x, z). */
  at: [number, number];
  yaw_deg: number;
}
export type Vec3 = [number, number, number];

/** The lowest metre a part reaches, relative to the first floor: stairs down to the ground, floors under `v`. */
export function partLow(part: Part): number {
  if (!("v" in part) || typeof part.v !== "number") return 0;
  if (part.kind === "steps") return part.v - part.rise_m;
  if (part.kind === "porch" || part.kind === "deck") return part.v - FLOOR_M;
  return part.v;
}

/** The kinds `buildHouse` reads itself, so they need no builder. */
const HANDLED = new Set<string>(["side", "finish"]);

/** The part kinds of a house that have no builder yet, sorted. They are named, never drawn as a box. */
export function undrawnKinds(house: House): string[] {
  const kinds = new Set<string>();
  for (const { part } of house.parts)
    if (!HANDLED.has(part.kind) && !BUILDERS[part.kind as keyof typeof BUILDERS]) kinds.add(part.kind);
  return [...kinds].sort();
}

/** One drawn piece: the triangles (three corners each), and a colour per corner where the builder gave one. */
export interface Group {
  kind: string;
  tris: Vec3[];
  /** Red, green and blue per corner, 0 to 1; absent for the shell, whose colour is the viewer's to give. */
  col?: Vec3[];
}

/** How a scene house stands to the roof: a pitched roof rises a quarter of the shorter side above the eave. */
function topOf(house: House, b: HouseBox): number {
  const roof = house.parts.find(({ part }) => part.kind === "roof")?.part;
  const pitched = roof?.kind === "roof" && roof.form !== "flat";
  return b.height_m + (pitched ? Math.min(b.width_m, b.depth_m) / 4 : 0);
}

/**
 * The house as `buildHouse` builds it in a box scene: the footprint is the box, its front on the south edge
 * (north = 0) facing south (so local x is east and z is south), the first floor at 0 unless a home carries its own
 * frame, the homes sharing the front evenly.
 */
export function buildSceneHouse(
  house: House,
  b: HouseBox,
  level: Level = 0,
  lowPower = false,
): { built: HouseBuilt; solid: ReturnType<typeof houseShell> } | null {
  const bearing = 180;
  // Porches that set their wall back cut the box, as in the building recipe.
  const ring = setBackOutline(
    [
      [0, 0],
      [b.width_m, 0],
      [b.width_m, b.depth_m],
      [0, b.depth_m],
    ],
    bearing,
    house,
  );
  const roof = house.parts.find(({ part }) => part.kind === "roof")?.part;
  const estimate: RoofForm = roof?.kind === "roof" && roof.form !== "flat" ? "gable" : "flat";
  const top = topOf(house, b);
  const solid = houseShell({
    ring,
    eave_m: b.height_m,
    top_m: top,
    roof: estimate,
    ridge_bearing_deg: null,
    house,
    front_bearing_deg: bearing,
  });
  const n = house.homes.length;
  const built = buildHouse({
    ring,
    bearing_deg: bearing,
    house,
    frames: Object.fromEntries(
      house.homes.map((h, i) => [
        h.home,
        { u0_m: (i * b.width_m) / n, width_m: b.width_m / n, first_floor_m: 0, exposed: h.exposed },
      ]),
    ),
    foundation_m: 0,
    wall_height_m: b.height_m,
    top_m: top,
    roof: solid.roof,
    level,
    lowPower,
  });
  return built ? { built, solid } : null;
}

/** Rounded to a millimetre; `|| 0` turns -0 into 0. */
const mm = (v: number) => Math.round(v * 1000) / 1000 || 0;

export interface SceneMesh {
  groups: Group[];
  /** Part kinds with no builder yet. */
  notDrawn: string[];
  /** Everything `buildHouse` refused or the house carried: a part on a party wall, a window across a corner. */
  issues: number;
}

/** The triangles of a house grouped by what drew them: the shell's `wall` and `roof` first, then each part. */
export function sceneMesh(
  house: House,
  b: HouseBox,
  placed: Placed = { at: [0, 0], yaw_deg: 0 },
  level: Level = 0,
  lowPower = false,
): SceneMesh {
  const notDrawn = undrawnKinds(house);
  const made = buildSceneHouse(house, b, level, lowPower);
  if (!made) return { groups: [], notDrawn, issues: house.issues.length };
  const { built, solid } = made;
  const a = (placed.yaw_deg * Math.PI) / 180;
  const [s, c] = [Math.sin(a), Math.cos(a)];
  const put = (x: number, y: number, z: number): Vec3 => [
    mm(placed.at[0] + x * c + z * s),
    mm(y),
    mm(placed.at[1] - x * s + z * c),
  ];
  const groups: Group[] = [];

  // The shell: the carried builder's walls and roof, which draw no window or door of their own on a described house.
  const shell = buildShells([
    {
      row: 0,
      model: solid.model,
      building: true,
      stories: undefined,
      modern: false,
      doors: [],
      forceBlank: () => true,
    },
  ]);
  const v = shell.vertices as Float32Array;
  const walls: Vec3[] = [];
  const roofs: Vec3[] = [];
  for (let t = 0; t < shell.surfaces.length; t++)
    for (let j = 0; j < 3; j++) {
      const o = t * TRIANGLE_FLOATS + j * 6;
      (shell.surfaces[t] === ROOF ? roofs : walls).push(
        put(v[o]! * FOOT_M, v[o + 1]! * FOOT_M, v[o + 2]! * FOOT_M),
      );
    }
  groups.push({ kind: "wall", tris: walls }, { kind: "roof", tris: roofs });

  // The parts, one group each, in the order they were drawn.
  const m = built.mesh;
  const byTag = new Map<number, Group>();
  for (let t = 0; t < m.tags.length; t++) {
    const tag = m.tags[t]!;
    let g = byTag.get(tag);
    if (!g) {
      g = { kind: built.drawn[tag]!.part.kind, tris: [], col: [] };
      byTag.set(tag, g);
    }
    for (let j = 0; j < 3; j++) {
      const i = (t * 3 + j) * 3;
      g.tris.push(put(m.pos[i]!, m.pos[i + 1]!, m.pos[i + 2]!));
      g.col!.push([m.col[i]!, m.col[i + 1]!, m.col[i + 2]!]);
    }
  }
  groups.push(...[...byTag.entries()].sort(([x], [y]) => x - y).map(([, g]) => g));
  return { groups: groups.filter((g) => g.tris.length > 0), notDrawn, issues: built.issues.length };
}

/** The triangles of a house grouped by the part kind that made them (`wall` and `roof` are the shell). */
export function houseGroups(
  house: House,
  b: HouseBox,
  placed?: Placed,
  level: Level = 0,
  lowPower = false,
): Group[] {
  return sceneMesh(house, b, placed, level, lowPower).groups;
}

/** Every triangle of a house, three corners each, placed in the scene and rounded to a millimetre. */
export function houseTriangles(
  house: House,
  b: HouseBox,
  placed?: Placed,
  level: Level = 0,
  lowPower = false,
): Vec3[] {
  return houseGroups(house, b, placed, level, lowPower).flatMap((g) => g.tris);
}
