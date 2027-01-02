// The crown sheet: what a far tree is drawn from. No browser: the sheet is plain pixels, and the recipe's meshes are read.
import { expect, test } from "bun:test";
import { type ChunkFeature, projector, TREE_HABITS } from "@opentown/contracts";
import * as THREE from "three";
import { building } from "../src/recipes/building";
import {
  angleRow,
  anglesFor,
  bakeCrownSheet,
  CROWN_CELL_PX,
  CROWN_KINDS,
  crownKindOf,
  crownTexture,
  isLeaf,
  meanCrownShade,
  nearLeafShade,
  sheetBytes,
  sheetSize,
} from "../src/recipes/crown-sheet";
import { tree } from "../src/recipes/tree";
import { treeColor, triangleCount } from "../src/recipes/tree-habits";
import { leafMask } from "../src/recipes/tree-near";
import type { RecipeContext } from "../src/recipes/types";
import { CROWN_PIXEL, chunkMaterial } from "../src/render/chunk-mesh";
import { crownColorGlsl } from "../src/render/shared";
import { headless } from "./headless";

const P = projector({ lon: 174.78, lat: -41.29, h_m: 0 });
const ctxOf = (lowPower: boolean): RecipeContext => ({
  frame: P,
  settings: {},
  materials: {},
  hash: (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7),
  lowPower,
  groundHeight: () => 0,
});
const feat = (id: string, x: number, props: Record<string, unknown> = {}): ChunkFeature =>
  ({
    type: "Feature",
    geometry: { type: "Point", coordinates: P.toLonLat(x, 3, 0).slice(0, 2) },
    properties: { _id: id, ...props },
  }) as unknown as ChunkFeature;

test("a phone's sheet holds only the two low viewing angles and adds at most 4 MB of picture memory", () => {
  expect(anglesFor(true).length).toBe(2);
  expect(anglesFor(false).length).toBe(4);
  expect(anglesFor(true)).toEqual(anglesFor(false).slice(0, 2));
  expect(sheetSize(true)).toEqual({ width: CROWN_KINDS.length * CROWN_CELL_PX, height: 2 * CROWN_CELL_PX });
  // Worked out from the sheet's size: four bytes a pixel and a third more for the mips.
  const { width, height } = sheetSize(true);
  expect(sheetBytes(true)).toBe(Math.ceil((width * height * 4 * 4) / 3));
  expect(sheetBytes(true)).toBeLessThanOrEqual(4 * 2 ** 20);
  expect(sheetBytes(false)).toBeLessThanOrEqual(4 * 2 ** 20);
  expect(bakeCrownSheet(true).rgba.length).toBe(width * height * 4);
});

test("every picture is a leafy crown: most of it leaf but not a solid blob, with many shades and a ragged edge", () => {
  const s = bakeCrownSheet(false);
  for (let row = 0; row < anglesFor(false).length; row++)
    for (const [col, kind] of CROWN_KINDS.entries()) {
      let leaf = 0;
      let edge = 0;
      const shades = new Set<number>();
      const at = (x: number, y: number) =>
        s.rgba[((row * CROWN_CELL_PX + y) * s.width + col * CROWN_CELL_PX + x) * 4 + 3]! >= 128;
      for (let y = 1; y < CROWN_CELL_PX - 1; y++)
        for (let x = 1; x < CROWN_CELL_PX - 1; x++) {
          if (!at(x, y)) continue;
          leaf++;
          shades.add(s.rgba[((row * CROWN_CELL_PX + y) * s.width + col * CROWN_CELL_PX + x) * 4]!);
          if (!at(x - 1, y) || !at(x + 1, y) || !at(x, y - 1) || !at(x, y + 1)) edge++;
        }
      const share = leaf / (CROWN_CELL_PX * CROWN_CELL_PX);
      expect({ kind, row, ok: share > 0.15 && share < 0.8 }).toEqual({ kind, row, ok: true });
      // A smooth blob's edge is the length of a round outline (about 2 x pi x r); leaf clumps make it longer.
      expect({ kind, row, ok: edge > 2 * Math.PI * Math.sqrt(leaf / Math.PI) * 1.15 }).toEqual({
        kind,
        row,
        ok: true,
      });
      expect({ kind, row, ok: shades.size >= 12 }).toEqual({ kind, row, ok: true });
    }
});

