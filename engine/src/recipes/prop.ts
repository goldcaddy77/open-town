// The `prop` recipe: one small kit model per point (a bench, a pole, a post), optionally scaled to
// a height attribute. Kits are built from primitives here; a glTF model reference is a later kit.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import { type Built, defineRecipe, num, pointOf, type RecipeContext } from "./types";

/** What a feature says about its hardware; a kit that ignores a field just does not draw it. */
interface Hardware {
  arms: number | null;
  lamp: boolean | null;
  transformer: boolean | null;
}
// Arms and lamps reach along local +x, which `heading` turns toward the road.
type Kit = (height: number, hw: Hardware) => THREE.BufferGeometry[];
const box = (w: number, h: number, d: number, x = 0, y = 0, z = 0) =>
  new THREE.BoxGeometry(w, h, d).translate(x, y + h / 2, z);
const post = (r: number, h: number, x = 0, z = 0) =>
  new THREE.CylinderGeometry(r, r * 1.15, h, 10).translate(x, h / 2, z);

const KITS: Record<string, { kit: Kit; height: number; color: string }> = {
  "kit:bench": {
    height: 0.85,
    color: "#7a5a3e",
    kit: () => [
      box(1.8, 0.06, 0.45, 0, 0.42),
      box(1.8, 0.4, 0.05, 0, 0.47, 0.2),
      box(0.06, 0.42, 0.42, -0.8),
      box(0.06, 0.42, 0.42, 0.8),
    ],
  },
  "kit:pole": {
    height: 9,
    color: "#6b5a4a",
    kit: (h, hw) => {
      const arms = Math.max(0, Math.min(3, Math.round(hw.arms ?? 1)));
      const parts: THREE.BufferGeometry[] = [post(0.13, h)];
      for (let a = 0; a < arms; a++) parts.push(box(1.6, 0.1, 0.1, 0, h - 0.9 - a * 0.6));
      // A bracket carries the lamp head out from the post, below the first crossarm.
      if (hw.lamp) parts.push(box(0.95, 0.07, 0.07, 0.475, h - 1.06), box(0.5, 0.12, 0.25, 0.9, h - 1.1));
      // The transformer hangs under the lowest crossarm and the lamp bracket, so neither passes through it.
      if (hw.transformer) {
        const lowest = h - 0.9 - (Math.max(arms, 1) - 1) * 0.6;
        const top = Math.min(lowest, hw.lamp ? h - 1.1 : lowest) - 0.1;
        parts.push(new THREE.CylinderGeometry(0.3, 0.3, 0.8, 10).translate(0, top - 0.4, 0));
      }
      return parts;
    },
  },
  "kit:light-pole": {
    height: 8,
    color: "#4a4d52",
    kit: (h) => [post(0.09, h), box(1.4, 0.08, 0.08, 0.7, h - 0.3), box(0.5, 0.12, 0.25, 1.3, h - 0.42)],
  },
  "kit:post": { height: 1.2, color: "#555", kit: (h) => [post(0.06, h)] },
};

/**
 * Rotation about the vertical axis for a prop. A stated heading (a true bearing, degrees clockwise
 * from north, the way the prop faces) turns local +x to that bearing, so an arm lies square to the
 * road it faces. With none, the turn is a stable pick from the id, as before.
 */
export function turnOf(heading: number | null, hashed: number): number {
  if (heading !== null) return Math.PI / 2 - (heading * Math.PI) / 180;
  return ((hashed % 360) * Math.PI) / 180;
}

function flag(f: ChunkFeature, spec: RenderSpec, specKey: string, fallbackKey: string): boolean | null {
  const key = typeof spec[specKey] === "string" ? (spec[specKey] as string) : fallbackKey;
  const v = f.properties[key];
  return typeof v === "boolean" ? v : null;
}

function text(f: ChunkFeature, spec: RenderSpec, specKey: string, fallbackKey: string): string | null {
  const key = typeof spec[specKey] === "string" ? (spec[specKey] as string) : fallbackKey;
  const v = f.properties[key];
  return typeof v === "string" ? v : null;
}

const MATERIAL_COLOR: Record<string, string> = { wood: "#6b5a4a", steel: "#5d6168", concrete: "#9a9a94" };

