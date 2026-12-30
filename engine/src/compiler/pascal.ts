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
import { wallSupportForNodes } from "../../pascal/core/lib/opening-floor-datum";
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
import { DownspoutNode, downspoutMount } from "../../pascal/core/schema/nodes/downspout";
import { FenceNode } from "../../pascal/core/schema/nodes/fence";
import { FenceGateNode, FenceOpeningNode } from "../../pascal/core/schema/nodes/fence-feature";
import { GutterNode } from "../../pascal/core/schema/nodes/gutter";
import { HedgeNode } from "../../pascal/core/schema/nodes/hedge";
import { LevelNode } from "../../pascal/core/schema/nodes/level";
import { RockNode } from "../../pascal/core/schema/nodes/rock";
import { RoofNode } from "../../pascal/core/schema/nodes/roof";
import { drawsApartFromRoof } from "../../pascal/core/schema/nodes/roof-glazing";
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
import { getWallTopOver } from "../../pascal/core/services/storey";
import { getWallCurveLength } from "../../pascal/core/systems/wall/wall-curve";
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

/** What a kind has to stand on. Pascal draws a window with no wall in mid-air and leaves the wall solid. */
const STANDS_ON: Partial<Record<string, readonly string[]>> = {
  window: ["wall", "dormer", "roof-segment"],
  door: ["wall", "roof-segment"],
  "fence-gate": ["fence"],
  "fence-opening": ["fence"],
  "roof-segment": ["roof"],
  "stair-segment": ["stair"],
  dormer: ["roof-segment"],
  chimney: ["roof-segment"],
  cupola: ["roof-segment"],
  gutter: ["roof-segment"],
  downspout: ["roof-segment"],
  skylight: ["roof-segment"],
  "solar-panel": ["roof-segment"],
};

function checkHost(raw: PascalNode, kindOf: Map<string, string>): void {
  const parent = raw.parentId ? kindOf.get(raw.parentId) : undefined;
  if (raw.parentId && !parent) throw new Error(`${raw.id}: no node ${raw.parentId} to stand on`);
  const hosts = STANDS_ON[raw.type];
  if (hosts && !hosts.includes(parent ?? ""))
    throw new Error(`${raw.id}: a ${raw.type} needs a parentId that is a ${hosts.join(" or a ")}`);
  if (!hosts) return;
  for (const field of Object.values(HOST_FIELD)) {
    const named = (raw as Record<string, unknown>)[field!];
    if (named && named !== raw.parentId)
      throw new Error(`${raw.id}: ${field} ${named} is not its parentId ${raw.parentId}`);
  }
}

/** The first field inside `raw` that Pascal's schema threw away: a misspelling, below the top level. */
function dropped(raw: unknown, read: unknown, path = ""): string | null {
  if (!raw || typeof raw !== "object" || !read || typeof read !== "object") return null;
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    const at = path ? `${path}.${key}` : key;
    if (!Object.hasOwn(read, key)) {
      if (path) return at;
      continue;
    }
    const inner = dropped(value, (read as Record<string, unknown>)[key], at);
    if (inner) return inner;
  }
  return null;
}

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
    checkHost(raw, kindOf);
    // `slots` is ours to read on every kind; Pascal's plants have no such field.
    const extra = Object.keys(raw).filter((k) => k !== "slots" && !Object.hasOwn(shape, k));
    if (extra.length) throw new Error(`${raw.id}: a ${raw.type} has no field ${extra.join(", ")}`);
    const host = HOST_FIELD[kindOf.get(raw.parentId ?? "") ?? ""];
    const read = SCHEMAS[raw.type].safeParse(
      host && Object.hasOwn(shape, host) ? { [host]: raw.parentId, ...raw } : raw,
    );
    if (!read.success) throw new Error(`${raw.id}: ${problems(read.error)}`);
    const lost = dropped(raw, read.data);
    if (lost) throw new Error(`${raw.id}: a ${raw.type} has no field ${lost}`);
    nodes[raw.id] = read.data as AnyNode;
  }
  for (const node of Object.values(nodes)) {
    const parent = node.parentId ? (nodes[node.parentId] as { children?: unknown[] }) : undefined;
    if (!parent) continue;
    parent.children ??= [];
    if (!parent.children.includes(node.id)) parent.children.push(node.id);
  }
  for (const node of Object.values(nodes))
    for (const child of (node as { children?: string[] }).children ?? [])
      if (nodes[child] && nodes[child].parentId !== node.id)
        throw new Error(`${node.id}: it lists ${child}, whose parentId is ${nodes[child].parentId}`);
  return nodes;
}