test("every picture's opaque crown spans its cell's full width and reaches the top, so a card scaled to a tree's spread and height draws it that size", () => {
  const s = bakeCrownSheet(false);
  const px = CROWN_CELL_PX;
  for (let row = 0; row < anglesFor(false).length; row++)
    for (const [col, kind] of CROWN_KINDS.entries()) {
      let x0 = px;
      let x1 = -1;
      let y1 = -1;
      for (let y = 0; y < px; y++)
        for (let x = 0; x < px; x++)
          if (s.rgba[((row * px + y) * s.width + col * px + x) * 4 + 3]! >= 128) {
            x0 = Math.min(x0, x);
            x1 = Math.max(x1, x);
            y1 = Math.max(y1, y);
          }
      expect([kind, row, (x1 - x0 + 1) / px >= 0.95, y1 >= px - 2]).toEqual([kind, row, true, true]);
    }
});

test("every habit is drawn as some kind of the sheet", () => {
  for (const h of TREE_HABITS) expect(CROWN_KINDS).toContain(crownKindOf(h));
});

test("the nearest viewing angle is chosen for the angle to the crown, level or below counting as level", () => {
  expect(angleRow(-20, false)).toBe(0);
  expect(angleRow(0, false)).toBe(0);
  expect(angleRow(30, false)).toBe(1);
  expect(angleRow(60, false)).toBe(3);
  expect(angleRow(90, false)).toBe(3);
  // A phone has no third or fourth angle: the highest it has.
  expect(angleRow(60, true)).toBe(1);
});

test("near and far trees of one species match in colour: the mean colour of a crown picture is the near leaf cards' mean colour", () => {
  const near = nearLeafShade();
  expect(near).toBeGreaterThan(0.5);
  for (const lowPower of [false, true])
    for (let row = 0; row < anglesFor(lowPower).length; row++)
      for (const kind of CROWN_KINDS) {
        // Both are the tree's own leaf colour times a shade: the tint is the same, so the shade is what is compared.
        expect(Math.abs(meanCrownShade(kind, row, lowPower) - near)).toBeLessThan(0.01);
      }
  // And the drawn far tree reads that sheet, with its gain on the material and the same instance colour as the near one.
  for (const lowPower of [false, true]) {
    const built = tree.build([feat("a", 0, { "tree.habit": "round" })], { recipe: "tree" }, ctxOf(lowPower));
    const layer = built.object as THREE.LOD;
    const cam = (x: number) => {
      const c = new THREE.PerspectiveCamera();
      c.position.set(x, 1.6, 0);
      c.updateMatrixWorld(true);
      layer.update(c);
      return built.pickables.map((p) => p.mesh as THREE.InstancedMesh).filter((m) => m.visible);
    };
    const tint = (m: THREE.InstancedMesh) => {
      const c = new THREE.Color();
      m.getColorAt(0, c);
      return c.toArray();
    };
    const leaves = cam(5 - 0).find(
      (m) =>
        (m.material as THREE.MeshLambertMaterial).alphaTest === 0.5 &&
        (m.material as THREE.MeshLambertMaterial).map === leafMask(),
    )!;
    const farMesh = cam(150).find((m) => triangleCount(m.geometry) === 4)!;
    const mat = farMesh.material as THREE.MeshLambertMaterial;
    expect(mat.color.r).toBeCloseTo(bakeCrownSheet(lowPower).gain, 6);
    expect(tint(farMesh)).toEqual(tint(leaves));
    const want = treeColor(ctxOf(lowPower).hash("a"), false).toArray();
    for (const [i, v] of want.entries()) expect(tint(farMesh)[i]).toBeCloseTo(v, 6);
  }
});

const house = (id: string) =>
  ({
    type: "Feature",
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [-4, -4],
          [4, -4],
          [4, 4],
          [-4, 4],
          [-4, -4],
        ].map(([x, n]) => P.toLonLat(x!, n!).slice(0, 2)),
      ],
    },
    properties: {
      _id: id,
      _kind: "building",
      _p: {},
      "height.base_elevation_m": 0,
      "height.top_elevation_m": 6,
      "roof.form": "flat",
    },
  }) as unknown as ChunkFeature;

