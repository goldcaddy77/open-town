// The `building` recipe: measured footprint and heights, an estimated or recorded roof form, and
// facade textures by wall material. Each building sits on its own ground, so heights are measured
// from its base. Built with the carried shell builder, which keeps per-building triangle ranges.
import { type ChunkFeature, House, hasBlocks, type RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { BLANK, buildShells, ROOF, TRIANGLE_FLOATS } from "../../oc/building-geometry.mjs";
import { FACADE_KINDS } from "../../oc/facades.js";
import { FOOT_M, toEngine } from "../adapters/frame";
import type { PickedPart } from "../feature";
import { type Pt as GroundPt, insidePolygon } from "../ground";
import { type BlockIssue, type LocalBlock, largestBlock, readBlocks } from "../house/blocks";
import { buildHouse, type HouseBuilt } from "../house/build";
import { Mesher } from "../house/mesh";
import { buildModels, modelDrive, type PlacedModel } from "../house/model";
import { setBackOutline } from "../house/outline";
import { houseShell } from "../house/shell";
import { partEstimated, partSentence, partTitle } from "../house/words";
import type { TilePattern } from "../materials";
import { layerIndex, ROOF_LAYER } from "../render/atlas";
import { chunkDepthMaterial, chunkGeometry, chunkMaterial } from "../render/chunk-mesh";
import { compactNormals, unitBytes } from "../render/compact";
import { facadeTextures } from "../render/facade-atlas";
import { sharedUniforms } from "../render/shared";
import { eraTile } from "../render/tile-era";
import { ALIVE, createTimeTextures, eraFlags, packVersions, type Version } from "../render/time-texture";
import { windowGlassMaterial } from "../render/window-glass";
import { CELL_M, cellKey } from "../scene/detail";
import type { Level } from "../scene/level";
import {
  shellColours,
  splitAtHeights,
  surfaceMaterial,
  surfaceTileSize,
  surfaceUVs,
  wallPattern,
} from "../surface";
import { BufferPool, buildChunk, type Triangles } from "../worker/chunk-builder";
import type { RoofForm } from "./building-form";
import { entranceMeshSteps } from "./entrances";
import { type Door, floorOf, skirtOf } from "./footing";
import { HouseLevels, type LevelledHouse } from "./house-levels";
import { ShellLevels } from "./shell-levels";
import { inSlices, TRIANGLE_SLICE } from "./slices";
import {
  type Built,
  type Deferred,
  type DeferredJob,
  defineSteppedRecipe,
  num,
  type Obstacle,
  type RecipeContext,
  type RecipeStep,
  ringsOf,
  type Solid,
} from "./types";

/** The texture-array layer of a surface: the single-path renderer reads this instead of a material per batch. */
export function surfaceLayer(kind: string, variant: number, surface: number): number {
  return surface === ROOF ? ROOF_LAYER : layerIndex(kind, variant, surface === BLANK);
}

/** A recorded wall colour needs the light base; an estimated one keeps the per-building variety. */
export function facadeVariant(kind: string, color: unknown, method: unknown, hash: number): number {
  return typeof color === "string" && HEX.test(color) && method !== "estimated"
    ? (LIGHT_VARIANT[kind] ?? 0)
    : hash % 4;
}

const ROOF_FORMS = new Set<RoofForm>(["flat", "gable", "hip", "shed"]);
// A stated wall colour tints the texture, so it needs a light base: the painted variants would turn it muddy.
const LIGHT_VARIANT: Record<string, number> = { brick: 3, wood: 0, stucco: 0, stone: 0, metal: 2, glass: 0 };
const HEX = /^#[0-9a-f]{6}$/i;
const color = (v: unknown, fallback: string) =>
  new THREE.Color(typeof v === "string" && HEX.test(v) ? v : fallback);

// Buffers for the merged arrays on this thread: the fallback when no worker starts. With a worker, the
// worker entry (installWorker) builds the cells' geometry instead.
const pool = new BufferPool();

/** Natural clay tones for a brick wall whose colour nobody stated; one is chosen from the building's stable id. */
const CLAY_HEXES = ["#a65a45", "#9c4f3c", "#b0644c", "#8a4636", "#b87358"];
/** The clay a brick tile takes when the stated colour is the legacy white of the pre-coloured brick textures. */
const BRICK_CLAY = new THREE.Color(CLAY_HEXES[0]!);
const clayHexOf = (hash: number): string => CLAY_HEXES[Math.abs(Math.trunc(hash)) % CLAY_HEXES.length]!;

/**
 * The clay a described brick house is drawn in when nobody stated its wall colour, else null. A colour on the
 * building, or a finish part that was seen, photographed or recorded, is stated; an estimated one is a
 * painted-wall guess.
 */
function unstatedClay(p: Record<string, any>, hash: number): string | null {
  if (p.house === undefined || p.house === null) return null;
  const finish = houseFinish(p, "wall");
  const stated =
    (typeof p["wall.color"] === "string" && HEX.test(p["wall.color"])) || (finish && !finish.estimated);
  if (stated) return null;
  const material = p["wall.material"] ?? finish?.material;
  return wallPattern(sidingOf({ ...p, "wall.material": material })) === "brick" ? clayHexOf(hash) : null;
}

function tileWall(
  c: THREE.Color,
  pattern: TilePattern | null,
  clay: string | null,
  method: unknown,
): THREE.Color {
  if (clay) return new THREE.Color(clay);
  // The legacy white of the pre-coloured brick textures, unless someone confirmed it.
  const legacy = method === undefined || method === null || method === "estimated";
  return pattern === "brick" && legacy && c.r > 0.9 && c.g > 0.9 && c.b > 0.9 ? BRICK_CLAY.clone() : c;
}

/** The doors drawn on a building, in the shell builder's units, so no window is drawn behind one. */
function doorsOf(
  f: ChunkFeature,
  ctx: RecipeContext,
): { x: number; y: number; half: number; nx?: number; ny?: number }[] {
  const p = f.properties;
  const list = Array.isArray(p["door.positions"])
    ? (p["door.positions"] as { position?: unknown; bearing_deg?: unknown }[])
    : [];
  const style = (p["door.style"] ?? {}) as { width_m?: number };
  const half = toEngine(Number.isFinite(style.width_m) ? style.width_m! : 1) / 2;
  const out: { x: number; y: number; half: number; nx?: number; ny?: number }[] = [];
  for (const d of list) {
    const pos = d?.position;
    if (!Array.isArray(pos) || !Number.isFinite(pos[0]) || !Number.isFinite(pos[1])) continue;
    const l = ctx.frame.toLocal(pos[0], pos[1], 0);
    const b = d?.bearing_deg;
    const facing =
      typeof b === "number" && Number.isFinite(b)
        ? { nx: Math.sin((b * Math.PI) / 180), ny: Math.cos((b * Math.PI) / 180) }
        : {};
    out.push({ x: toEngine(l[0]!), y: toEngine(l[1]!), half, ...facing });
  }
  return out;
}

/** The doors of a building as the footing reads them: town metres and the way each faces. */
function footingDoors(f: ChunkFeature, ctx: RecipeContext): Door[] {
  const list = f.properties["door.positions"];
  if (!Array.isArray(list)) return [];
  const out: Door[] = [];
  for (const d of list as { position?: unknown; bearing_deg?: unknown }[]) {
    const pos = d?.position;
    if (!Array.isArray(pos) || !Number.isFinite(pos[0]) || !Number.isFinite(pos[1])) continue;
    const l = ctx.frame.toLocal(pos[0], pos[1], 0);
    const b = d?.bearing_deg;
    out.push({ at: [l[0]!, l[1]!], bearing_deg: typeof b === "number" && Number.isFinite(b) ? b : null });
  }
  return out;
}

/** Whether a point is inside a polygon or within `tol` metres of it. */
function nearPolygon(poly: readonly GroundPt[], e: number, n: number, tol: number): boolean {
  if (insidePolygon(poly, e, n)) return true;
  return poly.some((a, i) => {
    const b = poly[(i + 1) % poly.length]!;
    const [dx, dn] = [b[0] - a[0], b[1] - a[1]];
    const len2 = dx * dx + dn * dn;
    const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((e - a[0]) * dx + (n - a[1]) * dn) / len2));
    return Math.hypot(e - (a[0] + dx * t), n - (a[1] + dn * t)) <= tol;
  });
}

