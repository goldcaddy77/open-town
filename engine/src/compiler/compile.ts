// The house compiler: a plan and a description in, triangles out, each with its finish and part. Pure and
// deterministic: the same two inputs give the same bytes. The plan and the description become a list of
// Pascal nodes (levels, walls, windows, doors, roofs, blocks, fences, trees); `buildPascal` draws them in one
// call, and each triangle it returns goes to the `MeshBuilder` with its finish, its part and its baked
// darkening. Nothing is drawn by hand here: a surface the compiler wants is a node.

import { createBoxBlockTopology } from "../../pascal/core/schema/nodes/block";
import { cutAtHeights, FINISHES, type FinishName, type Mesh, MeshBuilder, type V3 } from "./mesh";
import { buildPascal, type PascalNode } from "./pascal";
import {
  type Description,
  type Plan,
  readDescription,
  readPlan,
  SIDES,
  type CompilerSide as Side,
} from "./plan";
import { crown, type Facet, mound, seedOf } from "./plants";

type Block = Plan["blocks"][number];

/** Tier indexes for a part's `from` and `until`. */
const NEAR = 0;
const MIDDLE = 1;
const FAR = 2;
const FARTHEST = 3;

export type Palette = Record<FinishName, string>;

export function paletteOf(d: Description): Palette {
  const f = d.finish;
  return {
    wall2: f.wall2 ?? f.wall,
    stone: f.stone,
    block: f.block,
    shutter: f.shutter ?? f.trim,
    light: f.light,
    walk: f.walk,
    hedge: d.hedge ?? d.trees.leaf,
    drive: f.drive,
    door2: f.door2 ?? f.door,
    chimney: f.chimney,
    bed: f.bed,
    metal: f.metal,
    utility: f.utility,
    leaf2: d.trees.leaf2 ?? d.trees.leaf,
    wall: d.finish.wall,
    trim: d.finish.trim,
    roof: d.finish.roof,
    door: d.finish.door,
    foundation: d.finish.foundation,
    porch_floor: d.finish.porch,
    railing: d.finish.trim,
    garage: d.finish.garage ?? d.finish.wall,
    garage2: d.finish.garage2 ?? d.finish.garage ?? d.finish.wall,
    glass: "#2b3a47",
    fence: d.finish.fence,
    leaf: d.trees.leaf,
    trunk: d.trees.trunk,
  };
}

interface Wall {
  /** The wall's left end as seen from outside, at the ground. */
  o: readonly [number, number];
  /** Unit step along the wall, left to right as seen from outside. */
  t: readonly [number, number];
  /** Outward unit normal. */
  n: readonly [number, number];
  len: number;
}

function wallOf(b: Block, side: Side): Wall {
  switch (side) {
    case "front":
      return { o: [b.x, b.z + b.d], t: [1, 0], n: [0, 1], len: b.w };
    case "back":
      return { o: [b.x + b.w, b.z], t: [-1, 0], n: [0, -1], len: b.w };
    case "right":
      return { o: [b.x + b.w, b.z + b.d], t: [0, -1], n: [1, 0], len: b.d };
    case "left":
      return { o: [b.x, b.z], t: [0, 1], n: [-1, 0], len: b.d };
  }
}

const at = (w: Wall, s: number, y: number, off = 0): V3 => [
  w.o[0] + w.t[0] * s + w.n[0] * off,
  y,
  w.o[1] + w.t[1] * s + w.n[1] * off,
];

/** What the ground storey, the upper storeys and the gable ends of a block are finished in. */
const wallsOf = (b: Block) => {
  const upper = b.upper ?? b.base;
  return { ground: b.base, upper, gable: b.gable ?? upper };
};

/** Where the foundation ends and the siding starts, above the ground. */
const sidingFrom = (d: Description) => {
  if ((d.siding_from_m ?? 0) > d.floor_m)
    throw new Error("siding_from_m: siding starts above the first floor");
  return d.siding_from_m ?? d.floor_m;
};

/** Walls rise to here (eave level) above the ground. */
const eaveY = (b: Block, d: Description) => d.floor_m + b.storeys * d.storey_m;

/** Height of a porch's roof above the ground, and of the posts that hold it up above the porch floor. */
const postHeight = (d: Description) => d.storey_m * 0.85;

function shadeFn(plan: Plan, d: Description) {
  const porches = plan.porches.map((q) => {
    const b = plan.blocks.find((x) => x.id === q.block)!;
    const w = wallOf(b, q.side);
    const a = at(w, q.from * w.len, 0);
    const c = at(w, q.to * w.len, 0, q.depth);
    return {
      x0: Math.min(a[0], c[0]),
      x1: Math.max(a[0], c[0]),
      z0: Math.min(a[2], c[2]),
      z1: Math.max(a[2], c[2]),
    };
  });
  const roofY = d.floor_m + postHeight(d);
  // A little wider than the wall's footprint, so a trim board on the wall is darkened like the wall under it.
  const M = 0.06;
  return (p: V3): number => {
    let s = 1;
    // Where the wall meets the ground.
    if (p[1] < 0.6) s *= 0.7 + 0.3 * (Math.max(0, p[1]) / 0.6);
    // Under the eaves: only along the sides that have an eave, not along a gable end.
    for (const b of plan.blocks) {
      if (b.roof.overhang <= 0) continue;
      const T = eaveY(b, d);
      if (!(p[1] > T - 0.6 && p[1] <= T)) continue;
      const inX = p[0] >= b.x - M && p[0] <= b.x + b.w + M;
      const inZ = p[2] >= b.z - M && p[2] <= b.z + b.d + M;
      if (!inX || !inZ) continue;
      const onFrontBack = Math.abs(p[2] - b.z) <= M || Math.abs(p[2] - (b.z + b.d)) <= M;
      const onEnds = Math.abs(p[0] - b.x) <= M || Math.abs(p[0] - (b.x + b.w)) <= M;
      const eave =
        b.roof.kind !== "gable" ? onFrontBack || onEnds : b.roof.ridge === "x" ? onFrontBack : onEnds;
      if (eave) s *= 1 - 0.25 * (1 - (T - p[1]) / 0.6);
    }
    // In a porch.
    for (const q of porches) {
      if (
        p[0] >= q.x0 - 0.01 &&
        p[0] <= q.x1 + 0.01 &&
        p[2] >= q.z0 - 0.01 &&
        p[2] <= q.z1 + 0.01 &&
        p[1] < roofY
      ) {
        s *= 0.75;
      }
    }
    return s;
  };
}

/** What a node is in the plan, so its parts can say where they came from and which tiers show them. */
interface Role {
  kind: string;
  source: string;
  /** The tiers it is drawn in, by slot: the last tier index; a slot not listed takes `rest`. */
  until: Record<string, number>;
  rest: number;
  /** The first tier index it is drawn in. */
  from?: number;
}

const wallThickness = 0.2;
const paint = (slots: Record<string, FinishName>): Record<string, string> =>
  Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, `scene:${v}`]));
const sanitize = (id: string) => id.replace(/[^a-z0-9]/gi, "-");

/** A box block standing on its base, centred on `at` in x and z, `y` up. */
function box(id: string, parentId: string, at: V3, size: V3, finish: FinishName, rotation = 0): PascalNode {
  return {
    type: "block",
    id,
    parentId,
    position: [at[0], at[1], at[2]],
    rotation,
    topology: createBoxBlockTopology(size[0], size[1], size[2]),
    slots: paint({ body: finish }),
  };
}

/**
 * A solid with the footprint, walls and roof of a block, all in one: the farthest version. Its ridge runs
 * along x, so a block whose ridge runs along z is turned a quarter and given its own sides swapped.
 */
function hull(id: string, parentId: string, blk: Block, d: Description): PascalNode {
  const turned = blk.roof.kind !== "flat" && blk.roof.ridge === "z";
  const [w, dd] = turned ? [blk.d, blk.w] : [blk.w, blk.d];
  const T = eaveY(blk, d);
  const [hw, hd] = [w / 2, dd / 2];
  const R = T + hd * Math.tan((d.roof_pitch_deg * Math.PI) / 180);
  // A hip roof's ends slope in to the ridge at the same pitch.
  const hipIn = blk.roof.kind === "hip" ? Math.min(hd, hw - 0.01) : 0;
  const end = blk.roof.kind === "hip" ? "roof" : "wall";
  const v: Record<string, [number, number, number]> = {
    bFL: [-hw, 0, hd],
    bFR: [hw, 0, hd],
    bBR: [hw, 0, -hd],
    bBL: [-hw, 0, -hd],
    eFL: [-hw, T, hd],
    eFR: [hw, T, hd],
    eBR: [hw, T, -hd],
    eBL: [-hw, T, -hd],
    rL: [-hw + hipIn, R, 0],
    rR: [hw - hipIn, R, 0],
  };
  const walls: [string, string[], "wall" | "roof"][] = [
    ["front", ["bFL", "bFR", "eFR", "eFL"], "wall"],
    ["back", ["bBR", "bBL", "eBL", "eBR"], "wall"],
    ["right", ["bFR", "bBR", "eBR", "eFR"], "wall"],
    ["left", ["bBL", "bFL", "eFL", "eBL"], "wall"],
  ];
  const tops: [string, string[], "wall" | "roof"][] =
    blk.roof.kind === "flat"
      ? [["top", ["eBL", "eFL", "eFR", "eBR"], "roof"]]
      : [
          ["slope-front", ["eFL", "eFR", "rR", "rL"], "roof"],
          ["slope-back", ["eBR", "eBL", "rL", "rR"], "roof"],
          ["gable-right", ["eFR", "eBR", "rR"], end],
          ["gable-left", ["eBL", "eFL", "rL"], end],
        ];
  const faces = [...walls, ...tops];
  const used = new Set(faces.flatMap(([, ring]) => ring));
  const edges = new Map<string, [string, string]>();
  for (const [, ring] of faces)
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      edges.set([a, b].sort().join("|"), [a, b]);
    });
  return {
    type: "block",
    id,
    parentId,
    position: [blk.x + blk.w / 2, 0, blk.z + blk.d / 2],
    rotation: turned ? Math.PI / 2 : 0,
    topology: {
      vertices: Object.entries(v)
        .filter(([k]) => used.has(k))
        .map(([k, position]) => ({ id: k, position })),
      edges: [...edges].map(([k, vertexIds]) => ({ id: k, vertexIds })),
      faces: faces.map(([k, vertexIds, materialSlot]) => ({
        id: k,
        vertexIds,
        materialSlot,
      })),
    },
    slots: paint({ wall: "wall", roof: "roof" }),
  };
}