/** The crown sheet the building recipe's own tile material reads, for a device class. */
function sheetOfBuilding(lowPower: boolean): THREE.Texture {
  const built = headless(() => building.build([house("a")], { recipe: "building" }, ctxOf(lowPower)));
  const made = [];
  while (built.deferred!.remaining()) made.push(...built.deferred!.step(0, [0, 0]));
  const mesh = made.find((p) => p.mesh.name === "building-chunk")!.mesh as THREE.Mesh;
  return (mesh.material as THREE.Material).userData.textures[3];
}

test("every chunk material and the recipe share one sheet texture for a device class, never one for each tile", () => {
  // The recipe's own tile material, for each device class: a phone must not read the desktop sheet.
  expect(sheetOfBuilding(true)).toBe(crownTexture(true));
  expect(sheetOfBuilding(false)).toBe(crownTexture(false));
  expect(crownTexture(true).image.height).toBe(2 * CROWN_CELL_PX);
  expect(crownTexture(false).image.data).toBe(bakeCrownSheet(false).rgba);
  expect(crownTexture(true)).toBe(crownTexture(true));
  // The recipe builds its picture material again and again, from the same texture.
  for (const lowPower of [false, true]) {
    const maps = [0, 1].map((k) => {
      const built = tree.build(
        [feat(`t${k}`, 0, { "tree.habit": "round" })],
        { recipe: "tree" },
        ctxOf(lowPower),
      );
      const far = built.pickables
        .map((p) => p.mesh as THREE.InstancedMesh)
        .find((m) => triangleCount(m.geometry) === 4)!;
      return (far.material as THREE.MeshLambertMaterial).map;
    });
    expect(maps[0]).toBe(crownTexture(lowPower));
    expect(maps[1]).toBe(maps[0]);
  }
});

test("no smooth, cone or six-sided crown is built at any distance: past the near trees every leafy tree is a 4-triangle crown picture", () => {
  for (const lowPower of [false, true]) {
    const habits = TREE_HABITS.map((h, i) => feat(`h${i}`, 0, { "tree.habit": h, "tree.height_m": 6 + i }));
    const built = tree.build(habits, { recipe: "tree" }, ctxOf(lowPower));
    const layer = built.object as THREE.LOD;
    for (const x of [-5, 50, 100, 130, 200, 400, 900, 5000]) {
      const c = new THREE.PerspectiveCamera();
      c.position.set(x, 1.6, 0);
      c.updateMatrixWorld(true);
      layer.update(c);
      const drawn = built.pickables.map((p) => p.mesh as THREE.InstancedMesh).filter((m) => m.visible);
      expect(drawn.length).toBeGreaterThan(0);
      const sheet = crownTexture(lowPower);
      for (const m of drawn) {
        const mat = m.material as THREE.MeshLambertMaterial;
        const picture = (mat.map?.image as { data: unknown } | undefined)?.data === sheet.image.data;
        const near = Math.abs(x) <= 45;
        // Every drawn mesh is the near skeleton (up close) or the crown picture; never a crown of some other shape.
        if (picture) expect(triangleCount(m.geometry)).toBe(4);
        else expect({ x, near }).toEqual({ x, near: true });
        if (!near) expect(picture).toBe(true);
      }
    }
  }
});

test("a tree with tree.in_leaf false draws as a bare trunk at every distance, never a leafy crown that disappears as you walk up", () => {
  const built = tree.build(
    [feat("b", 0, { "tree.habit": "round", "tree.in_leaf": false })],
    { recipe: "tree" },
    ctxOf(false),
  );
  const layer = built.object as THREE.LOD;
  const sheet = crownTexture(false);
  for (const x of [60, 200, 600]) {
    const c = new THREE.PerspectiveCamera();
    c.position.set(x, 1.6, 0);
    c.updateMatrixWorld(true);
    layer.update(c);
    const drawn = built.pickables.map((p) => p.mesh as THREE.InstancedMesh).filter((m) => m.visible);
    expect(drawn.length).toBe(1);
    expect(
      ((drawn[0]!.material as THREE.MeshLambertMaterial).map?.image as { data: unknown } | undefined)?.data,
    ).not.toBe(sheet.image.data);
  }
});

