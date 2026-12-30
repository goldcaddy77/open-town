import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { THREE } from "../src";
import { compileHouse, houseNodes } from "../src/compiler/compile";
import { assertFinished, FINISHES, MeshBuilder, NO_FINISH, tierFor, triangles } from "../src/compiler/mesh";
import { FAR_LIMIT, filterTier, NEAR_LIMIT, packHouse, packMeshes, tierMesh } from "../src/compiler/pack";
import { readDescription, readPlan } from "../src/compiler/plan";
import { decode, HouseLod, partsOf } from "../src/compiler/read";

const dir = join(import.meta.dir, "../../tests/fixtures/houses");
const load = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8"));
const HOUSES = ["cottage", "ell"] as const;

// Packing runs the visibility pass (thousands of renders a house): a few seconds each on a busy runner, and
// several tests pack more than once, so the default of five seconds is too short.
setDefaultTimeout(60_000);

test("the same description gives the same files twice", () => {
  for (const h of HOUSES) {
    const a = packHouse(load(`plan-${h}.json`), load(`desc-${h}.json`), h);
    const b = packHouse(load(`plan-${h}.json`), load(`desc-${h}.json`), h);
    expect(b.manifest).toBe(a.manifest);
    for (const [i, f] of a.files.entries())
      expect(Buffer.from(b.files[i]!.bytes).equals(Buffer.from(f.bytes))).toBe(true);
  }
});

test("near is under 20,000 triangles, far under 600, and tiers only shrink", () => {
  for (const h of HOUSES) {
    const { files } = packHouse(load(`plan-${h}.json`), load(`desc-${h}.json`), h);
    const [near, middle, far, farthest] = files.map((f) => f.triangles) as [number, number, number, number];
    expect(near).toBeLessThan(NEAR_LIMIT);
    expect(far).toBeLessThan(FAR_LIMIT);
    expect(near).toBeGreaterThan(middle);
    expect(middle).toBeGreaterThan(far);
    expect(far).toBeGreaterThan(farthest);
    expect(farthest).toBeGreaterThan(0);
  }
});

test("every triangle has a finish and a part", () => {
  for (const h of HOUSES) {
    const { mesh } = compileHouse(load(`plan-${h}.json`), load(`desc-${h}.json`));
    expect(() => assertFinished(mesh)).not.toThrow();
    expect(mesh.part.every((p) => mesh.parts[p] !== undefined)).toBe(true);
  }
});

test("the build fails when an outside triangle has no finish", () => {
  const b = new MeshBuilder();
  const part = b.begin("wall", "main.front", 2);
  b.tri([0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 0, 1], null, part);
  const m = b.build();
  expect(m.finish[0]).toBe(NO_FINISH);
  expect(() => assertFinished(m, "unpainted")).toThrow(/1 triangles have no finish \(wall main.front\)/);
});

test("a second shape is only a second plan: different blocks, roofs and openings", () => {
  const cottage = readPlan(load("plan-cottage.json"));
  const ell = readPlan(load("plan-ell.json"));
  expect(ell.blocks.length).toBeGreaterThan(cottage.blocks.length);
  expect(ell.blocks.map((b) => b.roof.kind)).toContain("flat");
  expect(ell.openings.some((o) => o.kind === "garage_door")).toBe(true);
});

test("walls face outward", () => {
  const plan = readPlan(load("plan-cottage.json"));
  const blk = plan.blocks[0]!;
  const { mesh } = compileHouse(plan, load("desc-cottage.json"));
  const wall = new Set(mesh.parts.filter((p) => p.kind === "wall.a").map((p) => p.id));
  let seen = 0;
  for (let t = 0; t < triangles(mesh); t++) {
    if (!wall.has(mesh.part[t]!)) continue;
    seen++;
    const p = mesh.pos.subarray(t * 9, t * 9 + 9);
    const n = [
      (p[4]! - p[1]!) * (p[8]! - p[2]!) - (p[5]! - p[2]!) * (p[7]! - p[1]!),
      (p[5]! - p[2]!) * (p[6]! - p[0]!) - (p[3]! - p[0]!) * (p[8]! - p[2]!),
      (p[3]! - p[0]!) * (p[7]! - p[1]!) - (p[4]! - p[1]!) * (p[6]! - p[0]!),
    ];
    const from = [
      (p[0]! + p[3]! + p[6]!) / 3 - (blk.x + blk.w / 2),
      (p[2]! + p[5]! + p[8]!) / 3 - (blk.z + blk.d / 2),
    ];
    expect(n[0]! * from[0]! + n[2]! * from[1]!).toBeGreaterThan(0);
  }
  expect(seen).toBeGreaterThan(0);
});

