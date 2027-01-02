// The `prop` recipe: one small kit model per point (a bench, a pole, a post), optionally scaled to
// a height attribute. Kits are built from primitives here; a glTF model reference is a later kit.
import type { ChunkFeature, RenderSpec } from "@opentown/contracts";
import * as THREE from "three";
import type { PickedPart } from "../feature";
import { withSeqFilter } from "../render/shared";
import { pixelSpanM, wireMaterial, wireRadiusM, wireWidthM } from "../render/wire";
import { geometrySteps, inSlices, TRIANGLE_SLICE } from "./slices";
import { type Built, defineSteppedRecipe, num, pointOf, type RecipeContext, type RecipeStep } from "./types";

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

/**
 * Where a kit's street lamp hangs, as (along the arm, height) from the base of the post, metres: under the lamp head the
 * kit draws, or null when the kit draws no lamp. Only a light pole, or a utility pole the records give a lamp, has one.
 */
export function lampHeadOf(kitName: string, h: number, hw: Hardware): [number, number] | null {
  if (kitName === "kit:light-pole") return hw.lamp === false ? null : [1.3, h - 0.42];
  if (kitName === "kit:pole" && hw.lamp) return [0.9, h - 1.1];
  return null;
}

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

/**
 * A pole is a utility pole when it says so (`pole.utility`), else when its kind says "utility". It keeps the
 * wooden pole kit whatever else its kind says; only a light pole that is not one gets the lamp post.
 */
export function isUtilityPole(utility: boolean | null, kind: string | null): boolean {
  return utility ?? (kind !== null && /utility/i.test(kind));
}

/** The kit a pole is drawn with: the lamp post for a light pole that is not a utility pole, else the stated kit. */
export function poleKitName(stated: string, kind: string | null, utility: boolean | null): string {
  return kind && /light/i.test(kind) && !isUtilityPole(utility, kind) ? "kit:light-pole" : stated;
}

/** Whether the lamp is drawn: a stated `pole.lamp` wins; else a utility pole whose kind names a street light has one. */
export function poleLamp(lamp: boolean | null, utility: boolean | null, kind: string | null): boolean | null {
  if (lamp !== null) return lamp;
  return kind !== null && /light/i.test(kind) && isUtilityPole(utility, kind) ? true : null;
}

function text(f: ChunkFeature, spec: RenderSpec, specKey: string, fallbackKey: string): string | null {
  const key = typeof spec[specKey] === "string" ? (spec[specKey] as string) : fallbackKey;
  const v = f.properties[key];
  return typeof v === "string" ? v : null;
}

export const MATERIAL_COLOR: Record<string, string> = {
  wood: "#6b5a4a",
  steel: "#5d6168",
  concrete: "#9a9a94",
};

const WIRE_SEGMENTS = 8;
const WIRE_SPACING_M = 0.4;
export const WIRE_HIDE_M = 150;

/** Thickness a wire is drawn at: its real width (`widthM`) up close, never under one canvas pixel. */
export function wireDrawnWidthM(widthM: number, distance: number, heightPx: number, fovDeg: number): number {
  return Math.max(widthM, pixelSpanM(distance, heightPx, fovDeg));
}

/** How much of the wire's colour shows: 1 while it is a pixel or thicker, else the share of a pixel it would cover. */
export function wireStrength(widthM: number, distance: number, heightPx: number, fovDeg: number): number {
  return widthM / wireDrawnWidthM(widthM, distance, heightPx, fovDeg);
}

/** Height of a span at fraction t: the chord less a parabola whose lowest point is `sag` below it. */
export function spanHeight(fromH: number, toH: number, sag: number, t: number): number {
  return fromH + (toH - fromH) * t - 4 * sag * t * (1 - t);
}

interface WireSpan {
  to: [number, number];
  from_h_m: number;
  to_h_m: number;
  sag_m: number;
  n: number;
  kind?: string;
}

function spansOf(v: unknown): [string, WireSpan][] {
  if (!v || typeof v !== "object" || Array.isArray(v)) return [];
  return Object.entries(v as Record<string, unknown>).filter((e): e is [string, WireSpan] => {
    const w = e[1] as Partial<WireSpan> | null;
    return (
      !!w &&
      Array.isArray(w.to) &&
      w.to.length >= 2 &&
      Number.isFinite(w.to[0]) &&
      Number.isFinite(w.to[1]) &&
      [w.from_h_m, w.to_h_m, w.sag_m].every((x) => typeof x === "number" && Number.isFinite(x))
    );
  });
}

const WIRE_WORDS: Record<string, string> = {
  primary: "High-voltage line",
  secondary: "Low-voltage line",
  neutral: "Neutral wire",
  communication: "Cable or phone line",
  service_drop: "Service drop to a house",
  guy: "Guy wire",
};