/**
 * `buildShells` for a layer's inputs, a few at a time: each house's triangles are its own, so the layer's shells are
 * the houses' put end to end (a row's range is moved to where its triangles lie). Yields the triangles made, about
 * `TRIANGLE_SLICE` of them between turns.
 */
function* shellsSteps(inputs: unknown[]): Generator<
  RecipeStep,
  {
    rows: Map<number, { start: number; end: number }>;
    vertices: Float32Array;
    surfaces: Uint8Array;
    eaves: Float32Array;
  }
> {
  const rows = new Map<number, { start: number; end: number }>();
  const [vertices, surfaces, eaves]: [Float32Array[], Uint8Array[], Float32Array[]] = [[], [], []];
  let [made, told] = [0, 0];
  for (const input of inputs) {
    const one = buildShells([input]);
    for (const [row, r] of one.rows) rows.set(row, { ...r, start: r.start + made, end: r.end + made });
    vertices.push(one.vertices);
    surfaces.push(one.surfaces);
    eaves.push(one.eaves);
    made += one.surfaces.length;
    if (made - told >= TRIANGLE_SLICE) {
      yield { name: "layer triangles", units: made - told };
      told = made;
    }
  }
  if (made > told) yield { name: "layer triangles", units: made - told };
  const joined = <T extends Float32Array | Uint8Array>(parts: T[], make: (n: number) => T): T => {
    const out = make(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p as never, at);
      at += p.length;
    }
    return out;
  };
  return {
    rows,
    vertices: joined(vertices, (n) => new Float32Array(n)),
    surfaces: joined(surfaces, (n) => new Uint8Array(n)),
    eaves: joined(eaves, (n) => new Float32Array(n)),
  };
}

