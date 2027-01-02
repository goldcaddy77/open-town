// The crown sheet: one small picture of a leafy tree for each crown kind at each viewing angle, baked here from a
// seeded pile of leaf clumps (no image file is carried). Middle and far trees, the background's trees and the
// streamed squares' trees are all two crossed pictures of it, so a tree seen past the near ones is leafy at any distance
// and costs 4 triangles. The approach (a sheet of crown pictures read by kind and viewing angle, drawn on crossed
// quads) follows Open Cambridge's distant trees, MIT License; see NOTICE.md.
import type { TreeHabit } from "@opentown/contracts";
import * as THREE from "three";
import { rng } from "./tree-habits";
import { leafMask } from "./tree-near";

/** The crown kinds the sheet holds, left to right. */
export const CROWN_KINDS = ["broad", "tall", "conifer", "drooping"] as const;
export type CrownKind = (typeof CROWN_KINDS)[number];

/** The viewing angles above the horizon, degrees, lowest first. A phone carries only the first `LOW_POWER_ANGLES`. */
export const CROWN_ANGLES_DEG = [8, 25, 45, 65] as const;
export const LOW_POWER_ANGLES = 2;
/** Pixels across and up of one picture. */
export const CROWN_CELL_PX = 64;
/** The share of a picture's height a kind leaves bare trunk under its crown. */
export const CROWN_BASE: Record<CrownKind, number> = { broad: 0.3, tall: 0.15, conifer: 0.1, drooping: 0.18 };
/** Clump counts: the leaf pile of a picture. */
const CLUMPS = 150;

/** The crown kind a habit is drawn as. */
export const KIND_OF_HABIT: Record<TreeHabit, CrownKind> = {
  round: "broad",
  oval: "broad",
  vase: "broad",
  spreading: "broad",
  ornamental: "broad",
  columnar: "tall",
  pyramidal: "tall",
  conifer: "conifer",
  weeping: "drooping",
  multi_stem: "drooping",
};

export const crownKindOf = (habit: TreeHabit): CrownKind => KIND_OF_HABIT[habit];

/** The angles a device carries. */
export const anglesFor = (lowPower: boolean): readonly number[] =>
  lowPower ? CROWN_ANGLES_DEG.slice(0, LOW_POWER_ANGLES) : CROWN_ANGLES_DEG;

/** Size of the sheet in pixels. */
export function sheetSize(lowPower: boolean): { width: number; height: number } {
  return { width: CROWN_KINDS.length * CROWN_CELL_PX, height: anglesFor(lowPower).length * CROWN_CELL_PX };
}

/** Bytes of picture memory the sheet takes with its mips (a third more than the base). */
export const sheetBytes = (lowPower: boolean): number => {
  const { width, height } = sheetSize(lowPower);
  return Math.ceil((width * height * 4 * 4) / 3);
};

/** The row nearest a viewing angle (degrees above the horizon; below it counts as level). */
export function angleRow(elevationDeg: number, lowPower: boolean): number {
  const a = anglesFor(lowPower);
  let best = 0;
  for (let i = 1; i < a.length; i++)
    if (Math.abs(a[i]! - elevationDeg) < Math.abs(a[best]! - elevationDeg)) best = i;
  return best;
}

/** Radius (0 to 0.5 of the width) of a kind's crown at a height `t` (0 bottom of the crown, 1 the top). */
function radiusAt(kind: CrownKind, t: number): number {
  switch (kind) {
    case "tall":
      return 0.44 * Math.sin(Math.PI * Math.min(1, 0.15 + t * 0.85)) ** 0.7 + 0.03;
    case "conifer":
      return 0.46 * (1 - t) ** 0.95 + 0.03;
    case "drooping":
      return 0.44 * Math.sin(Math.PI * (0.1 + t * 0.7)) ** 0.6 + 0.04;
    default:
      return 0.5 * Math.sin(Math.PI * (0.08 + t * 0.84)) ** 0.55;
  }
}

/** The pixel at byte `o` is a leaf: opaque and grey (a trunk pixel is red only). */
export const isLeaf = (img: Uint8Array, o: number): boolean => img[o + 3]! >= 128 && img[o + 1]! > 0;

interface Clump {
  x: number;
  y: number;
  z: number;
  r: number;
  t: number;
}

