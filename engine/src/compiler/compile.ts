// The house compiler: a plan and a description in, triangles out, each with its finish and part. Pure and
// deterministic: the same two inputs give the same bytes. The plan and the description become a list of
// Pascal nodes (levels, walls, windows, doors, roofs, blocks, fences, trees); `buildPascal` draws them in one
// call, and each triangle it returns goes to the `MeshBuilder` with its finish, its part and its baked
// darkening. Nothing is drawn by hand here: a surface the compiler wants is a node.

import { createBoxBlockTopology } from "../../pascal/core/schema/nodes/block";
import { cutAtHeights, FINISHES, type FinishName, type Mesh, MeshBuilder, type V3 } from "./mesh";
import { buildPascal, type PascalNode } from "./pascal";
import { type Description, type Plan, readDescription, readPlan, type CompilerSide as Side } from "./plan";

type Block = Plan["blocks"][number];

/** Tier indexes for a part's `from` and `until`. */
const NEAR = 0;
const MIDDLE = 1;
const FAR = 2;
const FARTHEST = 3;

export type Palette = Record<FinishName, string>;

export function paletteOf(d: Description): Palette {
  return {
    wall: d.finish.wall,
    trim: d.finish.trim,
    roof: d.finish.roof,
    door: d.finish.door,
    foundation: d.finish.foundation,
    porch_floor: d.finish.porch,
    railing: d.finish.trim,
    garage: d.finish.garage ?? d.finish.wall,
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
        b.roof.kind === "flat" ? onFrontBack || onEnds : b.roof.ridge === "x" ? onFrontBack : onEnds;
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
  const turned = blk.roof.kind === "gable" && blk.roof.ridge === "z";
  const [w, dd] = turned ? [blk.d, blk.w] : [blk.w, blk.d];
  const T = eaveY(blk, d);
  const [hw, hd] = [w / 2, dd / 2];
  const R = T + hd * Math.tan((d.roof_pitch_deg * Math.PI) / 180);
  const v: Record<string, [number, number, number]> = {
    bFL: [-hw, 0, hd],
    bFR: [hw, 0, hd],
    bBR: [hw, 0, -hd],
    bBL: [-hw, 0, -hd],
    eFL: [-hw, T, hd],
    eFR: [hw, T, hd],
    eBR: [hw, T, -hd],
    eBL: [-hw, T, -hd],
    rL: [-hw, R, 0],
    rR: [hw, R, 0],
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
          ["gable-right", ["eFR", "eBR", "rR"], "wall"],
          ["gable-left", ["eBL", "eFL", "rL"], "wall"],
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
      faces: faces.map(([k, vertexIds, materialSlot]) => ({ id: k, vertexIds, materialSlot })),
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
  nodes.push({ type: "level", id: ground, parentId: "building_yard", height: 3 });
  // Raised things (a porch's posts and railing) stand on a level lifted to the porch floor.
  const raised = "level_porch";
  nodes.push({ type: "building", id: "building_porch" });
  nodes.push({ type: "level", id: raised, parentId: "building_porch", height: 3, baseElevation: d.floor_m });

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
      nodes.push({ type: "level", id: `level_${b}_${k}`, parentId: building, level: k, height });
    });
    const top = `level_${b}_top`;
    nodes.push({ type: "level", id: top, parentId: building, level: blk.storeys, height: 1 });

    // A plinth round the base of the walls, in the foundation finish.
    add(
      box(
        `block_${b}_plinth`,
        ground,
        [blk.x + blk.w / 2, 0, blk.z + blk.d / 2],
        [blk.w + 0.06, d.floor_m, blk.d + 0.06],
        "foundation",
      ),
      blockRole(blk, "foundation", {}, FAR),
    );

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
        add(
          {
            type: "wall",
            id,
            parentId: `level_${b}_${k}`,
            start: from(inset),
            end: from(w.len - inset),
            thickness: wallThickness,
            slots: paint({ a: "wall", b: "wall", edge: "wall" }),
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
          wallMaterialPreset: "scene:wall",
          heelMaterialPreset: "scene:wall",
        },
        role,
      );
      add(
        {
          type: "roof-segment",
          id: id.replace("roof_", "rseg_"),
          parentId: id,
          roofType: flat ? "flat" : "gable",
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
          gableLeftMaterialPreset: "scene:wall",
          gableRightMaterialPreset: "scene:wall",
        },
        role,
      );
    };
    roofNodes(roof, false);
    roofNodes(`${roof}_far`, true);
    // The far version has no holes cut in its walls: a plain shell, with each opening laid on it as a thin box.
    add(
      box(
        `block_${b}_shell`,
        ground,
        [blk.x + blk.w / 2, 0, blk.z + blk.d / 2],
        [blk.w, eaveY(blk, d), blk.d],
        "wall",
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
        o.kind === "window" ? "glass" : o.kind === "door" ? "door" : "garage",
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
          slots: paint({ frame: "trim", glass: "glass", sill: "trim", shutters: "trim" }),
        },
        { kind: "window", source: o.id, until: { glass: MIDDLE, frame: MIDDLE }, rest: NEAR },
      );
    } else {
      add(
        {
          type: "door",
          id: `door_${sanitize(o.id)}`,
          ...common,
          ...(o.kind === "garage_door"
            ? { doorCategory: "garage" as const, doorType: "garage-sectional" as const, handle: false }
            : // A flush leaf: raised panels would cost the far version more than it can spare.
              { segments: [{ type: "panel" as const, heightRatio: 1, panelDepth: 0 }] }),
          slots: paint({
            panel: o.kind === "door" ? "door" : "garage",
            frame: "trim",
            glass: "glass",
            hardware: "trim",
            reveal: "trim",
          }),
        },
        {
          kind: o.kind,
          source: o.id,
          until: { panel: MIDDLE, glass: MIDDLE, frame: MIDDLE, reveal: MIDDLE },
          rest: NEAR,
        },
      );
    }
  }

  for (const q of plan.porches) porch(q, plan, d, raised, ground, add);
  yard(plan, ground, add);
  return { nodes, roles };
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
  add(
    box(
      `block_${id}_floor`,
      ground,
      [(lx + hx) / 2, 0, (lz + hz) / 2],
      [hx - lx, d.floor_m, hz - lz],
      "porch_floor",
    ),
    role("porch_floor", {}, FAR),
  );
  const postH = postHeight(d);
  const post = 0.14;
  const postOff = q.depth - 0.05;
  const midS = (q.from + q.to) / 2;
  const gapS = Math.min(0.6, ((q.to - q.from) * w.len) / 4) / w.len;
  // Corner posts stand on the railing corners. The entry gets one post on each side of it, so the porch reads
  // the same left and right of the door; an inner post that would land in or beside that pair is left out.
  const frame = gapS + post / w.len;
  const stops: number[] = [];
  let framed = false;
  for (let i = 0; i < q.posts; i++) {
    const s = q.from + ((q.to - q.from) * i) / (q.posts - 1);
    const inner = i > 0 && i < q.posts - 1;
    if (inner && Math.abs(s - midS) < frame + post / w.len) {
      if (framed) continue;
      framed = true;
      stops.push(midS - frame, midS + frame);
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
  add(
    box(
      `block_${id}_roof`,
      raised,
      [(rx0 + rx1) / 2, postH, (rz0 + rz1) / 2],
      [rx1 - rx0, 0.18, rz1 - rz0],
      "roof",
    ),
    role("porch_roof", {}, FAR),
  );
  // The railing runs round the open sides only: the outer edge, with a gap at the steps, and both ends.
  const edge = q.depth - 0.05;
  const runs: [number, number, number, number][] = [
    [q.from, 0.05, q.from, edge],
    [q.to, 0.05, q.to, edge],
    [q.from, edge, midS - gapS, edge],
    [midS + gapS, edge, q.to, edge],
  ];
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
        slots: paint({ posts: "railing", infill: "railing", base: "railing", rail: "railing" }),
      },
      role("railing", { posts: MIDDLE, rail: MIDDLE }, NEAR),
    );
  });
}