export const building = defineSteppedRecipe({
  name: "building",
  *steps(
    features: ChunkFeature[],
    spec: RenderSpec,
    ctx: RecipeContext,
  ): Generator<number | RecipeStep, Built> {
    const inputs: unknown[] = [];
    const looks: {
      kind: string;
      variant: number;
      wall: THREE.Color;
      roof: THREE.Color;
      /** The wall's tile, when the house is described and draws its own openings: its walls are tiles, not atlas layers. */
      pattern: TilePattern | null;
      /** Height of the eave above the floor, metres, where a pitched roof overhangs the walls. */
      eave: number | null;
    }[] = [];
    const owners: number[] = [];
    const solids: Solid[] = [];
    /** The roofs a flyer keeps out of: each footprint and its highest point above the datum. */
    const obstacles: Obstacle[] = [];
    /** Described houses whose parts are built after the first frame: where each stands (x and z, metres) and how to build it. */
    const pending: { at: [number, number]; make: () => LevelledHouse | null }[] = [];
    const memo = memoOf<LevelledHouse["built"] | null>();
    const models: PlacedModel[] = [];
    // Each building stands at the ground under its front door; a foundation reaches down to the ground round it.
    const stand = ctx.baseHeight ?? ctx.groundHeight;
    /** Foundations not yet made: they are the largest step of the layer, so they are built after the first frame, nearest first. */
    const skirtWaits: SkirtWait[] = [];
    const addSkirt = (ring: [number, number][], y: number, owner: number, open?: SkirtWait["open"]) =>
      skirtWaits.push({ ring, y, owner, open, at: centroid(ring) });
    // The floor height of each building's first footprint, where its doors and steps are set.
    const floors = new Map<number, number>();
    const lifts: number[] = [];
    for (const [i, f] of features.entries()) {
      const p = f.properties;
      const model = ctx.models?.get(p._id);
      if (model) {
        const [e, n] = ctx.frame.toLocal(model.spec.at[0], model.spec.at[1], 0);
        const ground = ctx.modelStands?.get(p._id) ?? stand(e, n);
        models.push({ owner: i, model, ground });
        // The walker still stops at the town's outline of it.
        const drive = modelDrive(model.spec, ctx.frame);
        for (const ring of ringsOf(f, ctx.frame))
          if (ring.length >= 4) {
            solids.push({ id: p._id, ring });
            const modelTop = num(f, spec, "top", "height.top_elevation_m");
            const modelBase = num(f, spec, "base", "height.base_elevation_m") ?? 0;
            obstacles.push({
              id: p._id,
              kind: "building",
              ring,
              top: ground + (modelTop === null ? 12 : Math.max(3, modelTop - modelBase)),
            });
            // No foundation closes the garage opening where the drive meets the house.
            const open = drive && ((e: number, n: number) => nearPolygon(drive.cut.polygon, e, n, 0.5));
            addSkirt(ring, ground, i, open || undefined);
          }
        continue;
      }
      const base = num(f, spec, "base", "height.base_elevation_m") ?? 0;
      const top = num(f, spec, "top", "height.top_elevation_m");
      const eave = num(f, spec, "eave", "height.eave_elevation_m");
      if (top === null) continue;
      const roof = (ROOF_FORMS.has(p["roof.form"] as RoofForm) ? p["roof.form"] : "flat") as RoofForm;
      const ridge =
        typeof p["roof.ridge_bearing_deg"] === "number" ? (p["roof.ridge_bearing_deg"] as number) : null;
      const outbuilding = p["structure.kind"] === "outbuilding";
      for (const town of ringsOf(f, ctx.frame)) {
        if (town.length < 4) continue;
        // A porch that sets its wall back takes itself out of the town's outline.
        const ring = notchedRing(p, town);
        // A building with blocks draws each as its own small building, in place of the one shell.
        const read = hasBlocks(p["form.blocks"])
          ? readBlocks(
              p["form.blocks"],
              (lon, lat) => {
                const l = ctx.frame.toLocal(lon, lat, 0);
                return [l[0]!, l[1]!];
              },
              town,
              ring,
            )
          : null;
        const blocks = read?.blocks.length ? read.blocks : undefined;
        // A `roof` part on the house overrides the estimated form and ridge; with none the shell is as before.
        const { model, roof: roofOf } = houseShell({
          ring,
          eave_m: (eave ?? top) - base,
          top_m: top - base,
          roof,
          ridge_bearing_deg: ridge,
          house: p.house,
          front_bearing_deg: p["frame.front_bearing_deg"],
          blocks,
        });
        if (!model.vertices.length) continue;
        const floorY = floorOf(ring, p["frame.front_bearing_deg"], stand, undefined, footingDoors(f, ctx));
        if (!floors.has(i)) floors.set(i, floorY);
        addSkirt(ring, floorY, i);
        const eaveM = (eave ?? top) - base;
        const foundation = ctx.settings["estimate.foundation_m"];
        const clay = unstatedClay(p, ctx.hash(p._id));
        // A described house's parts are built after the first frame; whether it is described is settled now,
        // because the shell draws no openings of its own for it.
        const withBlocks = { blocks, issues: read?.issues };
        const built = described(p);
        if (built) {
          const row = inputs.length;
          const lift = floorY;
          const [cx, cz] = centroid(ring);
          const make = (): LevelledHouse | null => {
            const all = memo(
              houseKey(
                p,
                ring,
                eaveM,
                top - base,
                roofOf,
                foundation,
                clay,
                ctx.lowPower,
                blocks,
                read?.issues,
              ),
              () => {
                const l0 = houseOf(
                  f,
                  ring,
                  eaveM,
                  top - base,
                  roofOf,
                  foundation,
                  0,
                  clay,
                  ctx.lowPower,
                  withBlocks,
                );
                const l1 = houseOf(
                  f,
                  ring,
                  eaveM,
                  top - base,
                  roofOf,
                  foundation,
                  1,
                  clay,
                  ctx.lowPower,
                  withBlocks,
                );
                // Level 2 draws no parts: an empty mesh, so the house is not parsed and framed a third time.
                const l2 = l1 ? { ...l1, mesh: new Mesher(), drawn: [] } : null;
                return l0 && l1 && l2 ? ([l0, l1, l2] as LevelledHouse["built"]) : null;
              },
            );
            return all
              ? {
                  owner: i,
                  key: String(p._id),
                  lift,
                  built: all,
                  parts: all.map((b) => pickedParts(b)) as LevelledHouse["parts"],
                  shellTriangles: shellOf.get(row)?.[0] ?? 0,
                  farShellTriangles: shellOf.get(row)?.[1] ?? 0,
                }
              : null;
          };
          pending.push({ at: [cx, cz], make });
        }
        const stories = typeof p.stories === "number" ? (p.stories as number) : undefined;
        inputs.push({
          row: inputs.length,
          model,
          building: !outbuilding,
          stories,
          modern: false,
          doors: doorsOf(f, ctx),
          // A described house draws its own windows and doors as parts: the shell carries no textured ones.
          forceBlank: built ? () => true : undefined,
        });
        owners.push(i);
        lifts.push(floorY);
        // An unstated finish is the house's own wall or roof finish, so the shell and its parts agree.
        const wallFinish = houseFinish(p, "wall");
        const roofFinish = houseFinish(p, "roof");
        const wallColor = p["wall.color"] ?? wallFinish?.color;
        const wallMaterial = p["wall.material"] ?? wallFinish?.material;
        const kind = FACADE_KINDS.includes(wallMaterial as string) ? (wallMaterial as string) : "wood";
        looks.push({
          kind,
          variant: facadeVariant(kind, wallColor, p._p?.["wall.color"]?.[0], ctx.hash(p._id)),
          wall: tileWall(
            color(wallColor, "#e8e4da"),
            built ? wallPattern(sidingOf({ ...p, "wall.material": wallMaterial })) : null,
            built ? clay : null,
            typeof p["wall.color"] === "string" && HEX.test(p["wall.color"])
              ? p._p?.["wall.color"]?.[0]
              : wallFinish?.method,
          ),
          // The stated roof colour tints the shingle tile.
          roof: color(p["roof.color"] ?? roofFinish?.color, "#4b4d52"),
          pattern: built ? wallPattern(sidingOf({ ...p, "wall.material": wallMaterial })) : null,
          eave: bandEave(blocks, roofOf.form, eaveM, top - base),
        });
        solids.push({ id: p._id, ring });
        obstacles.push({ id: p._id, kind: "building", ring, top: floorY + (top - base) });
      }
      yield 1;
    }
    const shells = yield* shellsSteps(inputs);
    // One merged geometry for every wall and roof of the layer: a facade layer, a version and a wall id per triangle.
    const v = shells.vertices as Float32Array;
    const rows = [...(shells.rows as Map<number, { start: number; end: number }>)];
    // Roofs, and the walls of a described house (which draws its own openings), are surface tiles at their real
    // size, tinted by the stated colour. The other walls keep their facade layer, windows and all.
    const tiled = (row: number, surface: number) => surface === ROOF || looks[row]!.pattern !== null;
    let count = 0;
    yield* inSlices(
      "layer triangles",
      rows,
      TRIANGLE_SLICE,
      ([row, r]) => {
        for (let t = r.start; t < r.end; t++) if (!tiled(row, shells.surfaces[t] as number)) count++;
      },
      ([, r]) => r.end - r.start,
    );
    // A house's wall and roof triangles are drawn at every level, so the speed page counts them in each.
    // Counted as drawn, after the walls are cut at each shaded band.
    const shellOf = new Map<number, [number, number]>();
    const tris = {
      position: new Float32Array(count * 9),
      uv: new Float32Array(count * 6),
      version: new Uint32Array(count),
      layer: new Uint32Array(count),
      wall: new Uint32Array(count),
      glass: new Uint8Array(count),
      shade: new Float32Array(count * 3),
    };
    const owner: number[] = [];
    const versions: Version[] = [];
    for (const [i, [row]] of rows.entries()) {
      const look = looks[row]!;
      const tint = (c: THREE.Color): [number, number, number, number] => {
        const { r, g, b } = c.getRGB({ r: 0, g: 0, b: 0 } as THREE.RGB, THREE.SRGBColorSpace);
        const byte = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 255);
        return [byte(r), byte(g), byte(b), 255];
      };
      // Version 2i is the walls, 2i + 1 the roof; every one stands from seq 0 on, at every era level.
      versions[i * 2] = { born: 0, died: ALIVE, wave: 0, flags: eraFlags(1), tint: tint(look.wall) };
      versions[i * 2 + 1] = { born: 0, died: ALIVE, wave: 0, flags: eraFlags(1), tint: tint(look.roof) };
    }
    /** The tile triangles by pattern, in metres: positions, vertex colours and the feature each belongs to. */
    const tileGroups = new Map<
      string,
      {
        pattern: TilePattern;
        cell: string;
        pos: number[];
        col: number[];
        owners: number[];
        /** The same group as drawn beyond 150 m: a wall is one flat face, not cut at each shaded band. */
        far: { pos: number[]; col: number[]; owners: number[] };
      }
    >();
    /** The 50 m cell of each shell input row, from the middle of its triangles: a cell is one mesh with its own bounds. */
    const cellOfRow = new Map<number, string>();
    yield* inSlices(
      "layer triangles",
      rows,
      TRIANGLE_SLICE,
      ([row, r]) => {
        let x = 0;
        let z = 0;
        for (let t = r.start; t < r.end; t++) {
          x += v[t * TRIANGLE_FLOATS]!;
          z += v[t * TRIANGLE_FLOATS + 2]!;
        }
        const k = Math.max(1, r.end - r.start);
        cellOfRow.set(row, cellKey((x / k) * FOOT_M, (z / k) * FOOT_M));
      },
      ([, r]) => r.end - r.start,
    );
    /** The cell of each triangle of the merged shell mesh. */
    const triCell: string[] = [];
    const addTiles = (
      pattern: TilePattern,
      pos: Float32Array,
      col: Float32Array,
      who: number,
      cell: string,
      /** The shape and colours beyond 150 m, where they differ from the near ones. */
      far: { pos: Float32Array; col: Float32Array } = { pos, col },
    ) => {
      const key = `${pattern}|${cell}`;
      let g = tileGroups.get(key);
      if (!g)
        tileGroups.set(
          key,
          (g = { pattern, cell, pos: [], col: [], owners: [], far: { pos: [], col: [], owners: [] } }),
        );
      for (const x of pos) g.pos.push(x);
      for (const x of col) g.col.push(x);
      for (let k = 0; k < pos.length; k += 9) g.owners.push(who);
      for (const x of far.pos) g.far.pos.push(x);
      for (const x of far.col) g.far.col.push(x);
      for (let k = 0; k < far.pos.length; k += 9) g.far.owners.push(who);
    };
    let n = 0;
    yield* inSlices(
      "layer triangles",
      rows,
      TRIANGLE_SLICE,
      ([row, range], i) => {
        const look = looks[row]!;
        const lift = lifts[row]!;
        const wallPos: number[] = [];
        const roofPos: number[] = [];
        let drawn = 0;
        let farDrawn = 0;
        for (let t = range.start; t < range.end; t++) {
          const surface = shells.surfaces[t] as number;
          const k = t * TRIANGLE_FLOATS;
          if (tiled(row, surface)) {
            const into = surface === ROOF ? roofPos : wallPos;
            for (let j = 0; j < 3; j++) {
              const o = k + j * 6;
              into.push(v[o]! * FOOT_M, v[o + 1]! * FOOT_M + lift, v[o + 2]! * FOOT_M);
            }
            continue;
          }
          for (let j = 0; j < 3; j++) {
            const o = k + j * 6;
            tris.position.set([v[o]!, v[o + 1]! + toEngine(lift), v[o + 2]!], n * 9 + j * 3);
            tris.uv.set([v[o + 3]!, v[o + 4]!], n * 6 + j * 2);
            // The carried builder bakes a fixed shade into walls.
            tris.shade[n * 3 + j] = v[o + 5]!;
          }
          tris.version[n] = i * 2;
          tris.layer[n] = surfaceLayer(look.kind, look.variant, surface);
          tris.wall[n] = i * 2;
          owner.push(owners[row]!);
          triCell.push(cellOfRow.get(row)!);
          n++;
          drawn++;
          farDrawn++;
        }
        const rgb = (c: THREE.Color): [number, number, number] => [c.r, c.g, c.b];
        if (roofPos.length) {
          // Roofs take the sun's light alone, as in the scene book.
          const pos = new Float32Array(roofPos);
          addTiles(
            "asphalt_shingle",
            pos,
            shellColours(pos, rgb(look.roof), -Infinity, null),
            owners[row]!,
            cellOfRow.get(row)!,
          );
          drawn += pos.length / 9;
          farDrawn += pos.length / 9;
        }
        if (wallPos.length && look.pattern) {
          const floor = Math.min(...wallPos.filter((_, q) => q % 3 === 1));
          const eave = look.eave === null ? null : lift + look.eave;
          // Cut at the edge of each shaded band, so the shade changes over its own reach and not the whole wall.
          const wall = splitAtHeights(new Float32Array(wallPos), [
            floor + 0.4,
            ...(eave === null ? [] : [eave - 0.6]),
          ]);
          // Beyond 150 m a band of shade 0.4 m or 0.6 m deep is under a fifth of a degree: one face, in the unshaded colour.
          const flat = new Float32Array(wallPos);
          addTiles(
            look.pattern,
            wall,
            shellColours(wall, rgb(look.wall), floor, eave),
            owners[row]!,
            cellOfRow.get(row)!,
            { pos: flat, col: shellColours(flat, rgb(look.wall), -Infinity, null) },
          );
          drawn += wall.length / 9;
          farDrawn += flat.length / 9;
        }
        shellOf.set(row, [drawn, farDrawn]);
      },
      ([, range]) => range.end - range.start,
    );
    const group = new THREE.Group();
    group.name = "building";
    group.scale.setScalar(FOOT_M);
    const pickables: Built["pickables"] = [];
    /** The cell meshes and house parts not yet built: the page builds them after the first frame, nearest the walker first. */
    const waiting: Waiting[] = [];
    if (count) {
      const timeData = packVersions(versions);
      const { time, color } = createTimeTextures(timeData);
      const atlas = facadeTextures(
        (ctx.materials.shingle?.mat as THREE.MeshLambertMaterial | undefined)?.map?.image as
          | CanvasImageSource
          | undefined,
        ctx.lowPower,
      );
      const textures = { time, color, facades: atlas.facades, shared: sharedUniforms };
      const material = chunkMaterial(textures);
      const depth = chunkDepthMaterial({ time, seq: sharedUniforms.seq, era: sharedUniforms.era });
      // One mesh per 50 m cell, each with its own bounds, so a shadow camera skips the cells outside its box.
      const cellTris = new Map<string, number[]>();
      yield* inSlices("layer triangles", triCell, TRIANGLE_SLICE, (c, t) => {
        const list = cellTris.get(c);
        if (list) list.push(t);
        else cellTris.set(c, [t]);
      });
      for (const [cell, pick] of cellTris) {
        const [cx, cz] = cell.split(",").map(Number) as [number, number];
        waiting.push({
          at: [(cx + 0.5) * CELL_M, (cz + 0.5) * CELL_M],
          make: () => {
            const part: Triangles = {
              position: new Float32Array(pick.length * 9),
              uv: new Float32Array(pick.length * 6),
              version: new Uint32Array(pick.length),
              layer: new Uint32Array(pick.length),
              wall: new Uint32Array(pick.length),
              glass: new Uint8Array(pick.length),
              shade: new Float32Array(pick.length * 3),
            };
            pick.forEach((t, i) => {
              part.position.set(tris.position.subarray(t * 9, t * 9 + 9), i * 9);
              part.uv.set(tris.uv.subarray(t * 6, t * 6 + 6), i * 6);
              part.version[i] = tris.version[t]!;
              part.layer[i] = tris.layer[t]!;
              part.wall[i] = tris.wall[t]!;
              part.glass[i] = tris.glass[t]!;
              part.shade.set(tris.shade.subarray(t * 3, t * 3 + 3), i * 3);
            });
            const eye: [number, number, number] = [0, 0, 0];
            return {
              chunk: { tris: part, eye },
              finish: (made) => {
                const built = made ?? buildChunk(part, eye, pool);
                const g = chunkGeometry(built.opaque);
                g.computeVertexNormals();
                compactNormals(g);
                g.computeBoundingSphere();
                const mesh = new THREE.Mesh(g, material);
                mesh.customDepthMaterial = depth;
                mesh.castShadow = true;
                mesh.receiveShadow = true;
                mesh.name = "building-chunk";
                group.add(mesh);
                // The cell's mesh keeps its triangles in input order, so a face index is a place in `pick`.
                return [{ mesh, owner: (face: number) => owner[pick[face]!] ?? -1 }];
              },
            };
          },
        });
      }
    }
    // One mesh per tile pattern and 50 m cell, in metres beside the scaled group. A cell with a wall drawn in bands has a second,
    // flat mesh for when the whole cell is beyond 150 m (`ShellLevels`): the same tile, one face a wall.
    const tileRoot = new THREE.Group();
    tileRoot.name = "building-tiles";
    const shellLevels = new ShellLevels();
    tileRoot.add(shellLevels);
    const tileMaterials = new Map<TilePattern, THREE.Material>();
    const tileMaterial = (pattern: TilePattern) => {
      let m = tileMaterials.get(pattern);
      if (!m) {
        m = eraTile(surfaceMaterial(ctx.lowPower, pattern, false), pattern === "asphalt_shingle");
        tileMaterials.set(pattern, m);
      }
      return m;
    };
    function* tileMesh(
      pattern: TilePattern,
      cell: string,
      side: { pos: number[]; col: number[]; owners: number[] },
      name: string,
    ): Generator<RecipeStep, THREE.Mesh> {
      const pos = new Float32Array(side.pos);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("color", unitBytes(side.col, 3));
      geo.setAttribute("uv", new THREE.BufferAttribute(surfaceUVs(pos, ...surfaceTileSize(pattern)), 2));
      geo.computeVertexNormals();
      compactNormals(geo);
      geo.computeBoundingSphere();
      yield { name: "layer merge", units: pos.length / 9 };
      const mesh = new THREE.Mesh(geo, tileMaterial(pattern));
      mesh.name = name;
      mesh.userData.pattern = pattern;
      mesh.userData.cell = cell;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      pickables.push({ mesh, owner: (face) => side.owners[face] ?? -1 });
      return mesh;
    }
    for (const g of tileGroups.values()) {
      const near = yield* tileMesh(g.pattern, g.cell, g, `building-tiles-${g.pattern}`);
      tileRoot.add(near);
      // Walls in bands: a second mesh, drawn instead of the first where the whole cell is far.
      if (g.far.pos.length !== g.pos.length) {
        const far = yield* tileMesh(g.pattern, g.cell, g.far, `building-tiles-far-${g.pattern}`);
        far.visible = false;
        far.userData.far = true;
        tileRoot.add(far);
        shellLevels.pair(g.cell, near, far);
      }
    }
    // Doors and walks are metres, not the carried engine units: a sibling group, so tapping them taps the house.
    const root = new THREE.Group();
    root.name = "building-root";
    root.add(group);
    root.add(tileRoot);
    const homes = features
      .map((f, owner) => ({ f, owner }))
      .filter(
        ({ f }) => f.properties["structure.kind"] !== "outbuilding" && !ctx.models?.has(f.properties._id),
      );
    for (const { mesh, owners } of yield* entranceMeshSteps(
      homes,
      ctx.frame,
      ctx.lowPower,
      ctx.groundHeight,
      (owner) => floors.get(owner),
    )) {
      root.add(mesh);
      pickables.push({ mesh, owner: (face) => owners[face] ?? -1 });
    }
    // One material for each pattern, shared by every cell's parts; where the pattern holds glass, a second one shows rooms in it.
    const partMaterials = new Map<string, THREE.Material>();
    const partMaterial = (pattern: TilePattern, glass: boolean) => {
      const key = `${pattern}|${glass}`;
      let m = partMaterials.get(key);
      if (!m) {
        const plain = surfaceMaterial(ctx.lowPower, pattern);
        m = glass ? windowGlassMaterial(plain, ctx.lowPower) : plain;
        partMaterials.set(key, m);
      }
      return m;
    };
    // The parts of a described house are built after the first frame, each 50 m cell's houses into one `HouseLevels`
    // once the last of them is made: the meshes are the ones a single build would have made, cell by cell.
    const byCell = new Map<string, { houses: LevelledHouse[]; left: number }>();
    const entries = pending.map((e) => ({ ...e, cell: cellKey(e.at[0], e.at[1]) }));
    for (const e of entries) {
      const c = byCell.get(e.cell) ?? { houses: [], left: 0 };
      c.left++;
      byCell.set(e.cell, c);
    }
    for (const e of entries) {
      const cell = byCell.get(e.cell)!;
      waiting.push({
        at: e.at,
        make: () => ({
          finish: () => {
            const h = e.make();
            if (h) cell.houses.push(h);
            if (--cell.left > 0 || !cell.houses.length) return [];
            const levels = new HouseLevels(
              cell.houses.sort((a, b) => a.owner - b.owner),
              partMaterial,
              ctx.lowPower,
            );
            root.add(levels);
            return levels.pickables();
          },
        }),
      });
    }
    foundationJobs(skirtWaits, stand, ctx.lowPower, root, waiting);
    if (models.length) {
      const drawn = buildModels(models, ctx.frame, undefined, stand);
      root.add(drawn.object);
      pickables.push(...drawn.pickables);
    }
    return { object: root, pickables, features, solids, obstacles, deferred: deferredJobs(waiting) };
  },
});

