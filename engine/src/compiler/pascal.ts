// The one way into Pascal's part code (engine/pascal/): Pascal nodes in, triangles with their part and
// finish out. Pure functions: no browser, no editor, no network. Metres, y up, the site at the origin.
//
//   const { pos, out, part, parts } = buildPascal([
//     { type: "level", id: "level_1" },
//     { type: "wall", id: "wall_1", parentId: "level_1", start: [0, 0], end: [6, 0],
//       slots: { a: "scene:wall", b: "scene:wall" } },
//     { type: "window", id: "window_1", parentId: "wall_1", wallId: "wall_1", position: [3, 1.5, 0] },
//   ]);
//
// A finish is whatever name the node's `slots` give it: "scene:wall" comes back as "wall". A slot nobody
// painted comes back as null, so a caller can refuse it. A node's slots are listed in docs/pascal-parts.md.
import { Euler, Matrix4, Quaternion, Vector3 } from "three";
import type { z } from "zod";
import { worldPoses } from "../../pascal/core/procedural-items/world-pose";
import { BeamNode } from "../../pascal/core/schema/nodes/beam";
import { BlockNode } from "../../pascal/core/schema/nodes/block";
import { BuildingNode } from "../../pascal/core/schema/nodes/building";
import { CeilingNode } from "../../pascal/core/schema/nodes/ceiling";
import { ChimneyNode } from "../../pascal/core/schema/nodes/chimney";
import { ColumnNode } from "../../pascal/core/schema/nodes/column";
import { CupolaNode } from "../../pascal/core/schema/nodes/cupola";
import { DoorNode } from "../../pascal/core/schema/nodes/door";
import { DormerNode } from "../../pascal/core/schema/nodes/dormer";
import { DownspoutNode } from "../../pascal/core/schema/nodes/downspout";
import { FenceNode } from "../../pascal/core/schema/nodes/fence";
import { FenceGateNode, FenceOpeningNode } from "../../pascal/core/schema/nodes/fence-feature";
import { GutterNode } from "../../pascal/core/schema/nodes/gutter";
import { HedgeNode } from "../../pascal/core/schema/nodes/hedge";
import { LevelNode } from "../../pascal/core/schema/nodes/level";
import { RockNode } from "../../pascal/core/schema/nodes/rock";
import { RoofNode } from "../../pascal/core/schema/nodes/roof";
import { RoofSegmentNode } from "../../pascal/core/schema/nodes/roof-segment";
import { SiteNode } from "../../pascal/core/schema/nodes/site";
import { SkylightNode } from "../../pascal/core/schema/nodes/skylight";
import { SlabNode } from "../../pascal/core/schema/nodes/slab";
import { SolarPanelNode } from "../../pascal/core/schema/nodes/solar-panel";
import { StairNode } from "../../pascal/core/schema/nodes/stair";
import { StairSegmentNode } from "../../pascal/core/schema/nodes/stair-segment";
import { TreeNode } from "../../pascal/core/schema/nodes/tree";
import { WallNode } from "../../pascal/core/schema/nodes/wall";
import { WindowNode } from "../../pascal/core/schema/nodes/window";
import { ZoneNode } from "../../pascal/core/schema/nodes/zone";
import type { AnyNode } from "../../pascal/core/schema/types";
import { createBuiltinGeometryBuilder } from "../../pascal/nodes/geometry";
import {
  buildPlainHedgeGeometry,
  resolveHedgeGeometryDependenciesForNodes,
} from "../../pascal/nodes/hedge/plain-geometry";
import {
  buildPlainTreeGeometry,
  resolveTreeGeometryDependenciesForNodes,
} from "../../pascal/nodes/tree/plain-geometry";

/** Kinds that become triangles, each with the schema that checks it and fills in what is missing. */
const DRAWN = {
  beam: BeamNode,
  block: BlockNode,
  ceiling: CeilingNode,
  chimney: ChimneyNode,
  column: ColumnNode,
  cupola: CupolaNode,
  door: DoorNode,
  dormer: DormerNode,
  downspout: DownspoutNode,
  fence: FenceNode,
  "fence-gate": FenceGateNode,
  "fence-opening": FenceOpeningNode,
  gutter: GutterNode,
  hedge: HedgeNode,
  rock: RockNode,
  roof: RoofNode,
  "roof-segment": RoofSegmentNode,
  skylight: SkylightNode,
  slab: SlabNode,
  "solar-panel": SolarPanelNode,
  stair: StairNode,
  "stair-segment": StairSegmentNode,
  tree: TreeNode,
  wall: WallNode,
  window: WindowNode,
};
/** Kinds that only hold or place others. */
const HOLDERS = {
  building: BuildingNode,
  level: LevelNode,
  site: SiteNode,
  zone: ZoneNode,
};
const SCHEMAS = { ...DRAWN, ...HOLDERS };
export type PascalKind = keyof typeof SCHEMAS;
export const DRAWN_KINDS = Object.keys(DRAWN) as PascalKind[];

