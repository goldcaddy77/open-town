// The `building` recipe: measured footprint and heights, an estimated or recorded roof form, and
// facade textures by wall material. Each building sits on its own ground, so heights are measured
// from its base. Built with the carried shell builder, which keeps per-building triangle ranges.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { BLANK, buildShells, ROOF, TRIANGLE_FLOATS } from "../../oc/building-geometry.mjs";
import { FACADE_KINDS } from "../../oc/facades.js";
import { FOOT_M, toEngine } from "../adapters/frame";
import type { PickedPart } from "../feature";
import { type Pt as GroundPt, insidePolygon } from "../ground";
import { buildHouse, type HouseBuilt } from "../house/build";
import { Mesher } from "../house/mesh";
import { buildModels, modelDrive, type PlacedModel } from "../house/model";
import { houseShell } from "../house/shell";
import { partEstimated, partSentence, partTitle } from "../house/words";
import { layerIndex, ROOF_LAYER } from "../render/atlas";
import { chunkDepthMaterial, chunkGeometry, chunkMaterial } from "../render/chunk-mesh";
import { facadeTextures } from "../render/facade-atlas";
import { sharedUniforms } from "../render/shared";
import { ALIVE, createTimeTextures, eraFlags, packVersions, type Version } from "../render/time-texture";
import type { Level } from "../scene/level";
import { surfaceMaterial } from "../surface";
import { BufferPool, buildChunk } from "../worker/chunk-builder";
import type { RoofForm } from "./building-form";
import { entranceMeshes } from "./entrances";
import { footing } from "./footing";
import { HouseLevels, type LevelledHouse } from "./house-levels";
import { type Built, defineRecipe, num, type RecipeContext, ringsOf, type Solid } from "./types";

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

// Buffers for the merged arrays; the recipe is synchronous, so it builds on this thread and the worker
// entry (installWorker) serves callers that stream chunks.
const pool = new BufferPool();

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