/** The colour and material of a house's own finish part for a role, when it has one. */
function houseFinish(
  p: Record<string, any>,
  role: "wall" | "roof",
): { color?: string; material?: string; method?: unknown; estimated: boolean } | undefined {
  const parts: unknown = p.house?.parts;
  if (!Array.isArray(parts)) return undefined;
  for (const e of parts) {
    const entry = e as { part?: Record<string, unknown>; p?: unknown[] } | null;
    const part = entry?.part;
    if (part?.kind === "finish" && part.role === role && typeof part.color === "string")
      return {
        color: part.color,
        estimated: entry?.p?.[0] === "estimated",
        method: entry?.p?.[0],
        ...(typeof part.material === "string" ? { material: part.material } : {}),
      };
  }
  return undefined;
}

/**
 * What a wall is made of, for its tile: the town's own siding word (cards collapse wood shingle and asbestos
 * into plain wood) unless something seen or measured on the house outranks it.
 */
export function sidingOf(p: Record<string, any>): unknown {
  const word = p["wall.siding_word"];
  const m0 = p._p?.["wall.material"]?.[0];
  return word !== undefined && word !== null && (!m0 || m0 === "recorded" || m0 === "estimated")
    ? word
    : p["wall.material"];
}

/** The outline a described house stands on: the town's, less the depth each porch sets its wall back. */
function notchedRing(p: Record<string, unknown>, ring: [number, number][]): [number, number][] {
  const bearing = p["frame.front_bearing_deg"];
  if (p.house == null || typeof bearing !== "number" || !Number.isFinite(bearing)) return ring;
  const out = setBackOutline(ring, bearing, p.house);
  // Unchanged keeps the town's own closed ring; a cut one is closed again.
  const was =
    ring.length > 1 && ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1]
      ? ring.slice(0, -1)
      : ring;
  const same = out.length === was.length && out.every((q, i) => q[0] === was[i]![0] && q[1] === was[i]![1]);
  return same ? ring : ([...out, out[0]!] as [number, number][]);
}