/** Shared by `prop` and `pole`: one kit per point, turned to its heading, hardware from the standard pole keys. */
export function buildProps(
  features: ChunkFeature[],
  spec: RenderSpec,
  ctx: RecipeContext,
  name: string,
  model: string,
): Built {
  const parts = new Map<string, { geoms: THREE.BufferGeometry[]; owners: number[] }>();
  features.forEach((f, i) => {
    const at = pointOf(f, ctx.frame);
    if (!at) return;
    const stated = typeof spec.model === "string" && spec.model in KITS ? spec.model : model;
    const kind = text(f, spec, "kind", "pole.kind");
    const kitName = name === "pole" && kind && /light/i.test(kind) ? "kit:light-pole" : stated;
    const kit = KITS[kitName]!;
    const material = text(f, spec, "material", "pole.material");
    const color = (name === "pole" && material && MATERIAL_COLOR[material.toLowerCase()]) || kit.color;
    const h = num(f, spec, "height", "pole.height_m") ?? Number(spec.default_height_m ?? kit.height);
    const turn = turnOf(num(f, spec, "heading", "pole.heading_deg"), ctx.hash(f.properties._id));
    const hw: Hardware = {
      arms: num(f, spec, "arms", "pole.arms"),
      lamp: flag(f, spec, "lamp", "pole.lamp"),
      transformer: flag(f, spec, "transformer", "pole.transformer"),
    };
    const bucket = parts.get(color) ?? { geoms: [], owners: [] };
    parts.set(color, bucket);
    for (const g of kit.kit(h, hw)) {
      const placed = g.toNonIndexed().rotateY(turn).translate(at[0], 0, -at[1]);
      bucket.geoms.push(placed);
      for (let t = 0; t < placed.attributes.position!.count / 3; t++) bucket.owners.push(i);
    }
  });
  const group = new THREE.Group();
  group.name = name;
  const pickables: Built["pickables"] = [];
  for (const [color, { geoms, owners }] of parts) {
    const mesh = new THREE.Mesh(mergeNonIndexed(geoms), new THREE.MeshLambertMaterial({ color }));
    mesh.castShadow = !ctx.lowPower;
    group.add(mesh);
    pickables.push({ mesh, owner: (face) => owners[face] ?? -1 });
  }
  return { object: group, pickables, features };
}

export const prop = defineRecipe({
  name: "prop",
<<<<<<< HEAD
  build: (features, spec, ctx) => buildProps(features, spec, ctx, "prop", "kit:post"),
});

/** A utility or lamp pole: the prop kits with the standard `pole.*` keys read by default. */
export const pole = defineRecipe({
  name: "pole",
  build: (features, spec, ctx) => buildProps(features, spec, ctx, "pole", "kit:pole"),
=======
  build(features: ChunkFeature[], spec: RenderSpec, ctx: RecipeContext): Built {
    const kitName = typeof spec.model === "string" && spec.model in KITS ? spec.model : "kit:post";
    const kit = KITS[kitName]!;
    const parts: THREE.BufferGeometry[] = [];
    const owners: number[] = [];
    features.forEach((f, i) => {
      const at = pointOf(f, ctx.frame);
      if (!at) return;
      const h = num(f, spec, "height", "") ?? Number(spec.default_height_m ?? kit.height);
      const turn = ((ctx.hash(f.properties._id) % 360) * Math.PI) / 180;
      for (const g of kit.kit(h)) {
        const placed = g
          .toNonIndexed()
          .rotateY(turn)
          .translate(at[0], ctx.groundHeight(at[0], at[1]), -at[1]);
        parts.push(placed);
        for (let t = 0; t < placed.attributes.position!.count / 3; t++) owners.push(i);
      }
    });
    const group = new THREE.Group();
    group.name = "prop";
    const pickables: Built["pickables"] = [];
    if (parts.length) {
      const merged = mergeNonIndexed(parts);
      const mesh = new THREE.Mesh(merged, new THREE.MeshLambertMaterial({ color: kit.color }));
      mesh.castShadow = !ctx.lowPower;
      group.add(mesh);
      pickables.push({ mesh, owner: (face) => owners[face] ?? -1 });
    }
    return { object: group, pickables, features };
  },
>>>>>>> 27277632 (CAD-3302: walker slides stay out of buildings, wall ends block alike, walks follow the ground)
});

export function mergeNonIndexed(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  for (const p of parts) pos.push(...(p.attributes.position!.array as Float32Array));
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