export const building = defineRecipe({
  name: "building",
  build(features: ChunkFeature[], spec: RenderSpec, ctx: RecipeContext): Built {
    const inputs: unknown[] = [];
    const looks: { kind: string; variant: number; wall: THREE.Color; roof: THREE.Color }[] = [];
    const owners: number[] = [];
    const solids: Solid[] = [];
    const houses: LevelledHouse[] = [];
    const models: PlacedModel[] = [];
    // Each building stands at the ground under its front door; a foundation reaches down to the ground round it.
    const stand = ctx.baseHeight ?? ctx.groundHeight;
    const skirts: number[] = [];
    /** The feature each foundation triangle belongs to, so a tap on it opens its building. */
    const skirtOwners: number[] = [];
    const addSkirt = (tris: number[], owner: number) => {
      skirts.push(...tris);
      for (let k = 0; k < tris.length; k += 9) skirtOwners.push(owner);
    };
    // The floor height of each building's first footprint, where its doors and steps are set.
    const floors = new Map<number, number>();
    const lifts: number[] = [];
    features.forEach((f, i) => {
      const p = f.properties;
      const model = ctx.models?.get(p._id);
      if (model) {
        const [e, n] = ctx.frame.toLocal(model.spec.at[0], model.spec.at[1], 0);
        const ground = stand(e, n);
        models.push({ owner: i, model, ground });
        // The walker still stops at the town's outline of it.
        const drive = modelDrive(model.spec, ctx.frame);
        for (const ring of ringsOf(f, ctx.frame))
          if (ring.length >= 4) {
            solids.push({ id: p._id, ring });
            // No foundation closes the garage opening where the drive meets the house.
            const open = drive && ((e: number, n: number) => nearPolygon(drive.cut.polygon, e, n, 0.5));
            addSkirt(footing(ring, undefined, stand, ground, open || undefined).skirt, i);
          }
        return;
      }
      const base = num(f, spec, "base", "height.base_elevation_m") ?? 0;
      const top = num(f, spec, "top", "height.top_elevation_m");
      const eave = num(f, spec, "eave", "height.eave_elevation_m");
      if (top === null) return;
      const roof = (ROOF_FORMS.has(p["roof.form"] as RoofForm) ? p["roof.form"] : "flat") as RoofForm;
      const ridge =
        typeof p["roof.ridge_bearing_deg"] === "number" ? (p["roof.ridge_bearing_deg"] as number) : null;
      const outbuilding = p["structure.kind"] === "outbuilding";
      for (const ring of ringsOf(f, ctx.frame)) {
        if (ring.length < 4) continue;
        // A `roof` part on the house overrides the estimated form and ridge; with none the shell is as before.
        const { model, roof: roofOf } = houseShell({
          ring,
          eave_m: (eave ?? top) - base,
          top_m: top - base,
          roof,
          ridge_bearing_deg: ridge,
          house: p.house,
          front_bearing_deg: p["frame.front_bearing_deg"],
        });
        if (!model.vertices.length) continue;
        const fp = footing(ring, p["frame.front_bearing_deg"], stand);
        if (!floors.has(i)) floors.set(i, fp.y);
        addSkirt(fp.skirt, i);
        const eaveM = (eave ?? top) - base;
        const foundation = ctx.settings["estimate.foundation_m"];
        const built = houseOf(f, ring, eaveM, top - base, roofOf, foundation, 0);
        const near = houseOf(f, ring, eaveM, top - base, roofOf, foundation, 1);
        // Level 2 draws no parts: an empty mesh, so the house is not parsed and framed a third time.
        const far = near ? { ...near, mesh: new Mesher(), drawn: [] } : null;
        if (built && near && far) {
          const all = [built, near, far] as LevelledHouse["built"];
          houses.push({
            owner: i,
            lift: fp.y,
            built: all,
            parts: all.map((b) => pickedParts(b)) as LevelledHouse["parts"],
          });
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
        lifts.push(fp.y);
        const kind = FACADE_KINDS.includes(p["wall.material"] as string)
          ? (p["wall.material"] as string)
          : "wood";
        looks.push({
          kind,
          variant: facadeVariant(kind, p["wall.color"], p._p?.["wall.color"]?.[0], ctx.hash(p._id)),
          wall: color(p["wall.color"], "#e8e4da"),
          // The shader lifts this under the dark shingle texture so the stated colour shows.
          roof: color(p["roof.color"], "#4b4d52"),
        });
        solids.push({ id: p._id, ring });
      }
    });
    const shells = buildShells(inputs);
    // One merged geometry for every wall and roof of the layer: a facade layer, a version and a wall id per triangle.
    const v = shells.vertices as Float32Array;
    const rows = [...(shells.rows as Map<number, { start: number; end: number }>)];
    const count = rows.reduce((n, [, r]) => n + (r.end - r.start), 0);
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
    rows.forEach(([row], i) => {
      const look = looks[row]!;
      const tint = (c: THREE.Color): [number, number, number, number] => {
        const { r, g, b } = c.getRGB({ r: 0, g: 0, b: 0 } as THREE.RGB, THREE.SRGBColorSpace);
        const byte = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 255);
        return [byte(r), byte(g), byte(b), 255];
      };
      // Version 2i is the walls, 2i + 1 the roof; every one stands from seq 0 on, at every era level.
      versions[i * 2] = { born: 0, died: ALIVE, wave: 0, flags: eraFlags(1), tint: tint(look.wall) };
      versions[i * 2 + 1] = { born: 0, died: ALIVE, wave: 0, flags: eraFlags(1), tint: tint(look.roof) };
    });
    let n = 0;
    rows.forEach(([row, range], i) => {
      const look = looks[row]!;
      for (let t = range.start; t < range.end; t++, n++) {
        const surface = shells.surfaces[t] as number;
        const k = t * TRIANGLE_FLOATS;
        for (let j = 0; j < 3; j++) {
          const o = k + j * 6;
          tris.position.set([v[o]!, v[o + 1]! + toEngine(lifts[row]!), v[o + 2]!], n * 9 + j * 3);
          tris.uv.set([v[o + 3]!, v[o + 4]!], n * 6 + j * 2);
          // The carried builder bakes a fixed shade into walls; roofs take the sun's light alone.
          tris.shade[n * 3 + j] = surface === ROOF ? 1 : v[o + 5]!;
        }
        tris.version[n] = i * 2 + (surface === ROOF ? 1 : 0);
        tris.layer[n] = surfaceLayer(look.kind, look.variant, surface);
        // Roofs carry world-scale UVs and walls local ones, so each gets its own id and resets on its own.
        tris.wall[n] = i * 2 + (surface === ROOF ? 1 : 0);
        owner.push(owners[row]!);
      }
    });
    const group = new THREE.Group();
    group.name = "building";
    group.scale.setScalar(FOOT_M);
    const pickables: Built["pickables"] = [];
    if (count) {
      const built = buildChunk(tris, [0, 0, 0], pool);
      const g = chunkGeometry(built.opaque);
      g.computeVertexNormals();
      const timeData = packVersions(versions);
      const { time, color } = createTimeTextures(timeData);
      const atlas = facadeTextures(
        (ctx.materials.shingle?.mat as THREE.MeshLambertMaterial | undefined)?.map?.image as
          | CanvasImageSource
          | undefined,
      );
      const textures = { time, color, facades: atlas.facades, shared: sharedUniforms };
      const mesh = new THREE.Mesh(g, chunkMaterial(textures));
      mesh.customDepthMaterial = chunkDepthMaterial({
        time,
        seq: sharedUniforms.seq,
        era: sharedUniforms.era,
      });
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = "building-chunk";
      group.add(mesh);
      // The merged mesh keeps triangles in input order, so a face index is a triangle index.
      pickables.push({ mesh, owner: (face) => owner[face] ?? -1 });
    }
    // Doors and walks are metres, not the carried engine units: a sibling group, so tapping them taps the house.
    const root = new THREE.Group();
    root.name = "building-root";
    root.add(group);
    const homes = features
      .map((f, owner) => ({ f, owner }))
      .filter(
        ({ f }) => f.properties["structure.kind"] !== "outbuilding" && !ctx.models?.has(f.properties._id),
      );
    for (const { mesh, owners } of entranceMeshes(homes, ctx.frame, ctx.lowPower, ctx.groundHeight, (owner) =>
      floors.get(owner),
    )) {
      root.add(mesh);
      pickables.push({ mesh, owner: (face) => owners[face] ?? -1 });
    }
    if (skirts.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(skirts, 3));
      g.computeVertexNormals();
      const foundation = new THREE.Mesh(
        g,
        new THREE.MeshLambertMaterial({ color: "#8d8a84", side: THREE.DoubleSide }),
      );
      foundation.name = "foundation";
      foundation.receiveShadow = true;
      foundation.castShadow = !ctx.lowPower;
      root.add(foundation);
      pickables.push({ mesh: foundation, owner: (face) => skirtOwners[face] ?? -1 });
    }
    if (houses.length) {
      const levels = new HouseLevels(houses, surfaceMaterial(ctx.lowPower), ctx.lowPower);
      root.add(levels);
      pickables.push(...levels.pickables());
    }
    if (models.length) {
      const drawn = buildModels(models, ctx.frame, undefined, stand);
      root.add(drawn.object);
      pickables.push(...drawn.pickables);
    }
    return { object: root, pickables, features, solids };
  },
});

/** A building with a `house` value is drawn from it; without one it is untouched. */
function houseOf(
  f: ChunkFeature,
  ring: [number, number][],
  eave_m: number,
  top_m: number,
  roof: { form: RoofForm; ridge_bearing_deg: number | null },
  foundation_m: unknown,
  level: Level,
): HouseBuilt | null {
  const p = f.properties;
  if (p.house === undefined || p.house === null) return null;
  const bearing = p["frame.front_bearing_deg"];
  if (typeof bearing !== "number" || !Number.isFinite(bearing)) return null;
  return buildHouse({
    ring,
    bearing_deg: bearing,
    house: p.house,
    frames: p["form.frame"] as never,
    colors: { wall: p["wall.color"], trim: p["trim.color"], roof: p["roof.color"] },
    wall_height_m: eave_m,
    top_m,
    roof,
    spans: (p.homes as { homes?: { span?: [number, number] | null }[] } | undefined)?.homes?.map(
      (h) => h.span,
    ),
    foundation_m: typeof foundation_m === "number" ? foundation_m : 0.6,
    level,
  });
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