/** The nodes of one house, and what each node is. */
export function houseNodes(plan: Plan, d: Description): { nodes: PascalNode[]; roles: Map<string, Role> } {
  const nodes: PascalNode[] = [];
  const roles = new Map<string, Role>();
  const add = (n: PascalNode, role: Role) => {
    nodes.push(n);
    roles.set(n.id, role);
  };
  const ground = "level_ground";
  nodes.push({ type: "building", id: "building_yard" });
  nodes.push({
    type: "level",
    id: ground,
    parentId: "building_yard",
    height: 3,
  });
  // Raised things (a porch's posts and railing) stand on a level lifted to the porch floor.
  const raised = "level_porch";
  nodes.push({ type: "building", id: "building_porch" });
  nodes.push({
    type: "level",
    id: raised,
    parentId: "building_porch",
    height: 3,
    baseElevation: d.floor_m,
  });

  const blockRole = (blk: Block, kind: string, until: Record<string, number>, rest = NEAR): Role => ({
    kind,
    source: blk.id,
    until,
    rest,
  });

  for (const blk of plan.blocks) {
    const b = sanitize(blk.id);
    const building = `building_${b}`;
    nodes.push({ type: "building", id: building });
    const heights = Array.from({ length: blk.storeys }, (_, k) => d.storey_m + (k === 0 ? d.floor_m : 0));
    heights.forEach((height, k) => {
      nodes.push({
        type: "level",
        id: `level_${b}_${k}`,
        parentId: building,
        level: k,
        height,
      });
    });
    const top = `level_${b}_top`;
    nodes.push({
      type: "level",
      id: top,
      parentId: building,
      level: blk.storeys,
      height: 1,
    });

    // A plinth round the base of the walls, in the foundation finish.
    add(
      box(
        `block_${b}_plinth`,
        ground,
        [blk.x + blk.w / 2, 0, blk.z + blk.d / 2],
        [blk.w + 0.06, sidingFrom(d), blk.d + 0.06],
        "foundation",
      ),
      blockRole(blk, "foundation", {}, FAR),
    );
    const finishes = wallsOf(blk);

    // Each wall runs round the footprint with its outer face on the edge, and meets its neighbours at the corners.
    const inset = wallThickness / 2;
    // A wall's ends sit on the corners, `inset` in from the outer face, so it meets its neighbours there.
    for (const side of ["front", "back", "left", "right"] as const) {
      const w = wallOf(blk, side);
      const from = (s: number): [number, number] => [
        w.o[0] + w.t[0] * s - w.n[0] * inset,
        w.o[1] + w.t[1] * s - w.n[1] * inset,
      ];
      for (let k = 0; k < blk.storeys; k++) {
        const id = `wall_${b}_${side}_${k}`;
        const f = k === 0 ? finishes.ground : finishes.upper;
        add(
          {
            type: "wall",
            id,
            parentId: `level_${b}_${k}`,
            start: from(inset),
            end: from(w.len - inset),
            thickness: wallThickness,
            slots: paint({ a: f, b: f, edge: f }),
          },
          blockRole(blk, "wall", { a: MIDDLE, edge: MIDDLE }),
        );
      }
    }

    // The roof stands on a level of its own above the top storey, centred on the block.
    const flat = blk.roof.kind === "flat";
    const turned = !flat && blk.roof.ridge === "z";
    const roof = `roof_${b}`;
    // Near and middle draw the full roof with its overhang. Far draws a twin with no overhang and no fascia:
    // the fascia and rake boards close the deck's edge, so a far roof that kept some of them and dropped the rest
    // would leave a gap, and one that kept them all costs more than a far house may have.
    const roofNodes = (id: string, far: boolean) => {
      const role: Role = far
        ? { kind: "roof", source: blk.id, until: {}, rest: FAR, from: FAR }
        : { kind: "roof", source: blk.id, until: {}, rest: MIDDLE };
      const overhang = far ? 0 : blk.roof.overhang;
      add(
        {
          type: "roof",
          id,
          parentId: top,
          position: [blk.x + blk.w / 2, 0, blk.z + blk.d / 2],
          topMaterialPreset: "scene:roof",
          edgeMaterialPreset: "scene:trim",
          wallMaterialPreset: `scene:${finishes.gable}`,
          heelMaterialPreset: `scene:${finishes.gable}`,
        },
        role,
      );
      add(
        {
          type: "roof-segment",
          id: id.replace("roof_", "rseg_"),
          parentId: id,
          roofType: blk.roof.kind,
          // Wall centre lines: the roof reaches the outer face by half a wall's thickness, and sits on the eave.
          width: (turned ? blk.d : blk.w) - wallThickness,
          depth: (turned ? blk.w : blk.d) - wallThickness,
          wallThickness,
          wallHeight: 0,
          rotation: turned ? Math.PI / 2 : 0,
          pitch: d.roof_pitch_deg,
          overhang,
          gableOverhang: overhang,
          // A flat roof's edge is one board; a gable has fascia and rake boards as well.
          fascia: !flat && !far,
          fasciaMaterialPreset: "scene:trim",
          // Gable ends are siding, not trim.
          gableLeftMaterialPreset: `scene:${finishes.gable}`,
          gableRightMaterialPreset: `scene:${finishes.gable}`,
        },
        role,
      );
      // A smaller gable cutting across this roof: a second segment on the same roof, turned a quarter. The far
      // version of it is a wedge (below), because a second cut roof costs far more than a far house may have.
      if (far) return;
      for (const g of plan.cross_gables.filter((x) => x.block === blk.id)) {
        const w = wallOf(blk, g.side);
        if (blk.roof.kind === "hip") throw new Error(`${g.id}: a cross gable needs a gable roof`);
        const slopes = turned ? ["left", "right"] : ["front", "back"];
        if (flat || !slopes.includes(g.side))
          throw new Error(`${g.id}: the ${g.side} of ${blk.id} is not a sloping side of its roof`);
        const reach = g.reach * (turned ? blk.w : blk.d);
        if (reach <= wallThickness) throw new Error(`${g.id}: reaches no further than a wall is thick`);
        const centre = at(w, g.at * w.len, 0, -reach / 2);
        add(
          {
            type: "roof-segment",
            id: `rseg_${b}_${sanitize(g.id)}`,
            parentId: id,
            roofType: "gable",
            position: [centre[0] - (blk.x + blk.w / 2), 0, centre[2] - (blk.z + blk.d / 2)],
            // The gable-end wall stands flush with the outer face: its outer face is half (width + wall) from the centre.
            width: reach - wallThickness,
            depth: g.w,
            wallThickness,
            wallHeight: 0,
            rotation: (turned ? 0 : Math.PI / 2) + (g.side === "front" || g.side === "left" ? 0 : Math.PI),
            pitch: d.roof_pitch_deg,
            overhang,
            gableOverhang: overhang,
            fascia: true,
            fasciaMaterialPreset: "scene:trim",
            gableLeftMaterialPreset: `scene:${finishes.gable}`,
            gableRightMaterialPreset: `scene:${finishes.gable}`,
          },
          { kind: "cross_gable", source: g.id, until: {}, rest: MIDDLE },
        );
      }
    };
    roofNodes(roof, false);
    roofParts(plan, blk, d, `rseg_${b}`, add);
    roofNodes(`${roof}_far`, true);
    for (const g of plan.cross_gables.filter((x) => x.block === blk.id)) {
      const w = wallOf(blk, g.side);
      const reach = g.reach * (turned ? blk.w : blk.d);
      const rise = (g.w / 2) * Math.tan((d.roof_pitch_deg * Math.PI) / 180);
      add(
        prism(
          `block_${b}_${sanitize(g.id)}_far`,
          ground,
          at(w, g.at * w.len, eaveY(blk, d), -reach / 2),
          [
            [-g.w / 2, 0],
            [g.w / 2, 0],
            [0, rise],
          ],
          reach,
          "roof",
          // The wedge's length runs along x: turned to lie along the wall's outward direction.
          turnAlong(w.n),
        ),
        {
          kind: "cross_gable_far",
          source: g.id,
          until: {},
          rest: FAR,
          from: FAR,
        },
      );
    }
    // The far version has no holes cut in its walls: a plain shell, with each opening laid on it as a thin box.
    add(
      box(
        `block_${b}_shell`,
        ground,
        [blk.x + blk.w / 2, 0, blk.z + blk.d / 2],
        [blk.w, eaveY(blk, d), blk.d],
        finishes.ground,
      ),
      {
        kind: "wall_far",
        source: blk.id,
        until: {},
        rest: FAR,
        from: FAR,
      },
    );
    // The farthest version: the block as one solid.
    add(hull(`block_${b}_hull`, ground, blk, d), {
      kind: "hull",
      source: blk.id,
      until: {},
      rest: FARTHEST,
      from: FARTHEST,
    });
  }

  // Openings sit on the wall of their block, measured along it from its start and up from its storey's floor.
  for (const o of plan.openings) {
    const blk = plan.blocks.find((x) => x.id === o.block)!;
    const w = wallOf(blk, o.side);
    const y0 = o.sill;
    const y1 = y0 + o.h;
    const c = o.at * w.len;
    const storeyTop = d.storey_m + (o.storey === 0 ? d.floor_m : 0);
    const lift = o.storey === 0 ? d.floor_m : 0;
    if (c - o.w / 2 < 0 || c + o.w / 2 > w.len || lift + y1 > storeyTop - 0.05) {
      throw new Error(`${o.id}: does not fit on the ${o.side} wall of ${o.block}`);
    }
    const b = sanitize(blk.id);
    const along = c - wallThickness / 2;
    const common = {
      parentId: `wall_${b}_${o.side}_${o.storey}`,
      position: [along, lift + y0 + o.h / 2, 0] as [number, number, number],
      width: o.w,
      height: o.h,
    };
    const t = w.t;
    const mid = at(w, c, 0);
    const storeyBase = o.storey === 0 ? 0 : d.floor_m + o.storey * d.storey_m;
    add(
      box(
        `block_${sanitize(o.id)}_far`,
        ground,
        [mid[0], storeyBase + lift + y0, mid[2]],
        [o.w, o.h, 0.04],
        o.kind === "window" ? "glass" : o.kind === "door" ? o.finish : "garage",
        Math.atan2(-t[1], t[0]),
      ),
      { kind: `${o.kind}_far`, source: o.id, until: {}, rest: FAR, from: FAR },
    );
    if (o.kind === "window") {
      add(
        {
          type: "window",
          id: `window_${sanitize(o.id)}`,
          ...common,
          ...(o.grid
            ? {
                columnRatios: Array.from({ length: o.grid.cols }, () => 1),
                rowRatios: Array.from({ length: o.grid.rows }, () => 1),
              }
            : {}),
          ...(o.shutters === "none" ? {} : { shutters: o.shutters, shutterWidth: o.shutter_w ?? o.w * 0.4 }),
          ...(o.casing ? { casingFaceA: true, casingWidth: 0.09 } : {}),
          slots: paint({
            frame: "trim",
            glass: "glass",
            sill: "trim",
            shutters: "shutter",
            "casing-a": "trim",
          }),
        },
        {
          kind: "window",
          source: o.id,
          until: { glass: MIDDLE, frame: MIDDLE, "casing-a": MIDDLE },
          rest: NEAR,
        },
      );
      // The posts between windows that share a frame.
      for (let i = 1; i < o.units; i++) {
        const p = at(w, c + (i / o.units - 0.5) * o.w, storeyBase + lift + y0, -wallThickness / 2);
        add(
          box(
            `block_${sanitize(o.id)}_post_${i}`,
            ground,
            p,
            [0.12, o.h, wallThickness + 0.04],
            "trim",
            turnAlong(t),
          ),
          partOf("window_post", o.id, MIDDLE),
        );
      }
    } else {
      add(
        {
          type: "door",
          id: `door_${sanitize(o.id)}`,
          ...common,
          ...(o.casing ? { casingFaceA: true, casingWidth: 0.09 } : {}),
          ...(o.kind === "garage_door"
            ? {
                garagePanelCount: o.panels || 4,
                doorCategory: "garage" as const,
                doorType: "garage-sectional" as const,
                handle: false,
              }
            : { segments: doorSegments(o.panels, o.glass, o.grid) }),
          slots: paint({
            panel: o.kind === "door" ? o.finish : "garage",
            frame: "trim",
            glass: "glass",
            hardware: "trim",
            reveal: "trim",
            "casing-a": "trim",
          }),
        },
        {
          kind: o.kind,
          source: o.id,
          until: {
            panel: MIDDLE,
            glass: MIDDLE,
            frame: MIDDLE,
            reveal: MIDDLE,
            "casing-a": MIDDLE,
          },
          rest: NEAR,
        },
      );
    }
  }

  for (const q of plan.porches) porch(q, plan, d, raised, ground, add);
  trims(plan, d, ground, add);
  for (const f of plan.fixtures) fixture(f, plan, add, ground);
  for (const s of plan.steps) steps(s, plan, ground, nodes, add);
  for (const g of plan.garages) garage(g, plan, d, ground, nodes, add);
  for (const q of plan.pents) pent(q, plan, ground, add);
  for (const x of plan.wall_windows) wallWindow(x, plan, d, ground, add);
  for (const x of plan.yard_walls) yardWall(x, ground, add);
  for (const w of plan.walks) walk(w, ground, add);
  for (const x of plan.downspouts) downspout(x, plan, d, ground, add);
  for (const x of plan.roof_vents) roofVent(x, plan, d, ground, add);
  for (const x of plan.services) service(x, plan, d, ground, add);
  for (const x of plan.path_lights) pathLight(x, ground, add);
  for (const x of plan.drains) drain(x, plan, ground, add);
  yard(plan, ground, add);
  return { nodes, roles };
}

