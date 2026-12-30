// The `building` recipe: measured footprint and heights, an estimated or recorded roof form, and
// facade textures by wall material. Each building sits on its own ground, so heights are measured
// from its base. Built with the carried shell builder, which keeps per-building triangle ranges.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { BLANK, buildShells, ROOF, TRIANGLE_FLOATS } from "../../oc/building-geometry.mjs";
import { FACADE_KINDS, facadeCanvas } from "../../oc/facades.js";
import { FOOT_M, toEngine } from "../adapters/frame";
import type { PickedPart } from "../feature";
import { buildHouse, type HouseBuilt } from "../house/build";
import { snapBearing } from "../house/frame";
import { Mesher } from "../house/mesh";
import { buildModels, type PlacedModel } from "../house/model";
import { roofOverride } from "../house/roof";
import { partEstimated, partSentence, partTitle } from "../house/words";
import type { Level } from "../scene/geometry";
import { buildingSolid, type RoofForm } from "./building-form";
import { entranceMeshes } from "./entrances";
import { HouseLevels, type LevelledHouse } from "./house-levels";
import { type Built, defineRecipe, num, type RecipeContext, ringsOf, type Solid } from "./types";

const facadeCache = new Map<string, THREE.Material>();
function facadeMaterial(kind: string, variant: number, blank: boolean): THREE.Material {
  const k = `${kind}:${variant}:${blank}`;
  let m = facadeCache.get(k);
  if (!m) {
    const tex = new THREE.CanvasTexture(facadeCanvas(kind, variant, blank) as HTMLCanvasElement);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    m = new THREE.MeshLambertMaterial({ map: tex, vertexColors: true, side: THREE.DoubleSide });
    facadeCache.set(k, m);
  }
  return m;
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

class Batch {
  pos: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  owners: number[] = [];
  constructor(readonly material: THREE.Material) {}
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

export const building = defineRecipe({
  name: "building",
  build(features: ChunkFeature[], spec: RenderSpec, ctx: RecipeContext): Built {
    const inputs: unknown[] = [];
    const looks: { kind: string; variant: number; wall: THREE.Color; roof: THREE.Color }[] = [];
    const owners: number[] = [];
    const solids: Solid[] = [];
    const houses: LevelledHouse[] = [];
    const models: PlacedModel[] = [];
    features.forEach((f, i) => {
      const p = f.properties;
      const model = ctx.models?.get(p._id);
      if (model) {
        const [e, n] = ctx.frame.toLocal(model.spec.at[0], model.spec.at[1], 0);
        models.push({ owner: i, model, ground: (ctx.baseHeight ?? ctx.groundHeight)(e, n) });
        // The walker still stops at the town's outline of it.
        for (const ring of ringsOf(f, ctx.frame)) if (ring.length >= 4) solids.push({ id: p._id, ring });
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
        const front = p["frame.front_bearing_deg"];
        const over =
          typeof front === "number" && Number.isFinite(front)
            ? roofOverride(p.house, snapBearing(ring, front))
            : null;
        const ringRoof = over ? over.form : roof;
        const ringRidge = over ? over.ridge_bearing_deg : ridge;
        const model = buildingSolid({
          ring,
          eave_m: (eave ?? top) - base,
          top_m: top - base,
          roof: ringRoof,
          ridge_bearing_deg: ringRidge,
        });
        if (!model.vertices.length) continue;
        const eaveM = (eave ?? top) - base;
        const roofOf = { form: model.fellBack ? ("flat" as const) : ringRoof, ridge_bearing_deg: ringRidge };
        const foundation = ctx.settings["estimate.foundation_m"];
        const built = houseOf(f, ring, eaveM, top - base, roofOf, foundation, 0);
        const near = houseOf(f, ring, eaveM, top - base, roofOf, foundation, 1);
        // Level 2 draws no parts: an empty mesh, so the house is not parsed and framed a third time.
        const far = near ? { ...near, mesh: new Mesher(), drawn: [] } : null;
        if (built && near && far) {
          const all = [built, near, far] as LevelledHouse["built"];
          houses.push({
            owner: i,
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
        const kind = FACADE_KINDS.includes(p["wall.material"] as string)
          ? (p["wall.material"] as string)
          : "wood";
        looks.push({
          kind,
          variant: facadeVariant(kind, p["wall.color"], p._p?.["wall.color"]?.[0], ctx.hash(p._id)),
          wall: color(p["wall.color"], "#e8e4da"),
          // The carried shingle texture is dark; lift the tint so the stated colour shows.
          roof: color(p["roof.color"], "#4b4d52").multiplyScalar(1.6),
        });
        solids.push({ id: p._id, ring });
      }
    });
    const shells = buildShells(inputs);
    const batches = new Map<string, Batch>();
    const roofMat = ctx.materials.shingle?.mat ?? new THREE.MeshLambertMaterial({ vertexColors: true });
    const batchFor = (key: string, mat: () => THREE.Material) => {
      let b = batches.get(key);
      if (!b) batches.set(key, (b = new Batch(mat())));
      return b;
    };
    const v = shells.vertices as Float32Array;
    for (const [row, range] of shells.rows as Map<number, { start: number; end: number }>) {
      const look = looks[row]!;
      for (let t = range.start; t < range.end; t++) {
        const surface = shells.surfaces[t];
        const b =
          surface === ROOF
            ? batchFor("roof", () => roofMat)
            : batchFor(`${look.kind}:${look.variant}:${surface === BLANK}`, () =>
                facadeMaterial(look.kind, look.variant, surface === BLANK),
              );
        const tint = surface === ROOF ? look.roof : look.wall;
        const k = t * TRIANGLE_FLOATS;
        for (let j = 0; j < 3; j++) {
          const o = k + j * 6;
          b.pos.push(v[o]!, v[o + 1]!, v[o + 2]!);
          b.uv.push(v[o + 3]!, v[o + 4]!);
          // The carried builder bakes a fixed shade into roofs; real sunlight shades them here.
          const shade = surface === ROOF ? 1 : v[o + 5]!;
          b.col.push(tint.r * shade, tint.g * shade, tint.b * shade);
        }
        b.owners.push(owners[row]!);
      }
    }
    const group = new THREE.Group();
    group.name = "building";
    group.scale.setScalar(FOOT_M);
    const pickables: Built["pickables"] = [];
    for (const b of batches.values()) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(b.pos, 3));
      g.setAttribute("uv", new THREE.Float32BufferAttribute(b.uv, 2));
      g.setAttribute("color", new THREE.Float32BufferAttribute(b.col, 3));
      g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, b.material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      const own = b.owners;
      pickables.push({ mesh, owner: (face) => own[face] ?? -1 });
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
    for (const { mesh, owners } of entranceMeshes(homes, ctx.frame, ctx.lowPower, ctx.groundHeight)) {
      root.add(mesh);
      pickables.push({ mesh, owner: (face) => owners[face] ?? -1 });
    }
    if (houses.length) {
      const levels = new HouseLevels(houses, houseMaterial(), ctx.lowPower);
      root.add(levels);
      pickables.push(...levels.pickables());
    }
    if (models.length) {
      const drawn = buildModels(models, ctx.frame);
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

function houseMaterial(): THREE.Material {
  return new THREE.MeshLambertMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    // Parts sit a few millimetres off the shell: pull them toward the camera so they never fight it.
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
}
