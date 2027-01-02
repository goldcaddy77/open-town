// The pictures behind the trees: the crown sheet Open Cambridge's bake script made (read without a canvas, its two
// low rows kept), the leaf sheet their painter draws, the memory both take on a phone, and the shader patch that
// draws a card as a crown.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { cellBox, columns } from "../../viewer/leaf-shapes.mjs";
import {
  CROWN_CELL_PX,
  CROWN_FORMS,
  CROWN_KEPT,
  CROWN_SHEET,
  CrownSheet,
  decodeCrownSheet,
  flipRows,
  keepLowRows,
  leafSheetSize,
  paintLeafSheet,
  phoneSheetBytes,
  pictureBytes,
  usedLeafCells,
} from "../src/recipes/crown-sheet";
import { drawAsCrownViews } from "../src/render/crown-views";

const sheetFile = () =>
  new Uint8Array(readFileSync(new URL("../../walk/summer-crowns.png", import.meta.url)));

test("the crown sheet made by the bake script reads as 8 views, 4 heights and 6 forms, and keeps the two low heights", async () => {
  const sheet = await decodeCrownSheet(sheetFile());
  expect([sheet.width, sheet.height]).toEqual([CROWN_SHEET.width, CROWN_SHEET.rows * CROWN_CELL_PX]);
  const kept = keepLowRows(sheet);
  expect(kept.length).toBe(CROWN_KEPT.width * CROWN_KEPT.height * 4);
  // Form f, height h of the result is form f, height h of the sheet; the two upper heights are gone.
  const band = CROWN_KEPT.width * CROWN_CELL_PX * 4;
  for (const [f, h] of [
    [0, 0],
    [2, 1],
    [5, 1],
  ] as const) {
    const from = sheet.rgba.subarray((f * 4 + h) * band, (f * 4 + h + 1) * band);
    expect(kept.subarray((f * 2 + h) * band, (f * 2 + h + 1) * band)).toEqual(from);
  }
  // Each form's low view has leaf in it: some texels are opaque, some clear.
  for (let f = 0; f < CROWN_FORMS.length; f++) {
    const alpha = Array.from({ length: band / 4 }, (_, i) => kept[f * 2 * band + i * 4 + 3]!);
    expect(alpha.some((a) => a === 255) && alpha.some((a) => a === 0)).toBe(true);
  }
});

test("a picture that is not the bake's kind is refused, not drawn", async () => {
  const png = sheetFile().slice();
  png[25] = 6; // colour type: truecolour with alpha, not a palette
  await expect(decodeCrownSheet(png)).rejects.toThrow(RangeError);
  expect(() => keepLowRows({ width: 10, height: 10, rgba: new Uint8Array(400) })).toThrow(RangeError);
});

test("both sheets on a phone take 4 MB or less of picture memory", () => {
  expect(CROWN_KEPT.height).toBe(CROWN_SHEET.rows * CROWN_CELL_PX * 0.5);
  expect(pictureBytes(CROWN_KEPT.width, CROWN_KEPT.height)).toBeLessThan(3.4 * 1024 * 1024);
  expect(phoneSheetBytes()).toBeLessThanOrEqual(4 * 1024 * 1024);
  // A desktop paints its leaf sheet four times as wide, and is not held to the phone's number.
  expect(leafSheetSize(false).width).toBe(4 * leafSheetSize(true).width);
});

test("the leaf sheet paints every cell the six forms use, once, in its place on the sheet", () => {
  const calls: { name: string; args: unknown[] }[] = [];
  const g = new Proxy({} as Record<string, unknown>, {
    get:
      (_, name: string) =>
      (...args: unknown[]) =>
        void calls.push({ name, args }),
    set: () => true,
  });
  const px = 64;
  const wanted = usedLeafCells();
  paintLeafSheet(g as never, px, wanted, columns * columns);
  const moves = calls.filter((c) => c.name === "translate").map((c) => c.args);
  expect(moves.length).toBe(wanted.length);
  wanted.forEach((cell, i) => {
    const [x, y] = cellBox(cell) as [number, number];
    expect(moves[i]).toEqual([x * px, y * px]);
  });
  // Every cell is painted with leaves: each draws paths, and is restored after.
  expect(calls.filter((c) => c.name === "save").length).toBe(wanted.length);
  expect(calls.filter((c) => c.name === "restore").length).toBe(wanted.length);
  expect(calls.filter((c) => c.name === "fill").length).toBeGreaterThan(wanted.length * 10);
  // The whole of a phone's sheet is its 4 x 5 cells of 64 px.
  expect(leafSheetSize(true)).toEqual({ width: 256, height: 320 });
});

test("a failed fetch leaves the stand-in, and a good one hands the picture to every shader", async () => {
  const sheet = new CrownSheet();
  const stand = sheet.texture;
  expect(await sheet.load(async () => Promise.reject(new Error("offline")))).toBe(false);
  expect(await sheet.load(async () => new Uint8Array([1, 2, 3]))).toBe(false);
  expect(sheet.texture).toBe(stand);
  expect(sheet.loaded).toBe(false);
  // Every shader reads the one uniform, and a redraw is asked for when the picture lands.
  const shader = { uniforms: { crownAtlas: sheet.uniform } };
  let redraws = 0;
  sheet.onArrive(() => redraws++);
  expect(await sheet.load(async () => sheetFile())).toBe(true);
  expect(redraws).toBe(1);
  expect(sheet.loaded).toBe(true);
  expect(shader.uniforms.crownAtlas.value).toBe(sheet.texture);
  expect(sheet.texture).not.toBe(stand);
  expect((sheet.texture.image as { width: number; height: number }).height).toBe(CROWN_KEPT.height);
});