/** A door leaf: flush, or `panels` raised panels (two rows once there are more than two). */
function doorSegments(
  panels: number,
  glass: "none" | "top" | "half" | "full" = "none",
  grid: { cols: number; rows: number } | undefined = undefined,
) {
  const { cols: lights, rows: lightRows } = grid ?? {
    cols: glass === "top" ? 3 : 1,
    rows: 1,
  };
  const panes = Array.from({ length: lightRows }, () => ({
    type: "glass" as const,
    heightRatio: 1 / lightRows,
    columnRatios: Array.from({ length: lights }, () => 1),
  }));
  /** The panels under the glass: one row, or two when there are more than `most`. */
  const under = (height: number, most: number) => {
    const rows = panels <= most ? 1 : 2;
    return Array.from({ length: rows }, () => ({
      type: "panel" as const,
      heightRatio: height / rows,
      columnRatios: Array.from({ length: Math.max(1, Math.ceil(panels / rows)) }, () => 1),
      panelDepth: panels ? 0.02 : 0,
    }));
  };
  if (glass === "top") return [...panes, ...under(3.5, 3)];
  if (glass === "full") return panes;
  if (glass === "half") return [...panes, ...under(1, 2)];
  if (panels === 0) return [{ type: "panel" as const, heightRatio: 1, panelDepth: 0 }];
  const rows = panels <= 2 ? 1 : 2;
  const cols = Math.ceil(panels / rows);
  return Array.from({ length: rows }, () => ({
    type: "panel" as const,
    heightRatio: 1 / rows,
    columnRatios: Array.from({ length: cols }, () => 1),
    panelDepth: 0.02,
  }));
}

/** The turn about y that lays a box's x along the wall's direction `t`. */
const turnAlong = (t: readonly [number, number]) => Math.atan2(-t[1], t[0]);

type Add = (n: PascalNode, role: Role) => void;
const partOf = (kind: string, source: string, rest = MIDDLE): Role => ({
  kind,
  source,
  until: {},
  rest,
});

/**
 * A solid whose side view is `profile` ((z, y) pairs, z out of the wall, y up) and that is `w` wide along x. A
 * wedge, a sloped slab or a retaining wall is one of these. Convex profiles only: each face is turned to face away
 * from the middle of the solid.
 */
function prism(
  id: string,
  parentId: string,
  at: V3,
  profile: readonly [number, number][],
  w: number,
  finish: FinishName,
  rotation = 0,
): PascalNode {
  const n = profile.length;
  const pt = (i: number, s: -1 | 1): [number, number, number] => [
    (s * w) / 2,
    profile[i]![1],
    profile[i]![0],
  ];
  const names = (s: "a" | "b") => profile.map((_, i) => `${s}${i}`);
  const rings: string[][] = [names("a"), names("b").reverse()];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    rings.push([`a${i}`, `a${j}`, `b${j}`, `b${i}`]);
  }
  const position = new Map<string, [number, number, number]>();
  for (let i = 0; i < n; i++) {
    position.set(`a${i}`, pt(i, -1));
    position.set(`b${i}`, pt(i, 1));
  }
  const all = [...position.values()];
  const mid = [0, 1, 2].map((k) => all.reduce((s, p) => s + p[k]!, 0) / all.length);
  const faces = rings.map((ring, k) => {
    const p = ring.map((v) => position.get(v)!);
    // Newell's normal of the ring, then turned to face away from the middle of the solid.
    const nor = [0, 0, 0];
    for (let i = 0; i < p.length; i++) {
      const a = p[i]!;
      const b = p[(i + 1) % p.length]!;
      nor[0]! += (a[1] - b[1]) * (a[2] + b[2]);
      nor[1]! += (a[2] - b[2]) * (a[0] + b[0]);
      nor[2]! += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const c = [0, 1, 2].map((q) => p.reduce((s, v) => s + v[q]!, 0) / p.length);
    const out = nor[0]! * (c[0]! - mid[0]!) + nor[1]! * (c[1]! - mid[1]!) + nor[2]! * (c[2]! - mid[2]!);
    return {
      id: `f${k}`,
      vertexIds: out < 0 ? [...ring].reverse() : ring,
      materialSlot: "body",
    };
  });
  const edges = new Map<string, [string, string]>();
  for (const f of faces)
    f.vertexIds.forEach((a, i) => {
      const b = f.vertexIds[(i + 1) % f.vertexIds.length]!;
      edges.set([a, b].sort().join("|"), [a, b]);
    });
  return {
    type: "block",
    id,
    parentId,
    position: [at[0], at[1], at[2]],
    rotation,
    topology: {
      vertices: [...position].map(([k, p]) => ({ id: k, position: p })),
      edges: [...edges].map(([k, vertexIds]) => ({ id: k, vertexIds })),
      faces,
    },
    slots: paint({ body: finish }),
  };
}

/** The dormers and chimneys of a block, seated on its roof segment. */
function roofParts(plan: Plan, blk: Block, d: Description, segment: string, add: Add) {
  const dormers = plan.dormers.filter((x) => x.block === blk.id);
  const chimneys = plan.chimneys.filter((x) => x.block === blk.id);
  if (!dormers.length && !chimneys.length) return;
  const flat = blk.roof.kind === "flat";
  const turned = !flat && blk.roof.ridge === "z";
  const slope = flat ? 0 : Math.tan((d.roof_pitch_deg * Math.PI) / 180);
  const half = (turned ? blk.w : blk.d) / 2;
  // The segment's own frame is centred on the block, and turned with its ridge.
  const local = (x: number, z: number): [number, number] => {
    const [dx, dz] = [x - (blk.x + blk.w / 2), z - (blk.z + blk.d / 2)];
    return turned ? [-dz, dx] : [dx, dz];
  };
  for (const c of chimneys) {
    const [x, z] = [blk.x + c.x * blk.w, blk.z + c.z * blk.d];
    const base = eaveY(blk, d) - 0.3;
    const top = eaveY(blk, d) + half * slope + c.above;
    add(
      box(`block_${sanitize(c.id)}_chimney`, "level_ground", [x, base, z], [c.w, top - base, c.d], "chimney"),
      partOf("chimney", c.id, FAR),
    );
  }
  const wall = wallsOf(blk).gable;
  for (const x of dormers) {
    const slopes = turned ? ["left", "right"] : ["front", "back"];
    if (flat || !(slopes.includes(x.side) || blk.roof.kind === "hip"))
      throw new Error(`${x.id}: the ${x.side} of ${blk.id} is not a sloping side of its roof`);
    const w = wallOf(blk, x.side);
    if (x.at * w.len < x.w / 2 || x.at * w.len > w.len - x.w / 2)
      throw new Error(`${x.id}: does not fit on the ${x.side} of ${blk.id}'s roof`);
    // Its box runs back until the slope behind it is as high as its own eave.
    const depth = Math.min(half - x.back, x.h / slope + 0.3);
    if (depth < 0.4) throw new Error(`${x.id}: no room for it between the eave and the ridge`);
    const front = at(w, x.at * w.len, eaveY(blk, d) + x.back * slope, -x.back);
    const roofH = x.roof === "shed" ? 0.25 : Math.min(x.w / 2, 1.4) * Math.min(slope, 0.8);
    const id = sanitize(x.id);
    const [lx, lz] = local(front[0] - w.n[0] * (depth / 2), front[2] - w.n[1] * (depth / 2));
    const facing = Math.atan2(...local(blk.x + blk.w / 2 + w.n[0], blk.z + blk.d / 2 + w.n[1]));
    add(
      {
        type: "dormer",
        id: `dormer_${id}`,
        parentId: segment,
        roofSegmentId: segment,
        position: [lx, x.back * slope, lz],
        rotation: facing,
        width: x.w,
        depth,
        height: x.h,
        roofType: x.roof,
        roofHeight: roofH,
        slots: paint({
          wall,
          gable: wall,
          interior: wall,
          top: "roof",
          side: "trim",
          edge: "trim",
        }),
      },
      partOf("dormer", x.id),
    );
    const each = Math.min(1.1, (x.w - 0.2) / x.windows - 0.12);
    const high = x.h - 0.3;
    if (each < 0.3 || high < 0.3) throw new Error(`${x.id}: no room for its windows`);
    for (let i = 0; i < x.windows; i++) {
      const s = x.at * w.len + ((i + 0.5) / x.windows - 0.5) * (x.w - 0.2);
      const y = eaveY(blk, d) + x.back * slope + 0.15;
      const place = (off: number) => at(w, s, y, -x.back + off);
      const turn = turnAlong(w.t);
      add(
        box(`block_${id}_frame_${i}`, "level_ground", place(0.02), [each + 0.14, high, 0.05], "trim", turn),
        partOf("dormer_window_frame", x.id),
      );
      const g = place(0.05);
      add(
        box(
          `block_${id}_glass_${i}`,
          "level_ground",
          [g[0], g[1] + 0.07, g[2]],
          [each, high - 0.14, 0.03],
          "glass",
          turn,
        ),
        partOf("dormer_window_glass", x.id),
      );
    }
  }
}

/** Boards at the corners of a block and under its eave. */
function trims(plan: Plan, d: Description, ground: string, add: Add) {
  for (const blk of plan.blocks) {
    const b = sanitize(blk.id);
    const H = eaveY(blk, d);
    if (blk.corner_trim) {
      const o = 0.04;
      const corners: [number, number][] = [
        [blk.x + o, blk.z + o],
        [blk.x + blk.w - o, blk.z + o],
        [blk.x + o, blk.z + blk.d - o],
        [blk.x + blk.w - o, blk.z + blk.d - o],
      ];
      for (const [i, [x, z]] of corners.entries())
        add(
          box(`block_${b}_corner_${i}`, ground, [x, 0, z], [0.12, H, 0.12], "trim"),
          partOf("corner_trim", blk.id),
        );
    }
    if (blk.eave_trim) {
      for (const side of SIDES) {
        const w = wallOf(blk, side);
        const mid = at(w, w.len / 2, H - 0.2, 0.03);
        add(box(`block_${b}_eave_${side}`, ground, mid, [w.len + 0.12, 0.2, 0.06], "trim", turnAlong(w.t)), {
          ...partOf("eave_trim", blk.id),
        });
      }
    }
    if (blk.gutter) {
      if (blk.roof.kind === "flat") throw new Error(`${blk.id}: a flat roof has no eave for a gutter`);
      const over = blk.roof.overhang;
      const y = H - over * Math.tan((d.roof_pitch_deg * Math.PI) / 180) - 0.04;
      const eaves =
        blk.roof.kind === "hip" ? SIDES : blk.roof.ridge === "x" ? SIDES.slice(0, 2) : SIDES.slice(2);
      for (const side of eaves) {
        const w = wallOf(blk, side);
        // The eave stops where a cross gable comes through it, and so does its gutter.
        const gaps = plan.cross_gables
          .filter((g) => g.block === blk.id && g.side === side)
          .map((g) => [g.at * w.len - g.w / 2 - over, g.at * w.len + g.w / 2 + over] as const)
          .sort((p, q) => p[0] - q[0]);
        let from = -over;
        for (const [i, [stop, next]] of [...gaps, [w.len + over, w.len + over] as const].entries()) {
          if (stop - from > 0.2)
            add(
              box(
                `block_${b}_gutter_${side}_${i}`,
                ground,
                at(w, (from + stop) / 2, y, over + 0.06),
                [stop - from, 0.12, 0.12],
                "trim",
                turnAlong(w.t),
              ),
              partOf("gutter", blk.id),
            );
          from = Math.max(from, next);
        }
      }
    }
  }
}

