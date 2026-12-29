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

// Street furniture is drawn at real size; a stated height scales the whole kit from its default.
const scaled = (parts: THREE.BufferGeometry[], k: number) =>
  k === 1 ? parts : parts.map((g) => g.scale(k, k, k));
// A flat-topped octagonal plate, thin along local x (so it faces +x), across-flats `across` metres.
const octagon = (across: number, thick: number, y: number, x = 0) =>
  new THREE.CylinderGeometry(across / 2 / Math.cos(Math.PI / 8), across / 2 / Math.cos(Math.PI / 8), thick, 8)
    .rotateY(Math.PI / 8)
    .rotateZ(Math.PI / 2)
    .translate(x, y, 0);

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
  // Hydrant: 0.75 m tall, barrel 0.2 m across, a bonnet, and a nozzle toward +x (the street side).
  "kit:hydrant": {
    height: 0.75,
    color: "#b3342b",
    kit: (h) =>
      scaled(
        [
          post(0.1, 0.6),
          new THREE.CylinderGeometry(0.12, 0.12, 0.08, 10).translate(0, 0.64, 0),
          new THREE.CylinderGeometry(0.07, 0.1, 0.07, 10).translate(0, 0.715, 0),
          new THREE.CylinderGeometry(0.045, 0.045, 0.3, 8).rotateZ(Math.PI / 2).translate(0.1, 0.45, 0),
          new THREE.CylinderGeometry(0.045, 0.045, 0.3, 8).rotateX(Math.PI / 2).translate(0, 0.45, 0),
        ],
        h / 0.75,
      ),
  },
  // Post mailbox: a 1.0 m post carrying a 0.5 m by 0.2 m box, door end toward +x. 1.2 m overall.
  "kit:mailbox": {
    height: 1.2,
    color: "#2f4a6b",
    kit: (h) =>
      scaled(
        [
          box(0.1, 1.0, 0.1, 0, 0, 0),
          new THREE.BoxGeometry(0.5, 0.2, 0.2).translate(0, 1.1, 0),
          new THREE.BoxGeometry(0.02, 0.18, 0.18).translate(0.26, 1.1, 0),
        ],
        h / 1.2,
      ),
  },
  // Street sign: a 2.8 m post, two 0.6 m by 0.15 m name blades at its top; the blades face +x and +z.
  "kit:street-sign": {
    height: 2.8,
    color: "#2d6a4f",
    kit: (h) =>
      scaled([post(0.03, 2.8), box(0.02, 0.15, 0.6, 0, 2.55, 0), box(0.6, 0.15, 0.02, 0, 2.35, 0)], h / 2.8),
  },
  // Stop sign: 0.75 m across the flats, its lower edge 2.1 m up a thin post, face toward +x. 2.85 m overall.
  "kit:stop-sign": {
    height: 2.85,
    color: "#c0272d",
    kit: (h) => scaled([post(0.03, 2.5), octagon(0.75, 0.02, 2.475, 0.04)], h / 2.85),
  },
  // Catch basin: a 0.6 m by 0.9 m grate set flush in the road, its long side along the curb (local z),
  // and a 0.15 m high curb-face on its -x (curb) edge, opening toward +x (the street).
  "kit:catch-basin": {
    height: 0.15,
    color: "#3b3d40",
    kit: (h) => scaled([box(0.6, 0.02, 0.9, 0, 0, 0), box(0.05, 0.15, 0.9, -0.325, 0, 0)], h / 0.15),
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
      const placed = g.toNonIndexed().rotateY(turn).translate(at[0], ctx.groundHeight(at[0], at[1]), -at[1]);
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
  build: (features, spec, ctx) => buildProps(features, spec, ctx, "prop", "kit:post"),
});

/** A utility or lamp pole: the prop kits with the standard `pole.*` keys read by default. */
export const pole = defineRecipe({
  name: "pole",
  build: (features, spec, ctx) => buildProps(features, spec, ctx, "pole", "kit:pole"),
});

export function mergeNonIndexed(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  for (const p of parts) pos.push(...(p.attributes.position!.array as Float32Array));
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