function clumpsOf(kind: CrownKind): Clump[] {
  const rand = rng(1009 + CROWN_KINDS.indexOf(kind) * 7919);
  const base = CROWN_BASE[kind];
  const out: Clump[] = [];
  for (let i = 0; i < CLUMPS; i++) {
    const t = rand();
    const rad = radiusAt(kind, t) * Math.sqrt(rand()) * 0.9;
    const a = rand() * Math.PI * 2;
    const size = kind === "conifer" ? 0.05 + rand() * 0.035 : 0.06 + rand() * 0.05;
    out.push({
      x: Math.cos(a) * rad,
      z: Math.sin(a) * rad,
      y: base + t * (1 - base) * 0.96,
      r: size,
      t,
    });
  }
  return out;
}

/** Light from up, a little from one side and the front. */
const LIGHT = [0.3, 0.7, -0.64] as const;

/** One picture's opaque pixels as shade 0..255 in `img` (RGBA, rows from the bottom), drawn into the cell at (ox, oy). */
function paintCell(
  img: Uint8Array,
  width: number,
  ox: number,
  oy: number,
  kind: CrownKind,
  elevationDeg: number,
): number {
  const e = (elevationDeg * Math.PI) / 180;
  const [ce, se] = [Math.cos(e), Math.sin(e)];
  const fit = 1 / (ce + se);
  const px = CROWN_CELL_PX;
  const put = (x: number, y: number, shade: number) => {
    if (x < 0 || y < 0 || x >= px || y >= px) return;
    const o = ((oy + y) * width + ox + x) * 4;
    const v = Math.max(0, Math.min(255, Math.round(shade * 255)));
    img[o] = img[o + 1] = img[o + 2] = v;
    img[o + 3] = 255;
  };
  const screen = (x: number, y: number, z: number): [number, number] => [
    (0.5 + x * fit) * px,
    (y * ce + (z + 0.5) * se) * fit * px,
  ];
  // The bare trunk: a narrow column from the ground to the middle of the crown.
  const base = CROWN_BASE[kind];
  const trunkTop = (base + (1 - base) * 0.35) * ce * fit * px;
  const half = Math.max(1, Math.round(px * 0.0125));
  const mid = Math.round(px / 2);
  for (let y = 0; y < trunkTop; y++)
    for (let x = mid - half; x < mid + half; x++) {
      put(x, y, 1);
      // Only red: the shader reads red less green as trunk, and draws it in the bark's colour.
      const o = ((oy + y) * width + ox + x) * 4;
      img[o + 1] = img[o + 2] = 0;
    }
  // Far clumps first, so near ones cover them.
  const list = clumpsOf(kind).sort((a, b) => b.z - a.z);
  const rand = rng(77 + Math.round(elevationDeg));
  for (const [ci, c] of list.entries()) {
    const [sx, sy] = screen(c.x, c.y, c.z);
    const rad = c.r * fit * px;
    const wobble = Array.from({ length: 8 }, () => 0.65 + rand() * 0.6);
    const lo = Math.floor(sy - rad * 1.3);
    const hi = Math.ceil(sy + rad * 1.3);
    for (let y = lo; y <= hi; y++)
      for (let x = Math.floor(sx - rad * 1.3); x <= Math.ceil(sx + rad * 1.3); x++) {
        const dx = (x + 0.5 - sx) / rad;
        const dy = (y + 0.5 - sy) / rad;
        const d = Math.hypot(dx, dy);
        const ang = Math.atan2(dy, dx);
        const edge = wobble[Math.floor(((ang + Math.PI) / (Math.PI * 2)) * 8) % 8]!;
        if (d > edge) continue;
        // Leaves thin out toward a clump's rim: sky shows through the outer part, so the outline is ragged.
        const hole =
          (Math.imul((x + 31) * 73856093, 1) ^
            Math.imul((y + 17) * 19349663, 1) ^
            Math.imul(ci + 1, 83492791)) &
          255;
        if (d > 0.62 && hole > 255 * (1.15 - d)) continue;
        const nz = Math.sqrt(Math.max(0, 1 - Math.min(1, d * d)));
        const lit = Math.max(0, dx * LIGHT[0] + dy * LIGHT[1] + nz * LIGHT[2] * -1);
        const grain = 0.94 + ((Math.imul(x * 73856093, 1) ^ Math.imul(y * 19349663, 1)) & 15) / 16 / 8;
        put(x, y, (0.48 + 0.42 * lit) * (0.72 + 0.28 * c.t) * grain);
      }
  }
  return meanShadeOf(img, width, ox, oy);
}