test("a proof render can wait for the crown sheet: it settles when a delayed file arrives, and when it fails", async () => {
  const none = new CrownSheet();
  // No file asked for: nothing to wait on.
  await none.whenSettled();
  const late = new CrownSheet();
  let release: (b: Uint8Array) => void = () => {};
  const loading = late.load(() => new Promise<Uint8Array>((r) => (release = r)));
  let settled = false;
  void late.whenSettled().then(() => (settled = true));
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(late.loaded).toBe(false);
  release(sheetFile());
  await late.whenSettled();
  expect(await loading).toBe(true);
  // Settled means the picture is in, never the stand-in.
  expect(late.loaded).toBe(true);
  const failed = new CrownSheet();
  void failed.load(async () => Promise.reject(new Error("offline")));
  await failed.whenSettled();
  expect(failed.loaded).toBe(false);
});

test("the crown shader patch lands in three's own lambert shader, every line of it", () => {
  const material = new THREE.MeshLambertMaterial({
    vertexColors: true,
    map: new THREE.DataTexture(new Uint8Array(4), 1, 1),
  });
  drawAsCrownViews(material, new CrownSheet());
  const shader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: THREE.ShaderLib.lambert.vertexShader,
    fragmentShader: THREE.ShaderLib.lambert.fragmentShader,
  };
  material.onBeforeCompile(shader as never, {} as never);
  // Each of Open Cambridge's replacements found its place: the text it adds is there.
  for (const marker of [
    "vCrownView = vec4(",
    "transformed = rightAxis",
    "if (vCrownView.w<=0.)",
    "attribute float crownRoot",
  ])
    expect(shader.vertexShader).toContain(marker);
  for (const marker of ["sampleCanopy", "discard;", "normal *= faceDirection"])
    expect(shader.fragmentShader).toContain(marker);
  // The trunk is brown, not the tree's leaf colour, and the two low rows are what the shader reads.
  expect(shader.vertexShader).toContain("if (wood) { vColor.rgb = vec3(");
  expect(shader.fragmentShader).toContain("vec2(8.,12.)");
  expect(Object.keys(shader.uniforms)).toEqual(expect.arrayContaining(["crownAtlas", "eye", "reach"]));
});

// The shader's page formula (`sampleCanopy` in `viewer/distant-trees.mjs`) is written for a picture loaded by
// `TextureLoader`, whose first file row is the top. Here the texture is a data texture, whose first row is v = 0.
const CROWN_ROWS = 2 * CROWN_FORMS.length;
/** The data row the shader reads for kind `form` at height step `h` (0 or 1), at `up` (0 bottom of the cell, 1 top). */
const shaderRow = (form: number, h: number, up: number): number => {
  const page = 11 - 2 * form - Math.min(1, h);
  const v = (page + 0.02 + 0.96 * up) / CROWN_ROWS;
  return Math.floor(v * CROWN_KEPT.height);
};
const uploaded = async () => {
  const sheet = new CrownSheet();
  await sheet.load(async () => sheetFile());
  const image = sheet.texture.image as { data: Uint8Array };
  return image.data;
};

test("the shader reads each kind's own crown and height from the uploaded sheet, upright", async () => {
  const data = await uploaded();
  const kept = keepLowRows(await decodeCrownSheet(sheetFile()));
  expect(data).toEqual(flipRows(kept, CROWN_KEPT.width, CROWN_KEPT.height));
  for (let form = 0; form < CROWN_FORMS.length; form++)
    for (const h of [0, 1])
      for (const up of [0.1, 0.5, 0.9]) {
        const row = shaderRow(form, h, up);
        // The kept picture's row that the shader's row is the mirror of: the cell of form `form`, height `h`, and
        // the same place in it counted from the top.
        const file = CROWN_KEPT.height - 1 - row;
        expect(Math.floor(file / CROWN_CELL_PX)).toBe(2 * form + h);
        expect(
          Math.abs((file % CROWN_CELL_PX) - (1 - (0.02 + 0.96 * up)) * CROWN_CELL_PX),
        ).toBeLessThanOrEqual(1);
      }
});

test("a conifer's card stands on its base: wide low, narrow high", async () => {
  const data = await uploaded();
  const covered = (form: number, up: number) => {
    let n = 0;
    const row = shaderRow(form, 0, up);
    for (let x = 0; x < CROWN_KEPT.width; x += 1)
      n += data[(row * CROWN_KEPT.width + x) * 4 + 3]! > 128 ? 1 : 0;
    return n;
  };
  const conifer = CROWN_FORMS.indexOf("Conifer");
  const low = [0.1, 0.2, 0.3].reduce((s, u) => s + covered(conifer, u), 0);
  const high = [0.7, 0.8, 0.9].reduce((s, u) => s + covered(conifer, u), 0);
  expect(low).toBeGreaterThan(1.5 * high);
});