function yard(plan: Plan, ground: string, add: (n: PascalNode, role: Role) => void) {
  const f = plan.yard.fence;
  if (f) {
    const blk = plan.blocks[0]!;
    const w = wallOf(blk, f.side);
    const a = at(w, 0, 0, f.setback);
    const z = at(w, w.len, 0, f.setback);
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
        slots: paint({ posts: "fence", infill: "fence", base: "fence", rail: "fence" }),
      },
      { kind: "fence", source: f.side, until: { posts: FAR, rail: MIDDLE }, rest: NEAR },
    );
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
        seed: [...t.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) | 0, 7),
        slots: paint({ bark: "trunk", foliage: "leaf" }),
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
    standIn("crown", [t.height * 0.45, t.height * 0.55, t.height * 0.45], t.height * 0.4, "leaf");
  }
}

/** A finish name Pascal handed back, as one of ours; null stays null so the build can refuse it. */
function finishOf(name: string | null): FinishName | null {
  if (name === null) return null;
  if (!(FINISHES as readonly string[]).includes(name)) throw new Error(`no finish called ${name}`);
  return name as FinishName;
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
    const p = drawn.pos;
    const out = [drawn.out[i * 3]!, drawn.out[i * 3 + 1]!, drawn.out[i * 3 + 2]!] as const;
    const corner = (k: number): V3 => [p[i * 9 + k * 3]!, p[i * 9 + k * 3 + 1]!, p[i * 9 + k * 3 + 2]!];
    const tri: [V3, V3, V3] = [corner(0), corner(1), corner(2)];
    for (const [x, y, z] of wall ? cutAtHeights(tri, cuts) : [tri]) b.tri(x, y, z, out, finish, part);
  }
  return { mesh: b.build(), palette: paletteOf(d) };
}