const FIXTURES = {
  light: { depth: 0.14, finish: "light" },
  vent: { depth: 0.08, finish: null },
  mailbox: { depth: 0.12, finish: "metal" },
  meter: { depth: 0.16, finish: "utility" },
  ac: { depth: 0.75, finish: "utility" },
} as const;
const fixtureFinish = (f: Plan["fixtures"][number]): FinishName => FIXTURES[f.kind].finish ?? f.paint;

/** The top of a garage's wall above the ground (0: it is all under it), and how far its face stands out from the house's. */
const garageRise = (g: Plan["garages"][number]) =>
  Math.max(0, Math.max(...(g.doors.length ? g.doors : [g]).map((x) => x.h)) + 0.15 - g.drop_m);
const GARAGE_FACE = 0.18;

/** How far out a wall's face stands at `s` along it and `y` up: a garage's wall that rises stands before the house's. */
export function faceAt(
  plan: Plan,
  block: string,
  side: Side,
  len: number,
  s: number,
  y: number,
  half: number,
) {
  const on = plan.garages.some(
    (g) =>
      g.block === block &&
      g.side === side &&
      y < garageRise(g) &&
      Math.abs(s - g.at * len) < g.w / 2 + GARAGE_MARGIN + half,
  );
  return on ? GARAGE_FACE : 0;
}

/** A lamp, a vent, a mailbox or a meter on a wall, or an air conditioner on the ground by it. */
function fixture(f: Plan["fixtures"][number], plan: Plan, add: Add, ground: string) {
  const blk = plan.blocks.find((x) => x.id === f.block)!;
  const w = wallOf(blk, f.side);
  const { depth } = FIXTURES[f.kind];
  if (f.kind === "ac" && Math.abs(f.y - f.h / 2) > 0.3)
    throw new Error(`${f.id}: an air conditioner stands on the ground, so its y is half its height`);
  const s = f.at * w.len;
  const face = faceAt(plan, f.block, f.side, w.len, s, f.y - f.h / 2, f.w / 2);
  const p = at(w, s, f.y - f.h / 2, face + depth / 2 + (f.kind === "ac" ? 0.2 : 0));
  add(
    box(`block_${sanitize(f.id)}`, ground, p, [f.w, f.h, depth], fixtureFinish(f), turnAlong(w.t)),
    partOf(f.kind, f.id, NEAR),
  );
}

/** Steps up to a door: a solid block a tread, and a handrail with posts down each side. */
function steps(s: Plan["steps"][number], plan: Plan, ground: string, _nodes: PascalNode[], add: Add) {
  const blk = plan.blocks.find((x) => x.id === s.block)!;
  const w = wallOf(blk, s.side);
  const id = sanitize(s.id);
  const run = s.out / s.treads;
  // The flight's own frame: `go` is the way it goes down, and `spot` a point so far along and across it.
  const sign0 = s.toward === "left" ? -1 : 1;
  const across = s.toward === "out" ? w.t : ([w.n[0] * -sign0, w.n[1] * -sign0] as const);
  const go = s.toward === "out" ? w.n : ([w.t[0] * sign0, w.t[1] * sign0] as const);
  const top0 = at(w, s.at * w.len, 0, s.start);
  const spot = (side: number, y: number, out: number): V3 => [
    top0[0] + across[0] * side + go[0] * out,
    y,
    top0[2] + across[1] * side + go[1] * out,
  ];
  const turn = turnAlong(across);
  if (s.landing > 0)
    add(
      box(
        `block_${id}_landing`,
        ground,
        spot(0, 0, s.landing / 2),
        [s.w, s.rise, s.landing],
        "porch_floor",
        turn,
      ),
      partOf("landing", s.id),
    );
  for (let i = 0; i < s.treads; i++) {
    const top = (s.rise * (s.treads - i)) / s.treads;
    const p = spot(0, 0, s.landing + run * (i + 0.5));
    add(
      box(`block_${id}_tread_${i}`, ground, p, [s.w, top, run], "porch_floor", turn),
      partOf("tread", s.id),
    );
  }
  if (!s.railing) return;
  // Upright bars from the treads to the handrail, evenly spaced, a little in from its outer faces.
  const bars = s.balusters ? Math.round(s.out / 0.13) : 0;
  for (let i = 1; i < bars; i++)
    for (const sign of [-1, 1] as const) {
      const out = (i / bars) * s.out;
      const base = (s.rise * (s.treads - Math.min(s.treads - 1, Math.floor(out / run)))) / s.treads;
      const top = s.rise * (1 - out / s.out) + 0.86;
      add(
        box(
          `block_${id}_bar_${sign < 0 ? "l" : "r"}_${i}`,
          ground,
          spot((sign * (s.w + 0.02)) / 2, base - 0.03, s.landing + out),
          [0.03, Math.max(0.05, top - base + 0.03), 0.03],
          "railing",
          turn,
        ),
        partOf("baluster", s.id, NEAR),
      );
    }
  for (const sign of [-1, 1] as const) {
    const base = spot((sign * (s.w + 0.06)) / 2, 0, s.landing);
    const side = sign < 0 ? "l" : "r";
    // The handrail follows the slope of the treads: 0.9 m over their noses.
    add(
      prism(
        `block_${id}_rail_${side}`,
        ground,
        base,
        [
          [0, s.rise + 0.9],
          [s.out, 0.9],
          [s.out, 0.84],
          [0, s.rise + 0.84],
        ],
        0.06,
        "railing",
        turn,
      ),
      partOf("steps_railing", s.id, MIDDLE),
    );
    for (const [k, z, h] of [
      ["top", s.landing + 0.03, s.rise + 0.9],
      ["bottom", s.landing + s.out - 0.03, 0.9],
    ] as const) {
      const p = spot((sign * (s.w + 0.06)) / 2, 0, z);
      add(
        box(`block_${id}_post_${side}_${k}`, ground, p, [0.08, h, 0.08], "railing", turn),
        partOf("steps_railing", s.id, MIDDLE),
      );
    }
    if (s.landing > 0) {
      const rail = spot((sign * (s.w + 0.06)) / 2, s.rise + 0.84, s.landing / 2);
      add(
        box(`block_${id}_landing_rail_${side}`, ground, rail, [0.06, 0.06, s.landing], "railing", turn),
        partOf("steps_railing", s.id, MIDDLE),
      );
    }
  }
}

/** A path laid on the ground. */
function walk(k: Plan["walks"][number], ground: string, add: Add) {
  const [dx, dz] = [k.to[0] - k.from[0], k.to[1] - k.from[1]];
  const len = Math.hypot(dx, dz);
  if (len < 0.1) throw new Error(`${k.id}: a walk needs two points apart`);
  add(
    box(
      `block_${sanitize(k.id)}`,
      ground,
      [(k.from[0] + k.to[0]) / 2, 0, (k.from[1] + k.to[1]) / 2],
      // A bed lies a little lower than paving, so where the two touch the paving's edge shows.
      [len, k.finish === "bed" ? 0.025 : 0.04, k.w],
      k.finish,
      Math.atan2(-dz, dx),
    ),
    partOf("walk", k.id),
  );
}

/**
 * A round standing solid of `sides` flat faces about (cx, cz), from `low` to `high` above the ground; each is given as
 * a function of the point, so a grate can lie along a slope. The nearest thing to a pipe the block nodes can draw.
 */