/** The mean shade (0 to 1) of the leaf pixels (opaque, not trunk) of the cell at (ox, oy). */
function meanShadeOf(img: Uint8Array, width: number, ox: number, oy: number): number {
  const px = CROWN_CELL_PX;
  let sum = 0;
  let n = 0;
  for (let y = 0; y < px; y++)
    for (let x = 0; x < px; x++) {
      const o = ((oy + y) * width + ox + x) * 4;
      if (isLeaf(img, o)) {
        sum += img[o]! / 255;
        n++;
      }
    }
  return n ? sum / n : 0;
}

/**
 * Stretches the opaque part of a cell to fill the whole cell, so the crown spans the full width and reaches the top:
 * every consumer scales the picture to the tree's recorded spread and height, and a crown that left margins would be drawn
 * too small at every level but the near one.
 */
function fitCellToCrown(img: Uint8Array, width: number, ox: number, oy: number): void {
  const px = CROWN_CELL_PX;
  let x0 = px;
  let x1 = -1;
  let y0 = px;
  let y1 = -1;
  for (let y = 0; y < px; y++)
    for (let x = 0; x < px; x++)
      if (img[((oy + y) * width + ox + x) * 4 + 3]! >= 128) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
  if (x1 < 0) return;
  const src = new Uint8Array(px * px * 4);
  for (let y = 0; y < px; y++)
    for (let x = 0; x < px; x++) {
      const o = ((oy + y) * width + ox + x) * 4;
      src.set(img.subarray(o, o + 4), (y * px + x) * 4);
    }
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  for (let y = 0; y < px; y++)
    for (let x = 0; x < px; x++) {
      const sx = Math.min(x1, x0 + Math.floor(((x + 0.5) / px) * w));
      const sy = Math.min(y1, y0 + Math.floor(((y + 0.5) / px) * h));
      const o = ((oy + y) * width + ox + x) * 4;
      img.set(src.subarray((sy * px + sx) * 4, (sy * px + sx) * 4 + 4), o);
    }
}

/** One 8-bit sRGB value as linear light, 0 to 1: the near leaf cards are read as sRGB, the crown sheet raw. */
const linearOf = (byte: number): number => {
  const c = byte / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** The mean shade of the near leaf cards' opaque pixels in linear light, 0 to 1: a far tree is drawn to the same mean colour. */
export function nearLeafShade(): number {
  const data = leafMask().image.data as Uint8Array;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += 4)
    if (data[i + 3]! >= 128) {
      sum += linearOf(data[i]!);
      n++;
    }
  return n ? sum / n : 1;
}

/** The mean shade every picture is brought to, so one gain balances them all with the near leaf cards. */
const PICTURE_MEAN_SHADE = 0.7;

/** Scales one picture's opaque pixels so their mean shade is `PICTURE_MEAN_SHADE` (a pixel that would pass white stays white). */
function balanceCell(img: Uint8Array, width: number, ox: number, oy: number, mean: number): void {
  if (mean <= 0) return;
  const k = PICTURE_MEAN_SHADE / mean;
  for (let y = 0; y < CROWN_CELL_PX; y++)
    for (let x = 0; x < CROWN_CELL_PX; x++) {
      const o = ((oy + y) * width + ox + x) * 4;
      if (img[o + 3]! < 128) {
        // An empty pixel takes the picture's mean shade (alpha stays as it is), so the mips do not average black into the leaves.
        img[o] = img[o + 1] = img[o + 2] = Math.round(PICTURE_MEAN_SHADE * 255);
        continue;
      }
      if (!isLeaf(img, o)) continue;
      img[o] = img[o + 1] = img[o + 2] = Math.min(255, Math.round(img[o]! * k));
    }
}

export interface CrownSheet {
  width: number;
  height: number;
  /** RGBA, rows from the bottom (texture row 0). */
  rgba: Uint8Array;
  /** What colour is multiplied by so the sheet's mean shade over its opaque pixels is the near leaf cards' (`nearLeafShade`): a far tree then has a near tree's mean colour. */
  gain: number;
  /** The mean of the opaque pixels' shade, 0 to 1, before the gain. */
  meanShade: number;
}

const bakes = new Map<boolean, CrownSheet>();