/** Refuse what Pascal would draw in the wrong place, or not at all. */
function checkPlaces(nodes: Record<string, AnyNode>): void {
  for (const node of Object.values(nodes)) {
    checkOnWall(node, nodes);
    const stair = nodes[node.parentId ?? ""] as StairNode | undefined;
    if (node.type === "stair-segment" && node.visible && stair && stair.stairType !== "straight")
      throw new Error(`${node.id}: a ${stair.stairType} stair has no segments`);
    const gutter = node.type === "downspout" ? downspoutMount(node).gutterId : undefined;
    if (gutter && nodes[gutter]?.parentId !== node.parentId)
      throw new Error(`${node.id}: its gutter ${gutter} is not on ${node.parentId}`);
  }
}

/** A wall's height above its own base, at its highest between two points along it. */
function wallHeight(wall: WallNode, nodes: Record<string, AnyNode>, from: number, to: number): number {
  const base = wallSupportForNodes(wall, nodes).elevation;
  const length = getWallCurveLength(wall);
  let top = 0;
  // A gable's peak falls between the ends, so look along the way too.
  for (let i = 0; i <= 8; i++) {
    const at = Math.min(length, Math.max(0, from + ((to - from) * i) / 8));
    top = Math.max(top, getWallTopOver(wall, wall.parentId ?? "", nodes, base, at, at) - base);
  }
  return top;
}

/** How far an opening may overhang its wall, in metres: the slack in a measured house, not a mistake. */
const OVERHANG = 0.15;

/** Pascal draws an opening that misses its wall in mid-air. */
function checkOnWall(node: AnyNode, nodes: Record<string, AnyNode>): void {
  if (node.type !== "window" && node.type !== "door") return;
  const { position, width, height, openingShape } = node as WindowNode | DoorNode;
  const wall = nodes[node.parentId ?? ""] as WallNode | undefined;
  if (wall?.type !== "wall") return;
  const [x, y, z] = position;
  const length = getWallCurveLength(wall);
  const [left, right] = [x - width / 2, x + width / 2];
  // Under a slope, both top corners of a rectangle have to fit; an arch only has to fit somewhere.
  const top =
    openingShape === "rectangle"
      ? Math.min(wallHeight(wall, nodes, left, left), wallHeight(wall, nodes, right, right))
      : wallHeight(wall, nodes, left, right);
  const off =
    left < -OVERHANG || right > length + OVERHANG
      ? `past the end of ${wall.id}, which is ${length.toFixed(2)} long`
      : y - height / 2 < -OVERHANG || y + height / 2 > top + OVERHANG
        ? `above or below ${wall.id}, which is ${top.toFixed(2)} high there`
        : Math.abs(z) > 0.5
          ? `${Math.abs(z)} out from ${wall.id}`
          : null;
  if (off) throw new Error(`${node.id}: this ${node.type} is ${off}`);
}

/** Nothing to draw is right for a bare opening, a wall that is all opening, and a roof or stair whose pieces draw themselves or are hidden. */
function mayBeEmpty(node: AnyNode, nodes: Record<string, AnyNode>, all: Record<string, AnyNode>): boolean {
  if (node.type === "fence-opening") return true;
  if (node.type === "window" || node.type === "door")
    return (node as WindowNode | DoorNode).openingKind === "opening";
  // An opening as big as its wall leaves none of it.
  if (node.type === "wall") {
    const wall = node as WallNode;
    const length = getWallCurveLength(wall);
    const opening = (n: AnyNode) => n.parentId === node.id && (n.type === "window" || n.type === "door");
    return length > 0 && wallHeight(wall, nodes, 0, length) > 0 && Object.values(nodes).some(opening);
  }
  if (node.type !== "roof" && node.type !== "stair") return false;
  const pieces = Object.values(all).filter(
    (n) => n.parentId === node.id && n.type === `${node.type}-segment`,
  );
  return (
    pieces.length > 0 &&
    pieces.every((n) => n.visible === false || (n.type === "roof-segment" && drawsApartFromRoof(n)))
  );
}