function column(
  id: string,
  parentId: string,
  [cx, cz]: readonly [number, number],
  r: number,
  low: (x: number, z: number) => number,
  high: (x: number, z: number) => number,
  finish: FinishName,
  sides = 8,
): PascalNode {
  const ring = (k: number): [number, number] => [
    Math.cos((k / sides) * Math.PI * 2) * r,
    Math.sin((k / sides) * Math.PI * 2) * r,
  ];
  const v = new Map<string, [number, number, number]>();
  for (let k = 0; k < sides; k++) {
    const [dx, dz] = ring(k);
    v.set(`l${k}`, [dx, low(cx + dx, cz + dz), dz]);
    v.set(`h${k}`, [dx, high(cx + dx, cz + dz), dz]);
  }
  const rings: string[][] = [
    Array.from({ length: sides }, (_, k) => `h${k}`),
    Array.from({ length: sides }, (_, k) => `l${sides - 1 - k}`),
  ];
  for (let k = 0; k < sides; k++) {
    const j = (k + 1) % sides;
    rings.push([`l${k}`, `l${j}`, `h${j}`, `h${k}`]);
  }
  const mid = [0, 1, 2].map((q) => [...v.values()].reduce((t, p) => t + p[q]!, 0) / v.size);
  const faces = rings.map((vertexIds, k) => {
    const p = vertexIds.map((n) => v.get(n)!);
    // Newell's normal, turned to face away from the middle of the solid.
    const nor = [0, 0, 0];
    for (let i = 0; i < p.length; i++) {
      const a = p[i]!;
      const b = p[(i + 1) % p.length]!;
      nor[0]! += (a[1] - b[1]) * (a[2] + b[2]);
      nor[1]! += (a[2] - b[2]) * (a[0] + b[0]);
      nor[2]! += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const c = [0, 1, 2].map((q) => p.reduce((t, w) => t + w[q]!, 0) / p.length);
    const away = nor.reduce((t, n, q) => t + n * (c[q]! - mid[q]!), 0);
    return { id: `f${k}`, vertexIds: away < 0 ? [...vertexIds].reverse() : vertexIds, materialSlot: "body" };
  });
  const edges = new Map<string, [string, string]>();
  for (const f of faces)
    f.vertexIds.forEach((a, i) => {
      const b = f.vertexIds[(i + 1) % f.vertexIds.length]!;
      edges.set([a, b].sort().join("|"), [a, b]);
    });
  return {
    type: "block",
    id,
    parentId,
    position: [cx, 0, cz],
    rotation: 0,
    topology: {
      vertices: [...v].map(([k, position]) => ({ id: k, position })),
      edges: [...edges].map(([k, vertexIds]) => ({ id: k, vertexIds })),
      faces,
    },
    slots: paint({ body: finish }),
  };
}

/** Where a pipe stands against a wall: `at` along it, kept clear of the corner board. */
const pipeSpot = (w: Wall, at_: number, r: number): { s: number; off: number } => ({
  s: Math.min(Math.max(at_ * w.len, 0.15), w.len - 0.15),
  off: r + 0.02,
});

/** A pipe from the gutter to the ground, with its elbow out to the gutter and a length lying on the ground. */
function downspout(x: Plan["downspouts"][number], plan: Plan, d: Description, ground: string, add: Add) {
  const blk = plan.blocks.find((q) => q.id === x.block)!;
  const w = wallOf(blk, x.side);
  const r = 0.04;
  const { s, off } = pipeSpot(w, x.at, r);
  const H = eaveY(blk, d);
  const eave =
    blk.gutter &&
    blk.roof.kind !== "flat" &&
    (blk.roof.kind === "hip" ||
      (blk.roof.ridge === "x"
        ? x.side === "front" || x.side === "back"
        : x.side === "left" || x.side === "right"));
  const over = blk.roof.overhang;
  // The gutter hangs out under the eave; the pipe comes in to the wall from under it.
  const gutterY = H - over * Math.tan((d.roof_pitch_deg * Math.PI) / 180) - 0.04;
  const top = eave ? gutterY - 0.04 : H - 0.2;
  const id = sanitize(x.id);
  const p = at(w, s, 0, off);
  add(
    column(
      `block_${id}`,
      ground,
      [p[0], p[2]],
      r,
      () => 0,
      () => top,
      "trim",
    ),
    partOf("downspout", x.id, NEAR),
  );
  if (eave) {
    const out = over + 0.06;
    add(
      box(
        `block_${id}_elbow`,
        ground,
        at(w, s, top - 0.04, out / 2),
        [0.08, 0.08, out],
        "trim",
        turnAlong(w.t),
      ),
      partOf("downspout", x.id, NEAR),
    );
  }
  if (x.run_m > 0) {
    const q = at(w, s, 0, off + x.run_m / 2);
    add(
      box(`block_${id}_run`, ground, q, [x.run_m, 0.08, 0.08], "trim", turnAlong(w.n)),
      partOf("downspout", x.id, NEAR),
    );
  }
}

/** How thick the roof deck Pascal draws is, square to the slope. */
const ROOF_DECK = 0.15;

/** The height of the top of a block's roof over (x, z), or null when that is not over a sloping roof. */
function roofHeight(blk: Block, d: Description, x: number, z: number): number | null {
  if (blk.roof.kind === "flat") return null;
  const edge = [x - blk.x, blk.x + blk.w - x, z - blk.z, blk.z + blk.d - z];
  // A little in from the edge, so the pipe stands on the deck and not on its overhang.
  if (Math.min(...edge) < 0.2) return null;
  const run =
    blk.roof.kind === "hip"
      ? Math.min(...edge)
      : blk.roof.ridge === "x"
        ? Math.min(edge[2]!, edge[3]!)
        : Math.min(edge[0]!, edge[1]!);
  // The roof's underside rises from the wall's centre line, half a wall in from the outer face; its top is a deck
  // 0.15 m thick (measured square to the slope) above that.
  const pitch = (d.roof_pitch_deg * Math.PI) / 180;
  return eaveY(blk, d) + Math.tan(pitch) * (run - wallThickness / 2) + ROOF_DECK / Math.cos(pitch);
}

/** A thin pipe through a roof slope, sunk into it and standing `h_m` above. */
function roofVent(x: Plan["roof_vents"][number], plan: Plan, d: Description, ground: string, add: Add) {
  const blk = plan.blocks.find((q) => q.id === x.block)!;
  const y = roofHeight(blk, d, x.x, x.z);
  if (y === null)
    throw new Error(
      `${x.id}: a vent pipe has to stand through a sloping roof of ${x.block}, and (${x.x}, ${x.z}) is not on it`,
    );
  add(
    column(
      `block_${sanitize(x.id)}`,
      ground,
      [x.x, x.z],
      0.05,
      () => y - 0.15,
      () => y + x.h_m,
      "metal",
    ),
    partOf("roof_vent", x.id, NEAR),
  );
}

/** The electric service: a conduit up a wall from `from_m` to past the eave, with a cap. */
function service(x: Plan["services"][number], plan: Plan, d: Description, ground: string, add: Add) {
  const blk = plan.blocks.find((q) => q.id === x.block)!;
  const w = wallOf(blk, x.side);
  const r = 0.03;
  const { s, off } = pipeSpot(w, x.at, r);
  const top = eaveY(blk, d) + 0.5;
  if (x.from_m >= top)
    throw new Error(`service ${x.id}: starts at ${x.from_m} m, not below its top at ${top} m`);
  const p = at(w, s, 0, off);
  const id = sanitize(x.id);
  add(
    column(
      `block_${id}`,
      ground,
      [p[0], p[2]],
      r,
      () => x.from_m,
      () => top,
      "utility",
    ),
    partOf("service", x.id, NEAR),
  );
  add(
    box(`block_${id}_cap`, ground, at(w, s, top, 0.09), [0.14, 0.12, 0.14], "utility", turnAlong(w.t)),
    partOf("service", x.id, NEAR),
  );
}

/** A low light on a post in the yard. */
function pathLight(x: Plan["path_lights"][number], ground: string, add: Add) {
  const id = sanitize(x.id);
  add(
    column(
      `block_${id}_post`,
      ground,
      [x.x, x.z],
      0.03,
      () => 0,
      () => x.h_m,
      "metal",
    ),
    partOf("path_light", x.id, NEAR),
  );
  add(
    column(
      `block_${id}_lamp`,
      ground,
      [x.x, x.z],
      0.08,
      () => x.h_m,
      () => x.h_m + 0.14,
      "light",
    ),
    partOf("path_light", x.id, NEAR),
  );
}

/** A round grate lying on a garage's sunken drive. */
function drain(x: Plan["drains"][number], plan: Plan, ground: string, add: Add) {
  const g = plan.garages.find((q) => q.id === x.garage)!;
  const { x: across, z } = garageDrive(g, plan);
  const cx = across[0] + x.at * (across[1] - across[0]);
  if (x.out_m - x.r_m < 0 || x.out_m + x.r_m > g.drive_m || cx - x.r_m < across[0] || cx + x.r_m > across[1])
    throw new Error(`${x.id}: the drain does not fit in the drive of ${x.garage}`);
  // The drive's surface climbs from `drop_m` below the ground at the house to the ground at its end.
  const surface = (_: number, pz: number) => -g.drop_m + (g.drop_m * (pz - z[0])) / g.drive_m;
  add(
    column(
      `block_${sanitize(x.id)}`,
      ground,
      [cx, z[0] + x.out_m],
      x.r_m,
      (px, pz) => surface(px, pz) - 0.02,
      (px, pz) => surface(px, pz) + 0.02,
      "metal",
      12,
    ),
    partOf("drain", x.id, NEAR),
  );
}

/** Room each side of a garage door for the wall that frames it, and for the retaining walls to stand beside. */
const GARAGE_MARGIN = 0.3;
const RETAINING = 0.25;
/** How far a garage door's face stands out from the middle of its wall. */
const DOOR_FACE = 0.02;

/** The ground a garage's drive opens, in the plan's own frame: x from low to high, z from the house to the street. */
export function garageDrive(g: Plan["garages"][number], plan: Plan) {
  const blk = plan.blocks.find((x) => x.id === g.block)!;
  const w = wallOf(blk, g.side);
  const half = g.w / 2 + GARAGE_MARGIN;
  const c = blk.x + g.at * w.len;
  return {
    x: [c - half, c + half] as [number, number],
    z: [blk.z + blk.d, blk.z + blk.d + g.drive_m] as [number, number],
  };
}

/**
 * A garage under the house: a wall below the ground with its door, a drive sloping up from it to the street, and a
 * retaining wall either side that is as tall as the cut and runs out to nothing where the drive meets the ground.
 */
function garage(
  g: Plan["garages"][number],
  plan: Plan,
  d: Description,
  ground: string,
  nodes: PascalNode[],
  add: Add,
) {
  const blk = plan.blocks.find((x) => x.id === g.block)!;
  const doors = g.doors.length
    ? g.doors.map((x) => ({ ...x, s: x.at * g.w }))
    : [
        {
          id: g.id,
          s: g.w / 2,
          w: g.w,
          h: g.h,
          panels: g.panels,
          lights: g.lights,
          finish: "garage" as const,
        },
      ];
  // A door stands under the ground, or rises above it through the foundation, but never into the first floor.
  const above = garageRise(g);
  if (above > 0 && above > d.floor_m)
    throw new Error(`${g.id}: the door is taller than the cut under the house and its first floor allow`);
  const across = [...doors].sort((a, b) => a.s - b.s);
  for (const [i, x] of across.entries()) {
    const before = across[i - 1];
    if (x.s - x.w / 2 < -1e-6 || x.s + x.w / 2 > g.w + 1e-6)
      throw new Error(`${x.id}: does not fit in the width of ${g.id}`);
    if (before && before.s + before.w / 2 > x.s - x.w / 2 - 0.05)
      throw new Error(`${x.id}: stands on ${before.id}`);
  }
  const w = wallOf(blk, g.side);
  const id = sanitize(g.id);
  const half = g.w / 2 + GARAGE_MARGIN;
  const c = g.at * w.len;
  if (c - half < 0 || c + half > w.len)
    throw new Error(`${g.id}: does not fit on the front wall of ${g.block}`);
  const level = `level_${id}`;
  nodes.push({ type: "building", id: `building_${id}` });
  nodes.push({
    type: "level",
    id: level,
    parentId: `building_${id}`,
    height: g.drop_m + above,
    baseElevation: -g.drop_m,
  });
  // A wall that rises above the ground stands just in front of the foundation, so its doors are not buried in it.
  const inset = above > 0 ? -0.08 : wallThickness / 2;
  const edge = (s: number): [number, number] => [
    w.o[0] + w.t[0] * s - w.n[0] * inset,
    w.o[1] + w.t[1] * s - w.n[1] * inset,
  ];
  const finish = g.face ?? (blk.base === "wall" ? "block" : blk.base);
  add(
    {
      type: "wall",
      id: `wall_${id}`,
      parentId: level,
      start: edge(c - half),
      end: edge(c + half),
      thickness: wallThickness,
      slots: paint({ a: finish, b: finish, edge: finish }),
    },
    partOf("garage_wall", g.id, MIDDLE),
  );
  for (const x of doors)
    add(
      {
        type: "door",
        id: `door_${sanitize(x.id)}`,
        parentId: `wall_${id}`,
        position: [GARAGE_MARGIN + x.s, x.h / 2, 0],
        width: x.w,
        height: x.h,
        doorCategory: "garage",
        doorType: "garage-sectional",
        garagePanelCount: x.panels,
        handle: false,
        slots: paint({
          panel: x.finish,
          frame: "trim",
          glass: "glass",
          hardware: "trim",
          reveal: "trim",
        }),
      },
      partOf("garage_door", x.id, NEAR),
    );
  // Panes laid on the face of the top section, which stands DOOR_FACE out from the middle of its wall.
  for (const x of doors) {
    const section = x.h / x.panels;
    const each = (x.w - 0.3) / Math.max(1, x.lights);
    if (x.lights && (each < 0.2 || section < 0.25)) throw new Error(`${x.id}: no room for its lights`);
    for (let i = 0; i < x.lights; i++) {
      const s = c - half + GARAGE_MARGIN + x.s + (i + 0.5 - x.lights / 2) * each;
      const [w0, h0] = [Math.min(each - 0.1, 0.55), Math.min(section - 0.14, 0.3)];
      const y = x.h - g.drop_m - section / 2 - h0 / 2;
      const turned = turnAlong(w.t);
      const pane = (name: string, off: number, grow: number, finish: FinishName) =>
        add(
          box(
            `block_${sanitize(x.id)}_${name}_${i}`,
            ground,
            at(w, s, y - grow, DOOR_FACE - inset + off),
            [w0 + grow * 2, h0 + grow * 2, 0.012],
            finish,
            turned,
          ),
          partOf(`garage_${name}`, x.id, NEAR),
        );
      pane("light_frame", 0.004, 0.03, "trim");
      pane("light", 0.012, 0, "glass");
    }
  }
  const turn = turnAlong(w.t);
  const L = g.drive_m;
  const D = g.drop_m;
  const mid = at(w, c, 0, 0);
  add(
    prism(
      `block_${id}_drive`,
      ground,
      mid,
      [
        [0, -D],
        [L, 0],
        [L, -0.2],
        [0, -D - 0.2],
      ],
      half * 2,
      "drive",
      turn,
    ),
    partOf("drive", g.id, MIDDLE),
  );
  const stepped =
    g.wall_h_m !== undefined ||
    g.wall_h_end_m !== undefined ||
    g.wall_cap !== undefined ||
    g.wall_run_m !== undefined;
  const top = g.wall_h_m ?? g.wall_h_end_m ?? 0.1;
  for (const sign of [-1, 1] as const) {
    const p = at(w, c + sign * (half + RETAINING / 2), 0, 0);
    const side = sign < 0 ? "l" : "r";
    if (stepped) {
      // Each step stands on the drive's lowest point under it and 0.2 m below, so none floats above the drive or the ground.
      const base = { id: `${id}_retaining_${side}`, origin: [p[0], p[2]] as [number, number], turn };
      const common = {
        ...base,
        thick: RETAINING,
        finish: g.walls,
        cap: g.wall_cap,
        kind: "retaining_wall",
        capKind: "retaining_wall_cap",
        source: g.id,
      };
      steppedWall(
        {
          ...common,
          start: 0,
          len: L,
          h: top,
          hEnd: g.wall_h_end_m ?? top,
          bottom: (s) => -D + (D * s) / L - 0.2,
        },
        ground,
        add,
      );
      if (g.wall_run_m)
        steppedWall(
          {
            ...common,
            id: `${base.id}_on`,
            start: L,
            len: g.wall_run_m,
            h: g.wall_h_end_m ?? top,
            hEnd: g.wall_h_end_m ?? top,
            bottom: () => -FOOTING,
          },
          ground,
          add,
        );
      continue;
    }
    add(
      prism(
        `block_${id}_retaining_${side}`,
        ground,
        p,
        [
          [0, -D - 0.2],
          [L, -0.2],
          [L, 0.1],
          [0, 0.1],
        ],
        RETAINING,
        g.walls,
        turn,
      ),
      partOf("retaining_wall", g.id, MIDDLE),
    );
  }
}

function porch(
  q: Plan["porches"][number],
  plan: Plan,
  d: Description,
  raised: string,
  ground: string,
  add: (n: PascalNode, role: Role) => void,
) {
  const blk = plan.blocks.find((x) => x.id === q.block)!;
  const w = wallOf(blk, q.side);
  const a = at(w, q.from * w.len, 0);
  const c = at(w, q.to * w.len, 0, q.depth);
  const [lx, hx] = [Math.min(a[0], c[0]), Math.max(a[0], c[0])];
  const [lz, hz] = [Math.min(a[2], c[2]), Math.max(a[2], c[2])];
  const id = sanitize(q.id);
  const role = (kind: string, until: Record<string, number>, rest: number): Role => ({
    kind,
    source: q.id,
    until,
    rest,
  });
  const deck = q.under === "lattice" ? 0.16 : d.floor_m;
  if (q.under === "lattice" && d.floor_m < 0.4)
    throw new Error(`${q.id}: its floor is too low for a lattice under it`);
  add(
    box(
      `block_${id}_floor`,
      ground,
      [(lx + hx) / 2, d.floor_m - deck, (lz + hz) / 2],
      [hx - lx, deck, hz - lz],
      "porch_floor",
    ),
    role("porch_floor", {}, FAR),
  );
  if (q.under === "lattice") lattice(q, w, d.floor_m - deck, ground, add);
  const postH = postHeight(d);
  const post = 0.14;
  const postOff = q.depth - 0.05;
  const midS = (q.from + q.to) / 2;
  const gapS = Math.min(0.6, ((q.to - q.from) * w.len) / 4) / w.len;
  // Where the entry is on the outer edge, and half its width: none when the steps come up at an end.
  const doorS = q.entry ? q.from + (q.to - q.from) * q.entry.at : midS;
  const onEdge = !q.entry || q.entry.edge === "out";
  // Corner posts stand on the railing corners. The entry gets one post on each side of it, so the porch reads
  // the same left and right of the door; an inner post that would land in or beside that pair is left out.
  const frame = (q.entry ? q.entry.w / 2 / w.len : gapS) + post / w.len;
  const stops: number[] = [];
  let framed = false;
  for (let i = 0; i < q.posts; i++) {
    const s = q.from + ((q.to - q.from) * i) / (q.posts - 1);
    const inner = i > 0 && i < q.posts - 1;
    if (inner && onEdge && Math.abs(s - doorS) < frame + post / w.len) {
      if (framed) continue;
      framed = true;
      // An entry by a corner has the corner's own post on that side.
      const clear = (x: number) =>
        !q.entry || (x > q.from + (post * 2) / w.len && x < q.to - (post * 2) / w.len);
      stops.push(...[doorS - frame, doorS + frame].filter(clear));
    } else if (i === 0) stops.push(s + post / 2 / w.len);
    else if (i === q.posts - 1) stops.push(s - post / 2 / w.len);
    else stops.push(s);
  }
  stops.forEach((s, i) => {
    const p = at(w, s * w.len, 0, postOff);
    add(
      box(`block_${id}_post_${i}`, raised, [p[0], 0, p[2]], [post, postH, post], "trim"),
      role("porch_post", {}, FAR),
    );
  });
  const r0 = at(w, q.from * w.len, 0, 0);
  const r1 = at(w, q.to * w.len, 0, q.depth + 0.15);
  const [rx0, rx1] = [Math.min(r0[0], r1[0]), Math.max(r0[0], r1[0])];
  const [rz0, rz1] = [Math.min(r0[2], r1[2]), Math.max(r0[2], r1[2])];
  const beam = q.roof === "flat" ? "roof" : "trim";
  add(
    box(
      `block_${id}_roof`,
      raised,
      [(rx0 + rx1) / 2, postH, (rz0 + rz1) / 2],
      [rx1 - rx0, 0.18, rz1 - rz0],
      beam,
    ),
    role(q.roof === "flat" ? "porch_roof" : "porch_beam", {}, FAR),
  );
  const wide = (q.to - q.from) * w.len;
  const y = postH + 0.18;
  if (q.roof === "shed")
    slopeOut(`block_${id}`, raised, at(w, midS * w.len, y), q.depth + 0.15, q.rise, wide, w, (n) =>
      add(n, role("porch_roof", {}, FAR)),
    );
  if (q.roof === "gable") {
    // A gable facing out: a solid pediment, and a slab of roof lying on each of its slopes.
    const [reach, half, lip, thick] = [q.depth + 0.15, wide / 2, 0.15, 0.1];
    const middle = at(w, midS * w.len, y, reach / 2);
    const turn = turnAlong(w.n);
    const profile: [number, number][] = [
      [-half, 0],
      [half, 0],
      [0, q.rise],
    ];
    add(
      prism(`block_${id}_pediment`, raised, middle, profile, reach, wallsOf(blk).gable, turn),
      role("porch_gable", {}, FAR),
    );
    const drop = (lip * q.rise) / half;
    for (const s of [-1, 1] as const)
      add(
        prism(
          `block_${id}_slope_${s < 0 ? "a" : "b"}`,
          raised,
          at(w, midS * w.len, y, (reach + lip) / 2),
          [
            [0, q.rise],
            [s * (half + lip), -drop],
            [s * (half + lip), thick - drop],
            [0, q.rise + thick],
          ],
          reach + lip,
          "roof",
          turn,
        ),
        role("porch_roof", {}, FAR),
      );
    // Boards over the cut edges of the slabs: up the two slopes at the front, and along each eave.
    const [board, low] = [0.03, 0.06];
    for (const s of [-1, 1] as const) {
      const side = s < 0 ? "a" : "b";
      add(
        prism(
          `block_${id}_rake_${side}`,
          raised,
          at(w, midS * w.len, y, reach + lip + board / 2),
          [
            [0, q.rise - low],
            [s * (half + lip + board), -drop - low],
            [s * (half + lip + board), thick - drop],
            [0, q.rise + thick],
          ],
          board,
          "trim",
          turn,
        ),
        role("porch_rake", {}, MIDDLE),
      );
      add(
        prism(
          `block_${id}_eave_${side}`,
          raised,
          at(w, midS * w.len, y, (reach + lip) / 2),
          [
            [s * (half + lip), -drop - low],
            [s * (half + lip + board), -drop - low],
            [s * (half + lip + board), thick - drop],
            [s * (half + lip), thick - drop],
          ],
          reach + lip,
          "trim",
          turn,
        ),
        role("porch_rake", {}, MIDDLE),
      );
    }
  }
  if (!q.railing) return;
  // The railing runs round the open sides only: the outer edge, with a gap at the steps, and both ends.
  const edge = q.depth - 0.05;
  const all: [number, number, number, number][] = [
    [q.from, 0.05, q.from, edge],
    [q.to, 0.05, q.to, edge],
  ];
  const way = q.entry ?? { edge: "out" as const, at: 0.5, w: gapS * 2 * w.len };
  if (way.edge === "out") {
    const mid = q.from + (q.to - q.from) * way.at;
    const half = way.w / 2 / w.len;
    all.push([q.from, edge, mid - half, edge], [mid + half, edge, q.to, edge]);
  } else {
    all.push([q.from, edge, q.to, edge]);
    const i = way.edge === "left" ? 0 : 1;
    const s = way.edge === "left" ? q.from : q.to;
    const mid = edge * way.at;
    all.splice(i, 1, [s, 0.05, s, mid - way.w / 2], [s, mid + way.w / 2, s, edge]);
  }
  // An opening that reaches a corner leaves no railing on that side of it.
  const runs = q.entry ? all.filter(([sa, oa, sb, ob]) => (sb - sa) * w.len > 0.12 || ob - oa > 0.12) : all;
  runs.forEach(([sa, oa, sb, ob], i) => {
    const pa = at(w, sa * w.len, 0, oa);
    const pb = at(w, sb * w.len, 0, ob);
    add(
      {
        type: "fence",
        id: `fence_${id}_rail_${i}`,
        parentId: raised,
        start: [pa[0], pa[2]],
        end: [pb[0], pb[2]],
        height: 0.92,
        style: "guard",
        slots: paint({
          posts: "railing",
          infill: "railing",
          base: "railing",
          rail: "railing",
        }),
      },
      role("railing", { posts: MIDDLE, rail: MIDDLE }, NEAR),
    );
  });
}

/** A slope down from a wall, `wide` along it: a closed body in trim with a slab of roof lying on it. */
function slopeOut(
  id: string,
  parentId: string,
  base: V3,
  depth: number,
  rise: number,
  wide: number,
  w: Wall,
  add: (n: PascalNode) => void,
) {
  const turn = turnAlong(w.t);
  const lip = 0.08;
  const body: [number, number][] = [
    [0, 0],
    [depth, 0],
    [0, rise],
  ];
  add(prism(`${id}_body`, parentId, base, body, wide, "trim", turn));
  const low = (-lip * rise) / depth;
  add(
    prism(
      `${id}_slab`,
      parentId,
      base,
      [
        [0, rise],
        [depth + lip, low],
        [depth + lip, low + 0.09],
        [0, rise + 0.09],
      ],
      wide + lip * 2,
      "roof",
      turn,
    ),
  );
}

/** A pent roof: a slope out from a wall with nothing under it. */
function pent(q: Plan["pents"][number], plan: Plan, ground: string, add: Add) {
  const w = wallOf(plan.blocks.find((x) => x.id === q.block)!, q.side);
  const base = at(w, ((q.from + q.to) / 2) * w.len, q.y);
  slopeOut(`block_${sanitize(q.id)}`, ground, base, q.depth, q.rise, (q.to - q.from) * w.len, w, (n) =>
    add(n, partOf("pent", q.id, MIDDLE)),
  );
}

/** Crossed slats in a frame round the open sides under a porch, `h` tall. */
function lattice(q: Plan["porches"][number], w: Wall, h: number, ground: string, add: Add) {
  const id = sanitize(q.id);
  const [a, b] = [q.from * w.len, q.to * w.len];
  const out = q.depth - 0.06;
  const sides: [V3, number, number][] = [
    [at(w, (a + b) / 2, 0, out), b - a, turnAlong(w.t)],
    [at(w, a + 0.06, 0, out / 2), out, turnAlong(w.n)],
    [at(w, b - 0.06, 0, out / 2), out, turnAlong(w.n)],
  ];
  const slat = 0.045;
  const role = partOf("lattice", q.id, MIDDLE);
  sides.forEach(([mid, len, turn], i) => {
    // The dark behind the slats.
    add(box(`block_${id}_under_${i}`, ground, mid, [len, h, 0.02], "foundation", turn), role);
    const put = (name: string, along: number, y: number, size: V3, off = 0.03) => {
      const [c, s] = [Math.cos(turn), Math.sin(turn)];
      // Off the panel, on its outer face: away from the porch's middle.
      const face = i === 0 ? w.n : i === 1 ? [-w.t[0], -w.t[1]] : w.t;
      add(
        box(
          `block_${id}_slat_${i}_${name}`,
          ground,
          [mid[0] + c * along + face[0]! * off, y, mid[2] - s * along + face[1]! * off],
          size,
          "trim",
          turn,
        ),
        role,
      );
    };
    put("bottom", 0, 0, [len, slat * 2, 0.03]);
    put("top", 0, h - slat * 2, [len, slat * 2, 0.03]);
    const n = Math.min(24, Math.max(1, Math.round(len / 0.18)));
    for (let k = 0; k <= n; k++) put(`v${k}`, (k / n - 0.5) * (len - slat), 0, [slat, h, 0.02]);
    const rows = Math.min(8, Math.max(1, Math.round(h / 0.18)));
    for (let k = 1; k < rows; k++) put(`h${k}`, 0, (k / rows) * h, [len, slat, 0.02], 0.045);
  });
}

/** A window laid on a wall outside its storeys, refused where the wall or gable behind it ends. */
function wallWindow(x: Plan["wall_windows"][number], plan: Plan, d: Description, ground: string, add: Add) {
  const blk = plan.blocks.find((b) => b.id === x.block)!;
  const w = wallOf(blk, x.side);
  const c = x.at * w.len;
  const T = eaveY(blk, d);
  const ends = blk.roof.ridge === "z" ? ["front", "back"] : ["left", "right"];
  const slope = Math.tan((d.roof_pitch_deg * Math.PI) / 180);
  // How high the wall stands over the window's nearer edge: the eave, or the slope of a gable end.
  const toEdge = Math.min(c - x.w / 2, w.len - c - x.w / 2);
  const over = T + (blk.roof.kind === "gable" && ends.includes(x.side) ? toEdge * slope : 0);
  if (toEdge < 0 || x.y + x.h > over)
    throw new Error(`${x.id}: does not fit on the ${x.side} wall of ${x.block}`);
  const id = sanitize(x.id);
  const turn = turnAlong(w.t);
  // Clear of the foundation, which stands a little in front of the wall.
  const off = faceAt(plan, x.block, x.side, w.len, c, x.y, x.w / 2) + (x.y < d.floor_m ? 0.05 : 0.02);
  add(
    box(`block_${id}_frame`, ground, at(w, c, x.y, off), [x.w, x.h, 0.05], "trim", turn),
    partOf("wall_window_frame", x.id, MIDDLE),
  );
  const { cols, rows } = x.grid ?? { cols: 1, rows: 1 };
  const [edge, bar] = [0.07, 0.03];
  const pw = (x.w - edge * 2 - bar * (cols - 1)) / cols;
  const ph = (x.h - edge * 2 - bar * (rows - 1)) / rows;
  if (pw < 0.05 || ph < 0.05) throw new Error(`${x.id}: no room for its panes`);
  for (let i = 0; i < cols; i++)
    for (let k = 0; k < rows; k++)
      add(
        box(
          `block_${id}_glass_${i}_${k}`,
          ground,
          at(w, c - x.w / 2 + edge + pw / 2 + i * (pw + bar), x.y + edge + k * (ph + bar), off + 0.03),
          [pw, ph, 0.02],
          "glass",
          turn,
        ),
        partOf("wall_window_glass", x.id, MIDDLE),
      );
}

/** How far a yard wall's stones go on under the ground, so land that falls away from the house shows no gap. */
const FOOTING = 1;
/** The height of one course of a yard wall, and the shortest run of wall at one height. */
const COURSE = 0.2;
const SHORTEST_RUN = 0.3;

/** What one stepped wall is, wherever it stands: the line it runs along, how high it is at each end and what it is made of. */
interface Stepped {
  id: string;
  /** Where the line starts (x, z), and the angle it runs at. */
  origin: [number, number];
  turn: number;
  /** Where along the line this wall begins, and how long it is. */
  start: number;
  len: number;
  h: number;
  hEnd: number;
  thick: number;
  finish: FinishName;
  /** How far under the ground the stones go at a point along the line. */
  bottom: (s: number) => number;
  /** A course laid on top of every step, in its own finish. */
  cap?: FinishName;
  kind: string;
  capKind: string;
  source: string;
}
const CAP_THICK = 0.06;
const CAP_OVER = 0.03;

/** A wall that is level, or steps down by courses from `h` to `hEnd`: a yard wall, or a wall beside a drive. */
function steppedWall(x: Stepped, ground: string, add: Add) {
  const courses = Math.max(1, Math.round(Math.abs(x.hEnd - x.h) / COURSE));
  // It starts at `h` and ends at `hEnd`, so a wall of two heights has two runs at least.
  const runs = x.hEnd === x.h ? 1 : Math.max(2, Math.min(courses + 1, Math.floor(x.len / SHORTEST_RUN)));
  for (let i = 0; i < runs; i++) {
    const [a, b] = [x.start + (x.len * i) / runs, x.start + (x.len * (i + 1)) / runs];
    const top = runs === 1 ? x.h : x.h + ((x.hEnd - x.h) * i) / (runs - 1);
    const low = x.bottom(a);
    const run = (name: string, from: number, to: number, w: number, finish: FinishName, kind: string) =>
      add(
        prism(
          `block_${sanitize(x.id)}_${name}_${i}`,
          ground,
          [x.origin[0], 0, x.origin[1]],
          [
            [a, from],
            [b, from],
            [b, to],
            [a, to],
          ],
          w,
          finish,
          x.turn,
        ),
        partOf(kind, x.source, MIDDLE),
      );
    run("run", low, top, x.thick, x.finish, x.kind);
    if (x.cap) run("cap", top, top + CAP_THICK, x.thick + CAP_OVER * 2, x.cap, x.capKind);
  }
}

/** A wall in the yard: level, or stepping down by courses from one end to the other. */
function yardWall(x: Plan["yard_walls"][number], ground: string, add: Add) {
  const [dx, dz] = [x.to[0] - x.from[0], x.to[1] - x.from[1]];
  const len = Math.hypot(dx, dz);
  if (len < 0.1) throw new Error(`${x.id}: a wall needs two points apart`);
  steppedWall(
    {
      id: x.id,
      origin: x.from,
      turn: Math.atan2(dx, dz),
      start: 0,
      len,
      h: x.h,
      hEnd: x.h_end ?? x.h,
      thick: x.thick,
      finish: x.finish,
      bottom: () => -FOOTING,
      kind: "yard_wall",
      capKind: "yard_wall",
      source: x.id,
    },
    ground,
    add,
  );
}

/** A chain-link fence: thin posts, a rail along the top, and wires crossing both ways, set wider than real ones. */
function chainLink(f: NonNullable<Plan["yard"]["fence"]>, w: Wall, ground: string, add: Add) {
  const id = sanitize(f.side);
  const turn = turnAlong(w.t);
  const spans = Math.max(1, Math.round(w.len / f.post_gap));
  for (let i = 0; i <= spans; i++)
    add(
      box(
        `block_fence-${id}_post_${i}`,
        ground,
        at(w, (i / spans) * w.len, 0, f.setback),
        [0.06, f.height, 0.06],
        "fence",
        turn,
      ),
      partOf("fence_post", f.side, FAR),
    );
  add(
    box(
      `block_fence-${id}_rail`,
      ground,
      at(w, w.len / 2, f.height - 0.05, f.setback),
      [w.len, 0.04, 0.04],
      "fence",
      turn,
    ),
    partOf("fence_rail", f.side, FAR),
  );
  const n = Math.max(1, Math.floor((w.len - f.height) / 0.22));
  const [h, t] = [f.height - 0.06, 0.012];
  for (let i = 0; i <= n; i++)
    for (const lean of [0, 1] as const) {
      const s = (i / n) * (w.len - f.height);
      const [low, high] = lean ? [s + h, s] : [s, s + h];
      add(
        prism(
          `block_fence-${id}_wire_${lean}_${i}`,
          ground,
          at(w, 0, 0, f.setback),
          [
            [low, 0.03],
            [low + t, 0.03],
            [high + t, h],
            [high, h],
          ],
          0.008,
          "fence",
          Math.atan2(w.t[0], w.t[1]),
        ),
        partOf("fence_wire", f.side, NEAR),
      );
    }
}

function yard(plan: Plan, ground: string, add: (n: PascalNode, role: Role) => void) {
  const f = plan.yard.fence;
  if (f) {
    const blk = plan.blocks[0]!;
    const side = wallOf(blk, f.side);
    // It may run on past either end of its side, along the same line.
    const [before, after] = [f.run_start_m ?? 0, f.run_end_m ?? 0];
    const w: Wall =
      before || after
        ? {
            ...side,
            o: [side.o[0] - side.t[0] * before, side.o[1] - side.t[1] * before],
            len: side.len + before + after,
          }
        : side;
    const a = at(w, 0, 0, f.setback);
    const z = at(w, w.len, 0, f.setback);
    if (f.style === "chain-link") {
      if (f.gates.length) throw new Error("the fence: a chain-link fence has no gates yet");
      chainLink(f, w, ground, add);
    } else
      add(
        {
          type: "fence",
          id: `fence_${f.side}`,
          parentId: ground,
          start: [a[0], a[2]],
          end: [z[0], z[2]],
          height: f.height,
          style: "picket",
          postSpacing: f.post_gap,
          postCap: "none",
          slots: paint({
            posts: "fence",
            infill: "fence",
            base: "fence",
            rail: "fence",
          }),
        },
        {
          kind: "fence",
          source: f.side,
          until: { posts: FAR, rail: MIDDLE },
          rest: NEAR,
        },
      );
    const length = Math.hypot(z[0] - a[0], z[2] - a[2]);
    f.gates.forEach((gate, i) => {
      add(
        {
          type: "fence-gate",
          id: `fence-gate_${f.side}_${i}`,
          parentId: `fence_${f.side}`,
          center: gate.at * length,
          width: gate.w,
          ...(gate.open ? { openAngle: 90 } : {}),
          slots: paint({
            posts: "fence",
            infill: "fence",
            base: "fence",
            rail: "fence",
          }),
        },
        {
          kind: "gate",
          source: `${f.side}.gate${i}`,
          until: { posts: MIDDLE, rail: MIDDLE },
          rest: NEAR,
        },
      );
    });
  }
  for (const h of plan.yard.hedges) {
    add(
      {
        type: "hedge",
        id: `hedge_${sanitize(h.id)}`,
        parentId: ground,
        path: h.path.map(([x, y]) => [x, y] as [number, number]),
        height: h.height,
        width: h.width,
        slots: paint({ foliage: "hedge" }),
      },
      { kind: "hedge", source: h.id, until: {}, rest: MIDDLE },
    );
  }
  for (const s of plan.yard.shrubs) {
    // Too small to clip into a hedge: two crossed wedges, a tuft of leaves.
    if (s.size < TUFT) {
      for (const k of [0, 1])
        add(
          prism(
            `block_${sanitize(s.id)}_tuft_${k}`,
            ground,
            [s.x, 0, s.z],
            [
              [-s.size / 2, 0],
              [s.size / 2, 0],
              [s.size * 0.3, s.size * 0.6],
              [-s.size * 0.3, s.size * 0.6],
            ],
            s.size * 0.45,
            "hedge",
            (k * Math.PI) / 2 + 0.4,
          ),
          partOf("shrub", s.id, MIDDLE),
        );
    }
    // From half a metre: a loose mound, drawn as triangles of its own once the nodes are built (see `plants`).
  }
  for (const t of plan.yard.trees) {
    const id = sanitize(t.id);
    add(
      {
        type: "tree",
        id: `tree_${id}`,
        parentId: ground,
        position: [t.x, 0, t.z],
        heightM: t.height,
        spreadM: t.height * 0.56,
        seed: seedOf(t.id),
        slots: paint({ bark: "trunk", foliage: t.finish }),
      },
      { kind: "tree", source: t.id, until: {}, rest: MIDDLE },
    );
    // The far version of a tree is two boxes, a trunk and a crown.
    const standIn = (part: string, size: V3, y: number, finish: FinishName) =>
      add(box(`block_${id}_${part}`, ground, [t.x, y, t.z], size, finish), {
        kind: "tree_far",
        source: t.id,
        until: {},
        rest: FAR,
        from: FAR,
      });
    standIn("trunk", [0.28, t.height * 0.45, 0.28], 0, "trunk");
    standIn("crown", [t.height * 0.45, t.height * 0.55, t.height * 0.45], t.height * 0.4, t.finish);
  }
}

/** Shrubs smaller than this are drawn as tufts. */
const TUFT = 0.5;

/** The soft plants of a plan: each tree's crown and each shrub from half a metre, as triangles of their own. */
function plants(plan: Plan): { kind: string; source: string; finish: FinishName; facets: Facet[] }[] {
  return [
    ...plan.yard.trees.map((t) => ({
      kind: "tree.foliage",
      source: t.id,
      finish: t.finish as FinishName,
      facets: crown(t.x, t.z, t.height, t.id),
    })),
    ...plan.yard.shrubs
      .filter((s) => s.size >= TUFT)
      .map((s) => ({
        kind: "shrub.foliage",
        source: s.id,
        finish: "hedge" as FinishName,
        facets: mound(s.x, s.z, s.size, s.id),
      })),
  ];
}

/** A finish name Pascal handed back, as one of ours; null stays null so the build can refuse it. */
function finishOf(name: string | null): FinishName | null {
  if (name === null) return null;
  if (!(FINISHES as readonly string[]).includes(name)) throw new Error(`no finish called ${name}`);
  return name as FinishName;
}

/**
 * Throws, naming what is missing, when the plan asks for something the mesh does not hold: a part with no
 * triangle, or a finish nothing is painted in. A plan is never read with something silently left out.
 */
export function assertDrawn(plan: Plan, d: Description, mesh: Mesh): void {
  const drawn = new Map<string, number>();
  for (let t = 0; t < mesh.part.length; t++) {
    const p = mesh.parts[mesh.part[t]!]!;
    for (const key of [`${p.source}|${p.kind}`, `${p.source}|${p.kind.split(".")[0]}`])
      drawn.set(key, (drawn.get(key) ?? 0) + 1);
  }
  const missing: string[] = [];
  const need = (source: string, kind: string, what: string) => {
    if (!drawn.get(`${source}|${kind}`)) missing.push(`${source}: ${what} (${kind})`);
  };
  const usedFinishes = new Map<string, string>();
  const want = (finish: string, why: string) => usedFinishes.has(finish) || usedFinishes.set(finish, why);
  for (const b of plan.blocks) {
    need(b.id, "wall.a", "its walls");
    need(b.id, "roof", "its roof");
    if (b.corner_trim) need(b.id, "corner_trim.body", "its corner trim");
    if (b.eave_trim) need(b.id, "eave_trim.body", "its eave trim");
    if (b.gutter) need(b.id, "gutter.body", "its gutters");
    const f = wallsOf(b);
    want(f.ground, `the ground storey of ${b.id}`);
    if (b.storeys > 1) want(f.upper, `the upper storeys of ${b.id}`);
    if (b.roof.kind === "gable") want(f.gable, `the gable ends of ${b.id}`);
  }
  for (const o of plan.openings) {
    if (o.kind === "window") {
      need(o.id, "window.frame", "its frame");
      need(o.id, "window.glass", "its glass");
      if (o.shutters !== "none") {
        need(o.id, "window.shutters", `its ${o.shutters} shutters`);
        want("shutter", `the shutters of ${o.id}`);
      }
      if (o.units > 1) need(o.id, "window_post.body", "the posts between its windows");
      if (o.grid && o.grid.cols * o.grid.rows > 1) need(o.id, "window.frame", "its panes");
    } else need(o.id, `${o.kind}.panel`, "its leaf");
    if (o.kind === "door") {
      want(o.finish, o.id);
      if (o.glass !== "none") need(o.id, "door.glass", "its glass");
    }
    if (o.casing) need(o.id, `${o.kind === "window" ? "window" : o.kind}.casing-a`, "its casing");
  }
  for (const x of plan.dormers) {
    need(x.id, "dormer_window_frame.body", "its window");
    need(x.id, "dormer_window_glass.body", "its glass");
    if (![...drawn.keys()].some((k) => k.startsWith(`${x.id}|dormer.`))) missing.push(`${x.id}: its box`);
  }
  for (const c of plan.chimneys) want("chimney", c.id);
  for (const n of plan.numbers) if (!d.numbers[n.id]) missing.push(`${n.id}: no text for this house number`);
  for (const k of Object.keys(d.numbers))
    if (!plan.numbers.some((n) => n.id === k)) missing.push(`${k}: a house number the plan does not place`);
  for (const g of plan.cross_gables) need(g.id, "cross_gable.top", "its roof");
  for (const f of plan.fixtures) {
    need(f.id, `${f.kind}.body`, `its ${f.kind}`);
    want(fixtureFinish(f), f.id);
  }
  for (const s of plan.steps) {
    need(s.id, "tread.body", "its treads");
    if (s.landing > 0) need(s.id, "landing.body", "its landing");
    if (s.railing) need(s.id, "steps_railing.body", "its railing");
    if (s.balusters) need(s.id, "baluster.body", "its balusters");
  }
  for (const g of plan.garages) {
    for (const k of ["garage_wall.a", "drive.body", "retaining_wall.body"])
      need(g.id, k, k.split(".")[0]!.replace("_", " "));
    for (const x of g.doors.length ? g.doors : [{ id: g.id, lights: g.lights, finish: "garage" }]) {
      need(x.id, "garage_door.panel", "garage door");
      if (x.lights) need(x.id, "garage_light.body", "the lights in its door");
      want(x.finish, x.id);
    }
    if (g.face) want(g.face, `the wall round the doors of ${g.id}`);
    want("drive", `the drive of ${g.id}`);
    want(g.walls, `the retaining walls of ${g.id}`);
    if (g.wall_cap) {
      need(g.id, "retaining_wall_cap.body", "the caps on its walls");
      want(g.wall_cap, `the caps on the retaining walls of ${g.id}`);
    }
  }
  for (const q of plan.pents) need(q.id, "pent.body", "its roof");
  for (const x of plan.wall_windows) {
    need(x.id, "wall_window_frame.body", "its frame");
    need(x.id, "wall_window_glass.body", "its glass");
  }
  for (const x of plan.yard_walls) {
    need(x.id, "yard_wall.body", "its wall");
    want(x.finish, x.id);
  }
  for (const k of plan.walks) {
    need(k.id, "walk.body", "its paving");
    want(k.finish, k.id);
  }
  for (const x of plan.downspouts) {
    need(x.id, "downspout.body", "its pipe");
    want("trim", x.id);
  }
  for (const x of plan.roof_vents) {
    need(x.id, "roof_vent.body", "its pipe");
    want("metal", x.id);
  }
  for (const x of plan.services) {
    need(x.id, "service.body", "its conduit");
    want("utility", x.id);
  }
  for (const x of plan.path_lights) {
    need(x.id, "path_light.body", "its post and lamp");
    want("light", x.id);
  }
  for (const x of plan.drains) {
    need(x.id, "drain.body", "its grate");
    want("metal", x.id);
  }
  for (const q of plan.porches) {
    need(q.id, "porch_floor.body", "its floor");
    need(q.id, "porch_roof.body", "its roof");
    if (q.roof === "gable") {
      need(q.id, "porch_gable.body", "its gable");
      need(q.id, "porch_rake.body", "the boards on its gable");
    }
    if (q.under === "lattice") need(q.id, "lattice.body", "its lattice");
  }
  const fence = plan.yard.fence;
  if (fence) {
    if (fence.style === "chain-link") {
      need(fence.side, "fence_post.body", "its posts");
      need(fence.side, "fence_wire.body", "its wire");
    } else need(fence.side, "fence.posts", "its fence");
    for (const i of fence.gates.keys()) need(`${fence.side}.gate${i}`, "gate.posts", "its gate");
  }
  for (const h of plan.yard.hedges) {
    need(h.id, "hedge.foliage", "its foliage");
    want("hedge", h.id);
  }
  for (const s of plan.yard.shrubs) {
    need(s.id, "shrub", "its foliage");
    want("hedge", s.id);
  }
  for (const t of plan.yard.trees) {
    need(t.id, "tree.foliage", "its foliage");
    want(t.finish, t.id);
  }
  const painted = new Set<number>();
  for (const f of mesh.finish) painted.add(f);
  for (const [finish, why] of usedFinishes)
    if (!painted.has(FINISHES.indexOf(finish as FinishName)))
      missing.push(`nothing is painted in ${finish}, which the plan asks for (${why})`);
  for (const name of Object.keys(d.pattern))
    if (!painted.has(FINISHES.indexOf(name as FinishName)))
      missing.push(`a pattern is given to ${name}, which nothing is painted in`);
  if (missing.length) throw new Error(`the plan is not fully drawn: ${missing.join("; ")}`);
}

/** The full house: every tier's parts, each saying which tiers show it. */
export function compileHouse(planRaw: unknown, descRaw: unknown): { mesh: Mesh; palette: Palette } {
  const plan = readPlan(planRaw);
  const d = readDescription(descRaw);
  if (d.plan !== plan.id) throw new Error(`description is for plan ${d.plan}, not ${plan.id}`);
  const { nodes, roles } = houseNodes(plan, d);
  // The lighter trees: the full ones are thousands of triangles each, more than a whole near house may have.
  const drawn = buildPascal(nodes, { plants: "far" });
  const b = new MeshBuilder(shadeFn(plan, d));
  // Where the baked darkening changes with height: the base of the walls, under the eaves, under a porch roof.
  const cuts = [
    0.6,
    ...plan.blocks.map((blk) => eaveY(blk, d) - 0.6),
    ...(plan.porches.length ? [d.floor_m + postHeight(d)] : []),
  ].sort((x, y) => x - y);
  const ids = drawn.parts.map((p) => {
    const role = roles.get(p.node);
    if (!role) throw new Error(`${p.node}: a node the compiler made with no role`);
    const slotName = p.slot.split(":").pop()!;
    // A tree's crown is drawn by `plants`; Pascal's light one is left out.
    if (role.kind === "tree" && slotName === "foliage") return { part: -1, finish: null, wall: false };
    const part = b.begin(
      `${role.kind}.${slotName}`,
      role.source,
      role.until[slotName] ?? role.rest,
      role.from ?? NEAR,
    );
    return {
      part,
      finish: finishOf(p.finish),
      wall: (role.kind === "wall" || role.kind === "wall_far") && (slotName === "a" || slotName === "body"),
    };
  });
  for (let i = 0; i < drawn.part.length; i++) {
    const { part, finish, wall } = ids[drawn.part[i]!]!;
    if (part < 0) continue;
    const p = drawn.pos;
    const out = [drawn.out[i * 3]!, drawn.out[i * 3 + 1]!, drawn.out[i * 3 + 2]!] as const;
    const corner = (k: number): V3 => [p[i * 9 + k * 3]!, p[i * 9 + k * 3 + 1]!, p[i * 9 + k * 3 + 2]!];
    const tri: [V3, V3, V3] = [corner(0), corner(1), corner(2)];
    for (const [x, y, z] of wall ? cutAtHeights(tri, cuts) : [tri]) b.tri(x, y, z, out, finish, part);
  }
  for (const p of plants(plan)) {
    const part = b.begin(p.kind, p.source, MIDDLE, NEAR);
    for (const f of p.facets) b.tri(f.tri[0], f.tri[1], f.tri[2], f.out, p.finish, part);
  }
  const mesh = b.build();
  assertDrawn(plan, d, mesh);
  return { mesh, palette: paletteOf(d) };
}