/** What a tap on one wire says: which wire it is and, from that span's own provenance, whether it was seen. */
export function wirePart(
  key: string,
  kind: string | undefined,
  prov: readonly unknown[] | undefined,
): PickedPart {
  const estimated = !prov || prov[0] === "estimated";
  return {
    id: key,
    title: (kind && WIRE_WORDS[kind]) || "Wire",
    how: estimated ? "Estimated" : "Seen in a photo",
    estimated,
  };
}

/** One span as a parabola in eight segments of a three-sided tube; `side` shifts it across the span. */
export function wireTriangles(
  a: [number, number],
  b: [number, number],
  span: Pick<WireSpan, "from_h_m" | "to_h_m" | "sag_m"> & { kind?: string },
  ground: (e: number, n: number) => number,
  side = 0,
  edges?: number[],
): number[] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const radius = wireRadiusM(wireWidthM(span.kind));
  const px = (-(b[1] - a[1]) / len) * side;
  const pn = ((b[0] - a[0]) / len) * side;
  // Rings stand square to the span: `right` is the horizontal perpendicular in world axes, `up` is vertical.
  const rx = (b[1] - a[1]) / len;
  const rz = (b[0] - a[0]) / len;
  const gA = ground(a[0], a[1]);
  const gB = ground(b[0], b[1]);
  const ring = (t: number): THREE.Vector3[] => {
    const e = a[0] + (b[0] - a[0]) * t + px;
    const n = a[1] + (b[1] - a[1]) * t + pn;
    const y = spanHeight(gA + span.from_h_m, gB + span.to_h_m, span.sag_m, t);
    return [0, 1, 2].map((k) => {
      const ang = Math.PI / 2 + (k * 2 * Math.PI) / 3;
      const c = Math.cos(ang) * radius;
      return new THREE.Vector3(e + rx * c, y + Math.sin(ang) * radius, -n + rz * c);
    });
  };
  const out: number[] = [];
  let prev = ring(0);
  for (let i = 1; i <= WIRE_SEGMENTS; i++) {
    const next = ring(i / WIRE_SEGMENTS);
    for (let k = 0; k < 3; k++) {
      const k2 = (k + 1) % 3;
      for (const v of [prev[k]!, next[k]!, next[k2]!, prev[k]!, next[k2]!, prev[k2]!])
        out.push(v.x, v.y, v.z);
      if (edges)
        for (const v of [k, k, k2, k, k2, k2]) {
          const ang = Math.PI / 2 + (v * 2 * Math.PI) / 3;
          edges.push(rx * Math.cos(ang) * radius, Math.sin(ang) * radius, rz * Math.cos(ang) * radius);
        }
    }
    prev = next;
  }
  return out;
}

/** The wires of one chunk as a single mesh, hidden once the camera is past `WIRE_HIDE_M` from all of it. */
export class WireSet extends THREE.LOD {
  constructor(private mesh: THREE.Mesh) {
    super();
    this.add(mesh);
  }
  override update(camera: THREE.Camera) {
    const box = this.mesh.geometry.boundingSphere;
    if (!box) return;
    const at = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    this.mesh.visible = at.distanceTo(box.center) - box.radius < WIRE_HIDE_M;
  }
}