/** A building with a `house` value is drawn from it; without one it is untouched. */
function houseOf(
  f: ChunkFeature,
  ring: [number, number][],
  eave_m: number,
  top_m: number,
  roof: { form: RoofForm; ridge_bearing_deg: number | null },
  foundation_m: unknown,
  level: Level,
  clay: string | null,
  lowPower: boolean,
  withBlocks: { blocks: readonly LocalBlock[] | undefined; issues: readonly BlockIssue[] | undefined } = {
    blocks: undefined,
    issues: undefined,
  },
): HouseBuilt | null {
  const p = f.properties;
  if (p.house === undefined || p.house === null) return null;
  const bearing = p["frame.front_bearing_deg"];
  if (typeof bearing !== "number" || !Number.isFinite(bearing)) return null;
  // An unstated brick wall is clay on the shell and on every wall-coloured part: the estimated wall finish
  // gives way to the clay tone.
  const house =
    clay && Array.isArray((p.house as any).parts)
      ? {
          ...(p.house as object),
          parts: (p.house as any).parts.map((e: any) =>
            e?.part?.kind === "finish" && e.part.role === "wall" && e?.p?.[0] === "estimated"
              ? { ...e, part: { ...e.part, color: clay } }
              : e,
          ),
        }
      : p.house;
  return buildHouse({
    ring,
    bearing_deg: bearing,
    house,
    frames: p["form.frame"] as never,
    colors: { wall: clay ?? p["wall.color"], trim: p["trim.color"], roof: p["roof.color"] },
    wall_height_m: eave_m,
    top_m,
    roof,
    spans: (p.homes as { homes?: { span?: [number, number] | null }[] } | undefined)?.homes?.map(
      (h) => h.span,
    ),
    foundation_m: typeof foundation_m === "number" ? foundation_m : 0.6,
    level,
    lowPower,
    blocks: withBlocks.blocks,
    block_issues: withBlocks.issues,
  });
}