/** The sheet, baked once for each device class. */
export function bakeCrownSheet(lowPower: boolean): CrownSheet {
  const hit = bakes.get(lowPower);
  if (hit) return hit;
  const { width, height } = sheetSize(lowPower);
  const rgba = new Uint8Array(width * height * 4);
  const angles = anglesFor(lowPower);
  for (let row = 0; row < angles.length; row++)
    for (let col = 0; col < CROWN_KINDS.length; col++) {
      const [ox, oy] = [col * CROWN_CELL_PX, row * CROWN_CELL_PX];
      paintCell(rgba, width, ox, oy, CROWN_KINDS[col]!, angles[row]!);
      fitCellToCrown(rgba, width, ox, oy);
      balanceCell(rgba, width, ox, oy, meanShadeOf(rgba, width, ox, oy));
    }
  let sum = 0;
  let n = 0;
  for (let i = 0; i < rgba.length; i += 4)
    if (isLeaf(rgba, i)) {
      sum += rgba[i]! / 255;
      n++;
    }
  const meanShade = n ? sum / n : 1;
  const sheet = { width, height, rgba, gain: nearLeafShade() / meanShade, meanShade };
  bakes.set(lowPower, sheet);
  return sheet;
}

const textures = new Map<boolean, THREE.DataTexture>();

/**
 * The sheet as a texture: read raw (no colour transform), mipmapped, alpha read by `alphaTest`. One texture for each
 * device class, shared by the tree recipe, the backdrop and every chunk material, so a street built again uploads nothing
 * and nothing owns it to dispose of.
 */
export function crownTexture(lowPower: boolean): THREE.DataTexture {
  const hit = textures.get(lowPower);
  if (hit) return hit;
  const s = bakeCrownSheet(lowPower);
  const t = new THREE.DataTexture(s.rgba, s.width, s.height, THREE.RGBAFormat);
  t.colorSpace = THREE.NoColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  textures.set(lowPower, t);
  return t;
}

/** The corners of a picture in the sheet: left, bottom, right, top, each 0 to 1. */
export function crownCell(kind: CrownKind, row: number, lowPower: boolean): [number, number, number, number] {
  const rows = anglesFor(lowPower).length;
  const k = CROWN_KINDS.indexOf(kind);
  const inset = 0.5 / CROWN_CELL_PX;
  return [
    (k + inset) / CROWN_KINDS.length,
    (row + inset) / rows,
    (k + 1 - inset) / CROWN_KINDS.length,
    (row + 1 - inset) / rows,
  ];
}

/**
 * Two crossed upright pictures of a tree: one unit across, one up, on the ground at the origin. Scaled by
 * (spread, height, spread) it stands the tree's size. 4 triangles. The uv is that of the picture in the sheet.
 */
export function crownCards(kind: CrownKind, row: number, lowPower: boolean): THREE.BufferGeometry {
  const [u0, v0, u1, v1] = crownCell(kind, row, lowPower);
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const nrm: number[] = [];
  for (let k = 0; k < 2; k++) {
    const [ax, az] = k === 0 ? [1, 0] : [0, 1];
    const o = k * 4;
    for (const [s, y, u, v] of [
      [-0.5, 0, u0, v0],
      [0.5, 0, u1, v0],
      [0.5, 1, u1, v1],
      [-0.5, 1, u0, v1],
    ] as const) {
      pos.push(s * ax, y, s * az);
      uv.push(u, v);
      nrm.push(0, 1, 0);
    }
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  // Lit from above as a leafy mass, so a card is not darker edge-on to the sun than face-on.
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  g.setIndex(idx);
  return g;
}

/** The mean shade of a crown kind's opaque pixels at a row, with the gain applied: `nearLeafShade()` when the sheet is balanced. */
export function meanCrownShade(kind: CrownKind, row: number, lowPower: boolean): number {
  const s = bakeCrownSheet(lowPower);
  const k = CROWN_KINDS.indexOf(kind);
  let sum = 0;
  let n = 0;
  for (let y = 0; y < CROWN_CELL_PX; y++)
    for (let x = 0; x < CROWN_CELL_PX; x++) {
      const o = ((row * CROWN_CELL_PX + y) * s.width + k * CROWN_CELL_PX + x) * 4;
      if (isLeaf(s.rgba, o)) {
        sum += s.rgba[o]! / 255;
        n++;
      }
    }
  return n ? (sum / n) * s.gain : 0;
}