test("baked darkening: the foot of a wall is darker than its middle", () => {
  const { mesh } = compileHouse(load("plan-cottage.json"), load("desc-cottage.json"));
  let low = 255;
  let high = 0;
  for (let v = 0; v < mesh.shade.length; v++) {
    const y = mesh.pos[v * 3 + 1]!;
    if (y < 0.01) low = Math.min(low, mesh.shade[v]!);
    if (y > 0.59 && y < 1.2) high = Math.max(high, mesh.shade[v]!);
  }
  expect(low).toBeLessThan(high);
});

test("bad input is refused when read", () => {
  expect(() => readPlan({ v: 1, id: "x", blocks: [] })).toThrow();
  const plan = load("plan-cottage.json");
  plan.openings[0].block = "nope";
  expect(() => readPlan(plan)).toThrow(/no block nope/);
  expect(() => readDescription({ v: 1, plan: "cottage", finish: { wall: "red" } })).toThrow();
  expect(() => compileHouse(load("plan-cottage.json"), load("desc-ell.json"))).toThrow(
    /description is for plan/,
  );
  const wide = load("plan-cottage.json");
  wide.openings[1].w = 20;
  expect(() => compileHouse(wide, load("desc-cottage.json"))).toThrow(/does not fit/);
});

test("filterTier keeps parts by their last tier", () => {
  const { mesh } = compileHouse(load("plan-cottage.json"), load("desc-cottage.json"));
  for (const index of [0, 1, 2, 3])
    for (const p of filterTier(mesh, index).part) {
      expect(mesh.parts[p]!.from).toBeLessThanOrEqual(index);
      expect(mesh.parts[p]!.until).toBeGreaterThanOrEqual(index);
    }
});

test("packHouse itself fails on an unfinished triangle and on a tier over its limit", () => {
  const { mesh, palette } = compileHouse(load("plan-cottage.json"), load("desc-cottage.json"));
  const bad = new MeshBuilder();
  bad.tri([0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 0, 1], null, bad.begin("wall", "x", 3));
  expect(() => packMeshes(bad.build(), palette, "unpainted")).toThrow(/no finish/);
  expect(() => packMeshes(mesh, palette, "ok")).not.toThrow();
  expect(() =>
    packHouse(load("plan-cottage.json"), load("desc-cottage.json"), "tight", { near: 10, far: 600 }),
  ).toThrow(/near has \d+ triangles, limit 10/);
  expect(() =>
    packHouse(load("plan-cottage.json"), load("desc-cottage.json"), "tight", { near: 20000, far: 10 }),
  ).toThrow(/far has \d+ triangles, limit 10/);
});

test("a part number in any file means the same part in the manifest", () => {
  const packed = packHouse(load("plan-cottage.json"), load("desc-cottage.json"), "cottage");
  const manifest = JSON.parse(packed.manifest) as { parts: [number, string, string][] };
  expect(manifest.parts.map((p) => p[0])).toEqual(manifest.parts.map((_, i) => i));
  for (const f of packed.files) {
    const m = decode(f.bytes);
    expect(m.part.length).toBe(f.triangles);
    for (const p of m.part) expect(manifest.parts[p]).toBeDefined();
  }
  const farthest = decode(packed.files[3]!.bytes);
  for (const p of farthest.part) expect(manifest.parts[p]![1]).toStartWith("hull.");
});

test("the packer drops what a walker cannot see: the walls where two blocks meet", () => {
  const { mesh } = compileHouse(load("plan-ell.json"), load("desc-ell.json"));
  const near = tierMesh(mesh, 0);
  expect(triangles(near)).toBeLessThan(triangles(filterTier(mesh, 0)));
  // The hall's right wall stands at x = 12, inside the wing: nothing of it is left.
  const hall = new Set(mesh.parts.filter((p) => p.kind === "wall.a" && p.source === "hall").map((p) => p.id));
  const buried = (m: typeof mesh) => {
    let n = 0;
    for (let t = 0; t < triangles(m); t++) {
      if (!hall.has(m.part[t]!)) continue;
      if ([0, 3, 6].every((o) => Math.abs(m.pos[t * 9 + o]! - 12) < 0.01)) n++;
    }
    return n;
  };
  expect(buried(filterTier(mesh, 0))).toBeGreaterThan(0);
  expect(buried(near)).toBe(0);
});