/**
 * The height of the shaded band under the eave, above the floor, or null with no pitched roof to overhang. With blocks
 * only the largest block has one: a band on every block would stripe the walls where blocks meet.
 */
function bandEave(
  blocks: readonly LocalBlock[] | undefined,
  form: RoofForm,
  eaveM: number,
  topM: number,
): number | null {
  if (blocks?.length) {
    const main = largestBlock(blocks);
    return main.roof !== "flat" && main.top_m > main.eave_m + 0.05 ? main.eave_m : null;
  }
  return form !== "flat" && topM > eaveM + 0.05 ? eaveM : null;
}

/** What a tap on each drawn part says, in the order the mesh's triangle tags number them. */
function pickedParts(built: HouseBuilt): PickedPart[] {
  return built.drawn.map(
    (d): PickedPart => ({
      id: d.part.id,
      title: partTitle(d.part),
      how: partSentence(d.how),
      estimated: partEstimated(d.how),
    }),
  );
}

/** A building's foundation, waiting to be made: its footprint, its floor height and the feature it belongs to. */
interface SkirtWait {
  ring: [number, number][];
  y: number;
  owner: number;
  open?: (e: number, n: number) => boolean;
  /** x and z of the scene, metres. */
  at: [number, number];
}

/**
 * Queues the foundations, one job per 50 m cell. They all go into the layer's one `foundation` mesh, which stands in
 * the scene from the first job that makes a triangle and grows with each after it, so the finished mesh holds the
 * triangles one build of every foundation would have made, in the same single draw call.
 */