/**
 * A Pascal node as a caller writes it: only `type`, `id` and what differs from Pascal's defaults.
 * `id` starts with its kind (`wall_1`); `parentId` says what it stands on, a window's wall or a wall's level.
 * `slots` names the finish of each surface, e.g. `{ frame: "scene:trim" }`.
 */
export type PascalNode = {
  [K in PascalKind]: Omit<z.input<(typeof SCHEMAS)[K]>, "type" | "id" | "slots"> & {
    type: K;
    id: string;
    slots?: Record<string, string>;
  };
}[PascalKind];

/** One surface of one node. */
export interface PascalPart {
  /** The id of the node it came from. */
  node: string;
  kind: PascalKind;
  /** Which of the node's surfaces, e.g. `frame`, `glass`, `hardware`. */
  slot: string;
  /** The name the node's `slots` gave this surface, or null when nobody painted it. */
  finish: string | null;
}

export interface PascalTriangles {
  /** 9 numbers a triangle, wound so it faces the way `out` points. */
  pos: Float32Array;
  /** 3 numbers a triangle: the unit direction it faces. */
  out: Float32Array;
  /** One per triangle: an index into `parts`. */
  part: Uint32Array;
  parts: PascalPart[];
}

/**
 * What sits on a roof slope. Pascal's builder seats these itself, working from the pose the node stores;
 * taking the placed pose as well would seat them twice.
 */
const SEATED = new Set<string>(["chimney", "cupola", "gutter", "skylight", "solar-panel"]);

const ONE = new Vector3(1, 1, 1);

/** The pose a node stores: a position, and a turn about y or three Euler angles. */
function storedPose(node: AnyNode): Matrix4 {
  const { position = [0, 0, 0], rotation = 0 } = node as {
    position?: [number, number, number];
    rotation?: number | [number, number, number];
  };
  const turn = typeof rotation === "number" ? new Euler(0, rotation, 0) : new Euler(...rotation);
  return new Matrix4().compose(new Vector3(...position), new Quaternion().setFromEuler(turn), ONE);
}

/** Where every node stands, in the site's own coordinates. */
function placer(nodes: Record<string, AnyNode>) {
  const poses = worldPoses(nodes);
  const placed = (id: string): Matrix4 => {
    const pose = poses.pose(id);
    if (!pose) return new Matrix4();
    const [x, y, z] = pose.axes.map((axis) => new Vector3(...axis)) as [Vector3, Vector3, Vector3];
    return new Matrix4().makeBasis(x, y, z).setPosition(...pose.position);
  };
  return (node: AnyNode): Matrix4 => {
    if (!SEATED.has(node.type) && node.type !== "downspout") return placed(node.id);
    const segment = node.parentId ? nodes[node.parentId] : undefined;
    if (segment?.type !== "roof-segment")
      throw new Error(`${node.id}: a ${node.type} stands on a roof-segment`);
    const roof = placed(segment.id);
    // A downspout comes back already in its roof segment's coordinates.
    return node.type === "downspout" ? roof : roof.multiply(storedPose(node));
  };
}

const problems = (e: z.ZodError) =>
  e.issues.map((i) => `${i.path.join(".") || "node"}: ${i.message}`).join("; ");

/** The field a node names its host by, beside `parentId`. */
const HOST_FIELD: Partial<Record<string, string>> = {
  wall: "wallId",
  "roof-segment": "roofSegmentId",
  dormer: "dormerId",
};

/** Check every node, fill Pascal's defaults, and list each child on its parent. */
function readNodes(input: readonly PascalNode[]): Record<string, AnyNode> {
  const kindOf = new Map<string, string>();
  for (const { id, type } of input) {
    if (!Object.hasOwn(SCHEMAS, type)) throw new Error(`${id}: no part code for kind "${type}"`);
    if (kindOf.has(id)) throw new Error(`${id}: two nodes share this id`);
    kindOf.set(id, type);
  }
  const nodes: Record<string, AnyNode> = {};
  for (const raw of input) {
    const { shape } = SCHEMAS[raw.type];
    if (raw.parentId && !kindOf.has(raw.parentId))
      throw new Error(`${raw.id}: no node ${raw.parentId} to stand on`);
    // `slots` is ours to read on every kind; Pascal's plants have no such field.
    const extra = Object.keys(raw).filter((k) => k !== "slots" && !Object.hasOwn(shape, k));
    if (extra.length) throw new Error(`${raw.id}: a ${raw.type} has no field ${extra.join(", ")}`);
    const host = HOST_FIELD[kindOf.get(raw.parentId ?? "") ?? ""];
    const read = SCHEMAS[raw.type].safeParse(
      host && Object.hasOwn(shape, host) ? { [host]: raw.parentId, ...raw } : raw,
    );
    if (!read.success) throw new Error(`${raw.id}: ${problems(read.error)}`);
    nodes[raw.id] = read.data as AnyNode;
  }
  for (const node of Object.values(nodes)) {
    const parent = node.parentId ? (nodes[node.parentId] as { children?: unknown[] }) : undefined;
    if (!parent) continue;
    parent.children ??= [];
    if (!parent.children.includes(node.id)) parent.children.push(node.id);
  }
  return nodes;
}