test("the crown picture's viewing angle follows the camera's height, and a phone never picks a third angle", () => {
  for (const lowPower of [false, true]) {
    const built = tree.build(
      [feat("c", 0, { "tree.habit": "round", "tree.height_m": 10 })],
      { recipe: "tree" },
      ctxOf(lowPower),
    );
    const layer = built.object as THREE.LOD;
    const rowDrawn = (y: number) => {
      const c = new THREE.PerspectiveCamera();
      c.position.set(100, y, 0);
      c.updateMatrixWorld(true);
      layer.update(c);
      return built.pickables.findIndex(
        (p) => (p.mesh as THREE.InstancedMesh).visible && triangleCount(p.mesh.geometry) === 4,
      );
    };
    const low = rowDrawn(1.6);
    const high = rowDrawn(400);
    expect(high).toBeGreaterThan(low);
    const rows = new Set(
      built.pickables
        .filter((p) => triangleCount(p.mesh.geometry) === 4 && (p.mesh as THREE.InstancedMesh).count >= 0)
        .map((p) => p.mesh.geometry.getAttribute("uv").getY(0)),
    );
    expect(rows.size).toBe(anglesFor(lowPower).length);
  }
});

test("every far tree's material lights a crown picture as the near leaves and keeps its trunk out of the leaf colour", () => {
  const lib = THREE.ShaderLib.lambert.fragmentShader;
  for (const part of ["#include <normal_fragment_begin>", "#include <color_fragment>"])
    expect(lib).toContain(part);
  const compiled = (m: THREE.Material) => {
    const sh = { uniforms: {}, vertexShader: THREE.ShaderLib.lambert.vertexShader, fragmentShader: lib };
    m.onBeforeCompile(sh as never, undefined as never);
    return sh.fragmentShader;
  };
  const tex = new THREE.Texture();
  const chunk = compiled(
    chunkMaterial({
      time: tex,
      color: tex,
      facades: tex,
      crowns: { texture: tex, lowPower: false },
      shared: { seq: { value: 1 }, era: { value: 1 }, eraFrom: { value: 1 }, eraBlend: { value: 1 } },
    } as never),
  );
  // A tile's material draws walls too: only its crown pixels are lit this way.
  expect(chunk).toContain(`if (${CROWN_PIXEL}) {\n    vec3 crownUp`);
  const built = tree.build([feat("n", 0, { "tree.habit": "round" })], { recipe: "tree" }, ctxOf(false));
  const far = built.pickables
    .map((p) => p.mesh as THREE.InstancedMesh)
    .find((x) => triangleCount(x.geometry) === 4)!;
  const picture = compiled(far.material as THREE.Material);
  expect(picture).toContain("if (true) {\n    vec3 crownUp");
  for (const [sh, leaf, s] of [
    [chunk, "(tint.rgb * uCrownGrid.z)", "leaf"],
    [picture, "crownLeaf", "sampledDiffuseColor"],
  ] as const)
    expect(sh).toContain(crownColorGlsl(s, leaf));
});

test("a picture's trunk is red only, narrow, and left out of the leaves' mean shade", () => {
  const s = bakeCrownSheet(false);
  const px = CROWN_CELL_PX;
  for (const [col, kind] of CROWN_KINDS.entries()) {
    let widest = 0;
    let trunk = 0;
    for (let y = 0; y < px; y++) {
      let wide = 0;
      for (let x = 0; x < px; x++) {
        const o = (y * s.width + col * px + x) * 4;
        if (s.rgba[o + 3]! < 128 || isLeaf(s.rgba, o)) continue;
        expect([...s.rgba.subarray(o, o + 3)]).toEqual([255, 0, 0]);
        wide++;
      }
      trunk += wide;
      widest = Math.max(widest, wide);
    }
    expect({ kind, ok: trunk > 0 && widest / px < 0.06 }).toEqual({ kind, ok: true });
  }
});