function foundationJobs(
  skirtWaits: SkirtWait[],
  ground: (e: number, n: number) => number,
  lowPower: boolean,
  root: THREE.Object3D,
  waiting: Waiting[],
): void {
  const cells = new Map<string, SkirtWait[]>();
  for (const w of skirtWaits) {
    const key = cellKey(w.at[0], w.at[1]);
    cells.set(key, [...(cells.get(key) ?? []), w]);
  }
  const positions: number[] = [];
  const normals: number[] = [];
  /** The feature each foundation triangle belongs to, so a tap on it opens its building. */
  const owners: number[] = [];
  let mesh: THREE.Mesh | null = null;
  for (const group of cells.values()) {
    const sum: [number, number] = [0, 0];
    for (const w of group) {
      sum[0] += w.at[0];
      sum[1] += w.at[1];
    }
    waiting.push({
      at: [sum[0] / group.length, sum[1] / group.length],
      make: () => ({
        touches: true,
        finish: () => {
          const fresh: number[] = [];
          for (const w of group) {
            const { skirt } = skirtOf(w.ring, w.y, ground, w.open);
            for (let k = 0; k < skirt.length; k++) fresh.push(skirt[k]!);
            for (let k = 0; k < skirt.length; k += 9) owners.push(w.owner);
          }
          if (!fresh.length) return [];
          // Normals are made for the new triangles only; the old ones keep theirs.
          const part = new THREE.BufferGeometry();
          part.setAttribute("position", new THREE.Float32BufferAttribute(fresh, 3));
          part.computeVertexNormals();
          for (let k = 0; k < fresh.length; k++) positions.push(fresh[k]!);
          const made = part.getAttribute("normal").array;
          for (let k = 0; k < made.length; k++) normals.push(made[k]!);
          part.dispose();
          const g = new THREE.BufferGeometry();
          g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
          g.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
          if (mesh) {
            mesh.geometry.dispose();
            mesh.geometry = g;
            return [];
          }
          mesh = new THREE.Mesh(
            g,
            new THREE.MeshLambertMaterial({ color: "#8d8a84", side: THREE.DoubleSide }),
          );
          mesh.name = "foundation";
          mesh.receiveShadow = true;
          mesh.castShadow = !lowPower;
          root.add(mesh);
          return [{ mesh, owner: (face: number) => owners[face] ?? -1 }];
        },
      }),
    });
  }
}