function hidden(node: AnyNode, nodes: Record<string, AnyNode>): boolean {
  for (let n: AnyNode | undefined = node, hops = 0; n && hops < 64; hops++) {
    if (n.visible === false) return true;
    n = n.parentId ? nodes[n.parentId] : undefined;
  }
  return false;
}

const finishName = (ref: string | undefined): string | null =>
  ref?.startsWith("scene:") ? ref.slice(6) || null : ref?.startsWith("#") ? ref : null;

/** Paint on a roof segment is lost when its roof draws it, or when a ...MaterialPreset has already said. */
function checkPaint(
  id: string,
  slots: Record<string, string> | undefined,
  drawn: Map<string, string | null>,
): void {
  for (const [slot, ref] of Object.entries(slots ?? {}))
    if (!drawn.has(slot) || drawn.get(slot) !== finishName(ref))
      throw new Error(
        `${id}: slot ${slot} does nothing here; paint its roof, or set the segment's own ...MaterialPreset`,
      );
}

/** Build every node. Throws, naming the node, on one it cannot draw as asked: nothing is left out quietly. */
export function buildPascal(
  input: readonly PascalNode[],
  /** How full trees and hedges are drawn; everything else has one version. */
  { plants = "near" }: { plants?: "near" | "far" } = {},
): PascalTriangles {
  const all = readNodes(input);
  // Hidden means gone: a hidden window leaves no hole and a hidden slab lifts no wall. A stair needs its
  // hidden segments, to know where the next one starts, and leaves them out itself.
  // A hidden level stays, holding nothing: the levels above it are stacked on its height.
  const gone = (n: AnyNode) =>
    !Object.hasOwn(HOLDERS, n.type) &&
    (n.type === "stair-segment" ? hidden(all[n.parentId ?? ""]!, all) : hidden(n, all));
  const nodes = Object.fromEntries(Object.entries(all).filter(([, n]) => !gone(n)));
  checkPlaces(nodes);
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
    if (!drawn.has(node.type)) continue;
    // A stair draws its own segments, as slots named `<segment id>:body`.
    if (node.type === "stair-segment") continue;
    const first = part.length;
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
    // Pascal joins plain segments of a roof into one shell and gives it to the roof.
    if (!result && node.type === "roof-segment") {
      checkPaint(node.id, painted.get(node.id), new Map());
      continue;
    }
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
          finishName(s?.fallbackRef) ??
          // A roof's heel, the strip between wall and eaves, defaults to the finish of the wall below it.
          // Only a name the caller gave: Pascal's own defaults are colours and library names.
          (s?.defaultRef?.startsWith("scene:") ? finishName(s.defaultRef) : null);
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
          if (![...a, ...b, ...d].every((n) => Math.abs(n) < 1e6))
            throw new Error(`${node.id}: a corner of its ${p.materialSlot} is nowhere near the site`);
          if (!(length > 1e-10)) continue; // no area
          pos.push(...a, ...b, ...d);
          out.push(...facing.divideScalar(length));
          part.push(id);
        }
      }
    }
    if (node.type === "roof-segment")
      checkPaint(node.id, painted.get(node.id), new Map([...ids].map(([k, i]) => [k, parts[i]!.finish])));
    if (part.length === first && !mayBeEmpty(node, nodes, all))
      throw new Error(
        `${node.id}: this ${node.type} has nothing to draw (no length, no height or no pieces?)`,
      );
  }
  return { pos: Float32Array.from(pos), out: Float32Array.from(out), part: Uint32Array.from(part), parts };
}
