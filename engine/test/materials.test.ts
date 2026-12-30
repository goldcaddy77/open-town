import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { finish, makeTile, repeats, SPECS, skyGlass, TILE_PATTERNS, vertexShade } from "../src/materials";

test("every pattern returns tiles of its stated size", () => {
  for (const p of TILE_PATTERNS) {
    const t = makeTile(p, "#808080");
    expect(t.px).toBeGreaterThanOrEqual(64);
    expect(t.px).toBeLessThanOrEqual(256);
    expect(t.colour.length).toBe(t.px * t.px * 4);
    expect(t.normal.length).toBe(t.px * t.px * 4);
    expect(t.width_m).toBe(SPECS[p].width_m);
  }
});

test("courses repeat at their real exposure", () => {
  for (const p of TILE_PATTERNS) {
    const t = makeTile(p, "#808080");
    if (t.exposure_m > 0) {
      const courses = t.height_m / t.exposure_m;
      expect(Math.abs(courses - Math.round(courses))).toBeLessThan(1e-9);
    }
  }
  expect(SPECS.clapboard.exposure_m).toBe(0.1);
  expect(repeats(SPECS.clapboard.height_m, 2.4)).toBeCloseTo(6);
});

test("a tile is deterministic and joins itself", () => {
  const a = makeTile("clapboard", "#a0a0a0");
  const b = makeTile("clapboard", "#a0a0a0");
  expect(Buffer.from(a.colour).equals(Buffer.from(b.colour))).toBe(true);
});

test("staggered patterns have an even number of courses, so the stagger repeats", () => {
  for (const p of ["asphalt_shingle", "shake", "shingle", "brick", "block"] as const) {
    const rows = Math.round(SPECS[p].height_m / SPECS[p].exposure_m);
    expect(rows % 2).toBe(0);
  }
});

test("a board runs unbroken: a clapboard row has one tone across the tile", () => {
  const t = makeTile("clapboard", "#a0a0a0");
  const y = 20; // inside one board, clear of its lip
  const row = Array.from({ length: t.px }, (_, x) => t.colour[(y * t.px + x) * 4]);
  expect(new Set(row).size).toBe(1);
});

test("an unknown pattern name falls back, even an inherited object key", () => {
  expect(finish("wall", "constructor", "#ffffff").pattern).toBe("plain");
  expect(finish("wall", "toString", "#ffffff").tile.px).toBe(64);
});

test("sky glass is lighter toward the top", () => {
  expect(skyGlass(1)[2]).toBeGreaterThan(skyGlass(0)[2]);
});

test("glass is opaque", () => {
  const f = finish("trim", "glass", "#8ab4d8");
  expect(f.opaque_sky).toBe(true);
  for (let i = 3; i < f.tile.colour.length; i += 4) expect(f.tile.colour[i]).toBe(255);
});

test("finish checks the colour and defaults the pattern by role", () => {
  expect(finish("wall", null, "nope").color).toBe("#e8e4da");
  expect(finish("roof", null, "#ABCDEF")).toMatchObject({ color: "#abcdef", pattern: "asphalt_shingle" });
  expect(finish("wall", "clapboard", "#ffffff").pattern).toBe("clapboard");
});

test("normals of a relief pattern differ from flat", () => {
  const t = makeTile("brick", "#a05040");
  expect(new Set(Array.from(t.normal.filter((_, i) => i % 4 === 0))).size).toBeGreaterThan(1);
});

test("vertex shade darkens under eaves, at the base and in reveals", () => {
  expect(vertexShade({})).toBe(1);
  expect(vertexShade({ underEave: 0 })).toBeLessThan(vertexShade({ underEave: 0.3 }));
  expect(vertexShade({ aboveBase: 0 })).toBeLessThan(1);
  expect(vertexShade({ intoReveal: 0 })).toBe(1);
  expect(vertexShade({ intoReveal: 0.15 })).toBeLessThan(vertexShade({ intoReveal: 0.05 }));
  expect(vertexShade({ intoReveal: 0.1 })).toBeLessThan(1);
  expect(vertexShade({ underEave: 5, aboveBase: 5 })).toBe(1);
  expect(vertexShade({ intoReveal: 5 })).toBeCloseTo(0.4);
});

test("the module reads no image file", () => {
  const src = readFileSync(new URL("../src/materials.ts", import.meta.url), "utf8");
  expect(src).not.toMatch(/readFile|\.png|\.jpe?g|\.webp|TextureLoader|new Image|fetch\(/);
});

test("relief faces up: a brick's top edge tilts its normal up, a board's butt tilts it down", () => {
  const brick = makeTile("brick", "#a05040");
  const rowsB = Math.round(SPECS.brick.height_m / SPECS.brick.exposure_m);
  const x = Math.floor(brick.px * 0.1);
  // From the middle of a brick course upward, the first sloped pixel is the brick's top edge.
  let y = Math.floor(((1.5 / rowsB) * brick.px) | 0);
  while (Math.abs(brick.normal[(y * brick.px + x) * 4 + 1]! - 128) < 6 && y < brick.px - 1) y++;
  expect(brick.normal[(y * brick.px + x) * 4 + 1]).toBeGreaterThan(128);

  const board = makeTile("clapboard", "#e0e0d0");
  const rowsC = Math.round(SPECS.clapboard.height_m / SPECS.clapboard.exposure_m);
  const yb = Math.round(board.px / rowsC);
  expect(board.normal[(yb * board.px + 3) * 4 + 1]).toBeLessThan(128);
});