/** Shared by `prop` and `pole`: one kit per point, turned to its heading, hardware from the standard pole keys. */
export function* buildPropSteps(
  features: ChunkFeature[],
  spec: RenderSpec,
  ctx: RecipeContext,
  name: string,
  model: string,
): Generator<number | RecipeStep, Built> {
  const parts = new Map<string, { geoms: THREE.BufferGeometry[]; owners: number[] }>();
  /** Where each drawn street lamp hangs, in the scene's frame: the night view lights these and nothing else. */
  const lampHeads: THREE.Vector3[] = [];
  // Poles, hydrants and signs stand on a sidewalk's top where they stand on one.
  const stand = ctx.standHeight ?? ctx.groundHeight;
  for (const [i, f] of features.entries()) {
    const at = pointOf(f, ctx.frame);
    if (!at) continue;
    const stated = typeof spec.model === "string" && spec.model in KITS ? spec.model : model;
    const kind = text(f, spec, "kind", "pole.kind");
    const utility = flag(f, spec, "utility", "pole.utility");
    const kitName = name === "pole" ? poleKitName(stated, kind, utility) : stated;
    const kit = KITS[kitName]!;
    const material = text(f, spec, "material", "pole.material");
    const color = (name === "pole" && material && MATERIAL_COLOR[material.toLowerCase()]) || kit.color;
    const h = num(f, spec, "height", "pole.height_m") ?? Number(spec.default_height_m ?? kit.height);
    const turn = turnOf(num(f, spec, "heading", "pole.heading_deg"), ctx.hash(f.properties._id));
    const lampStated = flag(f, spec, "lamp", "pole.lamp");
    const hw: Hardware = {
      arms: num(f, spec, "arms", "pole.arms"),
      lamp: kitName === "kit:pole" ? poleLamp(lampStated, utility, kind) : lampStated,
      transformer: flag(f, spec, "transformer", "pole.transformer"),
    };
    const bucket = parts.get(color) ?? { geoms: [], owners: [] };
    parts.set(color, bucket);
    const lampAt = lampHeadOf(kitName, h, hw);
    if (lampAt)
      lampHeads.push(
        new THREE.Vector3(lampAt[0], lampAt[1], 0)
          .applyAxisAngle(new THREE.Vector3(0, 1, 0), turn)
          .add(new THREE.Vector3(at[0], stand(at[0], at[1]), -at[1])),
      );
    for (const g of kit.kit(h, hw)) {
      const placed = g.toNonIndexed().rotateY(turn).translate(at[0], stand(at[0], at[1]), -at[1]);
      bucket.geoms.push(placed);
      for (let t = 0; t < placed.attributes.position!.count / 3; t++) bucket.owners.push(i);
    }
    yield 1;
  }
  const group = new THREE.Group();
  group.name = name;
  group.userData.lampHeads = lampHeads;
  const pickables: Built["pickables"] = [];
  if (name === "pole") {
    // One mesh per chunk-sized cell, so a cell far from the camera hides on its own.
    const cell = Number(ctx.settings["publish.chunk_size_m"] ?? 200) || 200;
    const cells = new Map<
      string,
      { tris: number[]; edges: number[]; owners: number[]; parts: PickedPart[] }
    >();
    for (const [i, f] of features.entries()) {
      const at = pointOf(f, ctx.frame);
      if (!at) continue;
      const key = `${Math.floor(at[0] / cell)}:${Math.floor(at[1] / cell)}`;
      const bucket = cells.get(key) ?? { tris: [], edges: [], owners: [], parts: [] };
      cells.set(key, bucket);
      const lead = (f.properties._p as Record<string, readonly unknown[]> | undefined)?.["wire.spans"];
      const own = (f.properties._pe as Record<string, Record<string, readonly unknown[]>> | undefined)?.[
        "wire.spans"
      ];
      for (const [spanKey, sp] of spansOf(f.properties["wire.spans"])) {
        const part = wirePart(spanKey, sp.kind, own?.[spanKey] ?? lead);
        const to = ctx.frame.toLocal(sp.to[0], sp.to[1], 0);
        const n = Math.max(1, Math.min(6, Math.round(sp.n || 1)));
        for (let c = 0; c < n; c++) {
          const t = wireTriangles(
            at,
            [to[0]!, to[1]!],
            sp,
            stand,
            (c - (n - 1) / 2) * WIRE_SPACING_M,
            bucket.edges,
          );
          for (const v of t) bucket.tris.push(v);
          for (let k = 0; k < t.length / 9; k++) {
            bucket.owners.push(i);
            bucket.parts.push(part);
          }
        }
      }
      yield 1;
    }
    const material = wireMaterial();
    for (const { tris, edges, owners, parts: picked } of cells.values()) {
      if (!tris.length) continue;
      const g = yield* geometrySteps(
        { position: { values: tris, size: 3 }, wireEdge: { values: edges, size: 3 } },
        tris.length / 9,
        "sphere",
      );
      const mesh = new THREE.Mesh(g, material);
      group.add(new WireSet(mesh));
      pickables.push({ mesh, owner: (face) => owners[face] ?? -1, part: (face) => picked[face] ?? null });
    }
  }
  for (const [color, { geoms, owners }] of parts) {
    const merged = yield* mergeNonIndexedSteps(geoms);
    const mesh = new THREE.Mesh(merged, withSeqFilter(new THREE.MeshLambertMaterial({ color })));
    mesh.castShadow = !ctx.lowPower;
    group.add(mesh);
    pickables.push({ mesh, owner: (face) => owners[face] ?? -1 });
  }
  return { object: group, pickables, features };
}

export const prop = defineSteppedRecipe({
  name: "prop",
  steps: (features, spec, ctx) => buildPropSteps(features, spec, ctx, "prop", "kit:post"),
});

/** A utility or lamp pole: the prop kits with the standard `pole.*` keys read by default. */
export const pole = defineSteppedRecipe({
  name: "pole",
  steps: (features, spec, ctx) => buildPropSteps(features, spec, ctx, "pole", "kit:pole"),
});

export function* mergeNonIndexedSteps(
  parts: THREE.BufferGeometry[],
): Generator<RecipeStep, THREE.BufferGeometry> {
  const pos: number[] = [];
  yield* inSlices(
    "layer triangles",
    parts,
    TRIANGLE_SLICE,
    (p) => {
      for (const v of p.attributes.position!.array as Float32Array) pos.push(v);
    },
    (p) => p.attributes.position!.count / 3,
  );
  return yield* geometrySteps({ position: { values: pos, size: 3 } }, pos.length / 9);
}