/** A piece of the layer's detail not yet built, and where it stands (x and z of the scene, metres). */
interface Waiting {
  at: [number, number];
  make(): DeferredJob;
}

/**
 * What a building layer has left to build. `next` hands out the job nearest `focus`; `step` runs the nearest
 * jobs on this thread until `budgetMs` is spent, at least one.
 */
function deferredJobs(waiting: Waiting[]): Deferred {
  const next = (focus: [number, number]): DeferredJob | null => {
    let best = -1;
    let bestD = Infinity;
    waiting.forEach((w, i) => {
      const d = Math.hypot(w.at[0] - focus[0], w.at[1] - focus[1]);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best < 0 ? null : waiting.splice(best, 1)[0]!.make();
  };
  return {
    remaining: () => waiting.length,
    next,
    step(budgetMs, focus) {
      const done: Built["pickables"] = [];
      const from = performance.now();
      let ran = 0;
      while (waiting.length && (!ran || performance.now() - from < budgetMs)) {
        done.push(...next(focus)!.finish());
        ran++;
      }
      return done;
    },
  };
}

/** Whether a house is described well enough to draw its own parts: the shell then draws no openings. */
function described(p: Record<string, unknown>): boolean {
  const bearing = p["frame.front_bearing_deg"];
  return (
    p.house !== undefined &&
    p.house !== null &&
    typeof bearing === "number" &&
    Number.isFinite(bearing) &&
    House.safeParse(p.house).success
  );
}

/** The middle of a ring, in the scene's x and z (east, and south as the scene's z). */
function centroid(ring: [number, number][]): [number, number] {
  let e = 0;
  let n = 0;
  for (const [x, y] of ring) {
    e += x;
    n += y;
  }
  return [e / ring.length, -n / ring.length];
}

/** Everything a house's parts are built from: two houses with the same key are the same parts. */
function houseKey(p: Record<string, unknown>, ...rest: unknown[]): string {
  return JSON.stringify([
    p.house,
    p["frame.front_bearing_deg"],
    p["form.frame"],
    p["wall.color"],
    p["trim.color"],
    p["roof.color"],
    (p.homes as { homes?: { span?: unknown }[] } | undefined)?.homes?.map((h) => h.span),
    ...rest,
  ]);
}

/** Builds each key's value once per layer. */
function memoOf<T>(): (key: string, make: () => T) => T {
  const done = new Map<string, T>();
  return (key, make) => {
    if (!done.has(key)) done.set(key, make());
    return done.get(key)!;
  };
}