function hidden(node: AnyNode, nodes: Record<string, AnyNode>): boolean {
  for (let n: AnyNode | undefined = node, hops = 0; n && hops < 64; hops++) {
    if (n.visible === false) return true;
    n = n.parentId ? nodes[n.parentId] : undefined;
  }
  return false;
}

const finishName = (ref: string | undefined): string | null =>
  ref?.startsWith("scene:") ? ref.slice(6) : ref?.startsWith("#") ? ref : null;

/** Build every node. Throws on a kind with no part code, a node Pascal's schema refuses, or a missing parent. */
export function buildPascal(
  input: readonly PascalNode[],
  /** How full trees and hedges are drawn; everything else has one version. */
  { plants = "near" }: { plants?: "near" | "far" } = {},
): PascalTriangles {
  const nodes = readNodes(input);
  const painted = new Map(input.map((n) => [n.id, n.slots]));
  const build = createBuiltinGeometryBuilder(nodes);
  const place = placer(nodes);
  const detail = plants === "near" ? "high" : "low";
  const pos: number[] = [];
  const out: number[] = [];
  const part: number[] = [];
  const parts: PascalPart[] = [];
  const drawn = new Set<string>(DRAWN_KINDS);

  for (const node of Object.values(nodes)) {
    if (!drawn.has(node.type) || hidden(node, nodes)) continue;
    // Pascal's exporter always takes the far version of a plant, so the near one is asked for here.
    const result =
      node.type === "tree"
        ? buildPlainTreeGeometry({
            node,
            deps: resolveTreeGeometryDependenciesForNodes(node, nodes),
            detail,
            depsVersion: "",
          })
        : node.type === "hedge"
          ? buildPlainHedgeGeometry({
              node,
              deps: resolveHedgeGeometryDependenciesForNodes(node, nodes),
              detail,
              depsVersion: "",
            })
          : build(node);
    // Pascal joins the segments of a roof into one shell and gives it to the roof.
    if (!result && node.type === "roof-segment") continue;
    if (!result)
      throw new Error(`${node.id}: Pascal could not build this ${node.type} (is what it stands on there?)`);
    const world = place(node);
    const slots = new Map(result.materialSlots.map((s) => [s.slotId, s]));
    const ids = new Map<string, number>();
    for (const p of result.parts) {
      // Click targets in Pascal's editor: a gate or an opening has one filling its gap.
      if (p.visible === false || slots.get(p.materialSlot)?.parameters?.visible === false) continue;
      let id = ids.get(p.materialSlot);
      if (id === undefined) {
        const s = slots.get(p.materialSlot);
        const finish =
          finishName(s?.materialRef) ??
          finishName(painted.get(node.id)?.[p.materialSlot]) ??
          finishName(s?.fallbackRef);
        id = parts.push({ node: node.id, kind: node.type as PascalKind, slot: p.materialSlot, finish }) - 1;
        ids.set(p.materialSlot, id);
      }
      const base = p.localMatrix ? world.clone().multiply(new Matrix4().fromArray(p.localMatrix)) : world;
      const copies = p.instanceMatrices ? p.instanceMatrices.length / 16 : 1;
      const count = p.indices ? p.indices.length : p.positions.length / 3;
      for (let copy = 0; copy < copies; copy++) {
        const m = p.instanceMatrices
          ? base.clone().multiply(new Matrix4().fromArray(p.instanceMatrices, copy * 16))
          : base;
        // A mirroring matrix turns a triangle inside out; reading its corners backwards turns it back.
        const mirrored = m.determinant() < 0;
        const corner = (i: number) =>
          new Vector3().fromArray(p.positions, (p.indices ? p.indices[i]! : i) * 3).applyMatrix4(m);
        for (let i = 0; i + 2 < count; i += 3) {
          const a = corner(i);
          const b = corner(mirrored ? i + 2 : i + 1);
          const d = corner(mirrored ? i + 1 : i + 2);
          const facing = b.clone().sub(a).cross(d.clone().sub(a));
          const length = facing.length();
          if (!(length > 1e-10)) continue; // no area
          pos.push(...a, ...b, ...d);
          out.push(...facing.divideScalar(length));
          part.push(id);
        }
      }
    }
  }
  return { pos: Float32Array.from(pos), out: Float32Array.from(out), part: Uint32Array.from(part), parts };
}