test("a tier file reads back to what was written", () => {
  const packed = packHouse(load("plan-ell.json"), load("desc-ell.json"), "ell");
  const direct = tierMesh(compileHouse(load("plan-ell.json"), load("desc-ell.json")).mesh, 1);
  const back = decode(packed.files[1]!.bytes);
  expect(Array.from(back.pos)).toEqual(Array.from(direct.pos));
  expect(Array.from(back.finish)).toEqual(Array.from(direct.finish));
  expect(() => decode(new Uint8Array(12))).toThrow(/not a house/);
});

test("the version drawn follows the walker's distance", () => {
  expect([0, 21.9, 22, 54.9, 55, 139.9, 140, 900].map(tierFor)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  const packed = packHouse(load("plan-cottage.json"), load("desc-cottage.json"), "cottage");
  const palette = JSON.parse(packed.manifest).palette;
  const lod = new HouseLod(
    packed.files.map((f) => decode(f.bytes)),
    palette,
  );
  lod.position.set(100, 0, 0);
  lod.updateMatrixWorld(true);
  const seenAt = (d: number) => lod.update(new THREE.Vector3(100 - d, 1.6, 0));
  expect([10, 30, 80, 200].map(seenAt)).toEqual([0, 1, 2, 3]);
  expect(lod.tiers.map((t) => t.visible)).toEqual([false, false, false, true]);
  expect(seenAt(10)).toBe(0);
  expect(lod.tiers.map((t) => t.visible)).toEqual([true, false, false, false]);
});

test("the porch railing runs round the open sides and leaves the steps clear", () => {
  const plan = readPlan(load("plan-cottage.json"));
  const q = plan.porches[0]!;
  const blk = plan.blocks.find((b) => b.id === q.block)!;
  const { mesh } = compileHouse(plan, load("desc-cottage.json"));
  const infill = new Set(mesh.parts.filter((p) => p.kind === "railing.infill").map((p) => p.id));
  const xs = [blk.x + q.from * blk.w, blk.x + q.to * blk.w];
  const mid = (xs[0]! + xs[1]!) / 2;
  const frontZ = blk.z + blk.d;
  expect(infill.size).toBeGreaterThan(0);
  for (let t = 0; t < triangles(mesh); t++) {
    if (!infill.has(mesh.part[t]!)) continue;
    // Each baluster stands on the porch's edge, never across the middle of the porch or at the door.
    const x = (mesh.pos[t * 9]! + mesh.pos[t * 9 + 3]! + mesh.pos[t * 9 + 6]!) / 3;
    const z = (mesh.pos[t * 9 + 2]! + mesh.pos[t * 9 + 5]! + mesh.pos[t * 9 + 8]!) / 3;
    const onEnd = Math.abs(x - xs[0]!) < 0.15 || Math.abs(x - xs[1]!) < 0.15;
    const onOuter = Math.abs(z - (frontZ + q.depth - 0.05)) < 0.15;
    expect(onEnd || onOuter).toBe(true);
    if (onOuter && !onEnd) expect(Math.abs(x - mid)).toBeGreaterThan(0.3);
  }
});

test("porch posts stand apart, however many the plan asks for", () => {
  for (const posts of [2, 3, 4, 8, 12]) {
    const plan = load("plan-cottage.json");
    plan.porches[0].posts = posts;
    const { mesh } = compileHouse(plan, load("desc-cottage.json"));
    const boxes = mesh.parts
      .filter((p) => p.kind === "porch_post.body")
      .map((p) => {
        const b = [Infinity, Infinity, -Infinity, -Infinity];
        mesh.part.forEach((id, t) => {
          if (id !== p.id) return;
          for (const o of [0, 3, 6]) {
            const [x, z] = [mesh.pos[t * 9 + o]!, mesh.pos[t * 9 + o + 2]!];
            b[0] = Math.min(b[0]!, x);
            b[1] = Math.min(b[1]!, z);
            b[2] = Math.max(b[2]!, x);
            b[3] = Math.max(b[3]!, z);
          }
        });
        return b as [number, number, number, number];
      });
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    for (const [i, a] of boxes.entries())
      for (const c of boxes.slice(i + 1))
        expect(a[0] < c[2] && c[0] < a[2] && a[1] < c[3] && c[1] < a[3]).toBe(false);
  }
});

test("a plan with a repeated tree id, or a description for another plan, is refused", () => {
  const plan = load("plan-cottage.json");
  plan.yard.trees.push({ ...plan.yard.trees[0] });
  expect(() => readPlan(plan)).toThrow(/duplicate id/);
  expect(() => compileHouse(load("plan-cottage.json"), load("desc-ell.json"))).toThrow(
    /description is for plan/,
  );
});

const parts = (m: ReturnType<typeof compileHouse>["mesh"], index: number) => {
  const t = filterTier(m, index);
  return new Set(Array.from(t.part, (p) => t.parts[p]!.kind));
};

test("the farthest version is from the footprint and roof alone: a few dozen triangles", () => {
  for (const h of HOUSES) {
    const { mesh } = compileHouse(load(`plan-${h}.json`), load(`desc-${h}.json`));
    const far = filterTier(mesh, 3);
    expect(triangles(far)).toBeLessThan(40);
    expect([...parts(mesh, 3)].every((k) => k.startsWith("hull."))).toBe(true);
  }
});

test("the far version keeps flat roofs, porch posts, fence posts and the fascia that seals a flat roof", () => {
  for (const [h, kinds] of [
    ["ell", ["roof.top", "roof.edge"]],
    ["cottage", ["porch_roof.body", "porch_post.body", "fence.posts", "tree_far.body"]],
  ] as const) {
    const packed = packHouse(load(`plan-${h}.json`), load(`desc-${h}.json`), h);
    const man = JSON.parse(packed.manifest);
    const far = decode(packed.files[2]!.bytes, partsOf(man));
    const present = new Set(Array.from(far.part, (p) => far.parts[p]!.kind));
    for (const k of kinds) expect(present.has(k)).toBe(true);
    if (h === "ell") {
      // An up-facing top above eye height (the flat roof) must still be drawn.
      let up = 0;
      for (let t = 0; t < triangles(far); t++) {
        const p = far.pos;
        if (
          far.parts[far.part[t]!]!.kind === "roof.top" &&
          p[t * 9 + 1]! > 6 &&
          p[t * 9 + 4] === p[t * 9 + 1]
        )
          up++;
      }
      expect(up).toBeGreaterThan(0);
    }
  }
});

test("the middle version keeps the fence's posts and rails, and the full tree; the far one swaps in a light tree", () => {
  const { mesh } = compileHouse(load("plan-cottage.json"), load("desc-cottage.json"));
  const middle = parts(mesh, 1);
  const far = parts(mesh, 2);
  for (const k of ["fence.posts", "railing.rail", "tree.foliage", "tree.bark"])
    expect(middle.has(k)).toBe(true);
  for (const k of ["railing.rail", "tree.foliage", "tree.bark", "wall.a", "window.glass"])
    expect(far.has(k)).toBe(false);
  expect(far.has("wall_far.body")).toBe(true);
  expect(far.has("window_far.body")).toBe(true);
  expect(middle.has("tree_far.body")).toBe(false);
});

test("the houses are made of Pascal nodes: walls, openings, roofs, blocks, fences and trees", () => {
  const types = (h: string) => {
    const { nodes } = houseNodes(readPlan(load(`plan-${h}.json`)), readDescription(load(`desc-${h}.json`)));
    return new Set(nodes.map((n) => n.type));
  };
  for (const t of [
    "building",
    "level",
    "wall",
    "window",
    "door",
    "roof",
    "roof-segment",
    "block",
    "fence",
    "tree",
  ])
    expect([...types("cottage")] as string[]).toContain(t);
  const { mesh } = compileHouse(load("plan-cottage.json"), load("desc-cottage.json"));
  // Every part came from a node the compiler wrote and Pascal drew.
  expect(mesh.parts.every((p) => p.kind.includes("."))).toBe(true);
});

test("gable ends are siding, and stay in the far version; a flat roof keeps its outer edge in far", () => {
  const { mesh } = compileHouse(load("plan-cottage.json"), load("desc-cottage.json"));
  const wall = FINISHES.indexOf("wall");
  let gables = 0;
  for (let t = 0; t < triangles(mesh); t++) {
    const part = mesh.parts[mesh.part[t]!]!;
    if (part.kind !== "roof.gable-left" && part.kind !== "roof.gable-right") continue;
    // The full roof's gable ends stop at middle; the far roof's are what far shows.
    if (part.from < 2) continue;
    gables++;
    expect(mesh.finish[t]).toBe(wall);
    expect(part.until).toBeGreaterThanOrEqual(2);
  }
  expect(gables).toBeGreaterThan(0);
});

test("no far roof face stands off the gable wall without the faces that join it", () => {
  for (const h of HOUSES) {
    const { mesh } = compileHouse(load(`plan-${h}.json`), load(`desc-${h}.json`));
    const far = filterTier(mesh, 2);
    // The reach of each roof part of each block, across and along the ground.
    const reach = new Map<string, Map<string, number[]>>();
    for (let t = 0; t < triangles(far); t++) {
      const part = far.parts[far.part[t]!]!;
      if (!part.kind.startsWith("roof.")) continue;
      const byKind = reach.get(part.source) ?? new Map<string, number[]>();
      reach.set(part.source, byKind);
      const b = byKind.get(part.kind) ?? [Infinity, -Infinity, Infinity, -Infinity];
      byKind.set(part.kind, b);
      for (let v = 0; v < 3; v++) {
        const x = far.pos[t * 9 + v * 3]!;
        const z = far.pos[t * 9 + v * 3 + 2]!;
        b[0] = Math.min(b[0]!, x);
        b[1] = Math.max(b[1]!, x);
        b[2] = Math.min(b[2]!, z);
        b[3] = Math.max(b[3]!, z);
      }
    }
    for (const [source, byKind] of reach) {
      const edge = byKind.get("roof.edge");
      expect(edge).toBeDefined();
      // Whatever the roof's slopes reach past the wall, the boards that close it reach as far.
      for (const kind of ["roof.top", "roof.wall"]) {
        const b = byKind.get(kind);
        if (!b) continue;
        for (let i = 0; i < 4; i++) {
          const gap = i % 2 === 0 ? edge![i]! - b[i]! : b[i]! - edge![i]!;
          expect(gap).toBeLessThanOrEqual(0.05);
        }
      }
      expect(source.length).toBeGreaterThan(0);
    }
  }
});

test("the far roof is closed: it has no overhang, so no board stands off the deck it joins", () => {
  for (const h of HOUSES) {
    const { mesh } = compileHouse(load(`plan-${h}.json`), load(`desc-${h}.json`));
    const far = filterTier(mesh, 2);
    const full = filterTier(mesh, 1);
    const kinds = (m: typeof far) => {
      const k = new Set<string>();
      for (let t = 0; t < triangles(m); t++) k.add(m.parts[m.part[t]!]!.kind);
      return k;
    };
    expect(kinds(far).has("roof.edge")).toBe(true);
    expect(kinds(full).has("roof.fascia")).toBe(true);
    // The far roof reaches no further out than the middle one's.
    const reach = (m: typeof far) => {
      let r = 0;
      for (let t = 0; t < triangles(m); t++) {
        if (!m.parts[m.part[t]!]!.kind.startsWith("roof.")) continue;
        for (let v = 0; v < 3; v++)
          r = Math.max(r, Math.abs(m.pos[t * 9 + v * 3]!), Math.abs(m.pos[t * 9 + v * 3 + 2]!));
      }
      return r;
    };
    expect(reach(far)).toBeLessThan(reach(full));
  }
});

test("far walls are lit like near walls: only their foot and their eave are darkened", () => {
  for (const h of HOUSES) {
    const { mesh } = compileHouse(load(`plan-${h}.json`), load(`desc-${h}.json`));
    const brightest = (kind: string) => {
      let best = 0;
      for (let t = 0; t < triangles(mesh); t++) {
        if (mesh.parts[mesh.part[t]!]!.kind !== kind) continue;
        for (let v = 0; v < 3; v++) best = Math.max(best, mesh.shade[t * 3 + v]!);
      }
      return best;
    };
    expect(brightest("wall_far.body")).toBe(255);
    expect(brightest("wall.a")).toBe(255);
  }
});

test("every invented house the site shows by tier files is inside their limits", async () => {
  const { houseNames } = await import("../../scripts/make-showcase");
  expect(houseNames()).toContain("cottage");
  for (const h of houseNames())
    expect(() => packHouse(load(`plan-${h}.json`), load(`desc-${h}.json`), h)).not.toThrow();
});
