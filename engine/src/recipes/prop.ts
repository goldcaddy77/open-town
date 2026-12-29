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
      if (hw.lamp) parts.push(box(0.5, 0.12, 0.25, 0.9, h - 1.1));
      if (hw.transformer) parts.push(new THREE.CylinderGeometry(0.3, 0.3, 0.8, 10).translate(0, h - 1.9, 0));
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

function flag(f: ChunkFeature, spec: RenderSpec, specKey: string): boolean | null {
  const key = typeof spec[specKey] === "string" ? (spec[specKey] as string) : "";
  const v = f.properties[key];
  return typeof v === "boolean" ? v : null;
}

export const prop = defineRecipe({
  name: "prop",
  build(features: ChunkFeature[], spec: RenderSpec, ctx: RecipeContext): Built {
    const kitName = typeof spec.model === "string" && spec.model in KITS ? spec.model : "kit:post";
    const kit = KITS[kitName]!;
    const parts: THREE.BufferGeometry[] = [];
    const owners: number[] = [];
    features.forEach((f, i) => {
      const at = pointOf(f, ctx.frame);
      if (!at) return;
      const h = num(f, spec, "height", "") ?? Number(spec.default_height_m ?? kit.height);
      const turn = turnOf(num(f, spec, "heading", ""), ctx.hash(f.properties._id));
      const hw: Hardware = {
        arms: num(f, spec, "arms", ""),
        lamp: flag(f, spec, "lamp"),
        transformer: flag(f, spec, "transformer"),
      };
      for (const g of kit.kit(h, hw)) {
        const placed = g.toNonIndexed().rotateY(turn).translate(at[0], 0, -at[1]);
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
});

export function mergeNonIndexed(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  for (const p of parts) pos.push(...(p.attributes.position!.array as Float32Array));
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
