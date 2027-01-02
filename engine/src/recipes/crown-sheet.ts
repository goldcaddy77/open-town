// The pictures behind a tree's leaves, from Open Cambridge's tree code carried under `viewer/`
// (MIT; see NOTICE.md). Two sheets:
//  - the leaf sheet: sprays of leaves and the group cards, painted by `leaf-sheet.mjs` on a canvas, used by the near tree;
//  - the crown sheet: each crown seen from eight sides and two heights, made by `viewer/bake-crowns.mjs` from the
//    same branching model as the near tree, used by every tree past the near ones.
// Both are judged by memory: see `phoneSheetBytes`.
import type { TreeHabit } from "@opentown/contracts";
import * as THREE from "three";
import { distantTrees } from "../../../viewer/distant-trees.mjs";
import { cellBox, cells, columns, groupCells, leafKind, rows } from "../../../viewer/leaf-shapes.mjs";
import { leafGroup, leafSpray } from "../../../viewer/leaf-sheet.mjs";

/** The six crowns the sheet holds, in the order `viewer/bake-crowns.mjs` draws them (and its growth seeds). */
export const CROWN_FORMS = ["Acer", "Ulmus", "Quercus", "Conifer", "Gleditsia", "Prunus"] as const;
export type CrownForm = (typeof CROWN_FORMS)[number];
/** The growth seed of the form at `index`: the bake's `3277 + kind * 873`, which a test reads from the script. */
export const crownSeed = (index: number): number => 3277 + index * 873;
/** The size the bake grows every crown at (its `tree()`), so the near tree is the same tree in the same units. */
export const BAKE_SIZE = { height: 44, base: 12, spreadLow: 14, spreadRange: 3, dbh: 18 } as const;
/** The radius the baked crowns reach with their leaves on, in the bake's own units: the near model is one across at twice this. */
export const BAKE_REACH = 18.5;
/** The sheet draws a crown 16 of those units from its middle to its side of the card's unit: this many sheet units to the crown's reach. */
export const SHEET_UNIT_PER_RADIUS = 16 / BAKE_REACH;

/** Our habits, each grown as the form whose picture stands in for it far off. */
const FORM_OF: Record<TreeHabit, CrownForm> = {
  round: "Acer",
  oval: "Acer",
  vase: "Ulmus",
  columnar: "Prunus",
  pyramidal: "Conifer",
  weeping: "Gleditsia",
  spreading: "Quercus",
  conifer: "Conifer",
  multi_stem: "Gleditsia",
  ornamental: "Prunus",
};
/** A name each form's leaf and hang are picked by (`leafKind`, `leafHang`): only the genus matters. */
export const LEAF_NAME: Record<CrownForm, string> = {
  Acer: "Acer rubrum",
  Ulmus: "Ulmus americana",
  Quercus: "Quercus rubra",
  Conifer: "Picea abies",
  Gleditsia: "Gleditsia triacanthos",
  Prunus: "Prunus serotina",
};

/** The leaf a form carries, as `leaf-shapes.mjs` names it. */
export const leafKindOf = (form: CrownForm): string =>
  leafKind(LEAF_NAME[form], form === "Conifer") as string;
export const formOf = (habit: TreeHabit): CrownForm => FORM_OF[habit];
export const formIndex = (habit: TreeHabit): number => CROWN_FORMS.indexOf(FORM_OF[habit]);

// ---- the leaf sheet -------------------------------------------------------------------------------------------

/** Pixels across one full cell: a phone paints its sheet a quarter as wide as a desktop does. */
export const LEAF_CELL_PX = { desktop: 256, phone: 64 } as const;

/** Every cell the six forms draw: their sprays (near) and their groups (the core of a crown). */
export function usedLeafCells(): number[] {
  const used = new Set<number>();
  for (const form of CROWN_FORMS) {
    const kind = leafKindOf(form);
    for (const c of (cells as Record<string, number[]>)[kind]!) used.add(c);
    for (const c of groupCells(kind) as number[]) used.add(c);
  }
  return [...used].sort((a, b) => a - b);
}

export function leafSheetSize(lowPower: boolean): { width: number; height: number } {
  const px = lowPower ? LEAF_CELL_PX.phone : LEAF_CELL_PX.desktop;
  return { width: columns * px, height: rows * px };
}

/** A drawing surface the painter can use: the one method set `leaf-sheet.mjs` calls. */
export type Paint = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Paints each wanted cell of the sheet with Open Cambridge's painter, scaled from its 512-pixel cell. */
export function paintLeafSheet(g: Paint, cellPx: number, wanted: readonly number[], spraysIn: number): void {
  for (const cell of wanted) {
    const [x, y, w] = cellBox(cell) as [number, number, number];
    g.save();
    g.translate(x * cellPx, y * cellPx);
    g.scale((w * cellPx) / 512, (w * cellPx) / 512);
    if (cell < spraysIn) leafSpray(g, cell);
    else leafGroup(g, cell);
    g.restore();
  }
}

function makeCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas | null {
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    return c;
  }
  return typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(width, height) : null;
}

/** The painted leaf sheet, or null where nothing can paint (a server, a test). */
export function leafSheetTexture(lowPower: boolean): THREE.Texture | null {
  const { width, height } = leafSheetSize(lowPower);
  const canvas = makeCanvas(width, height);
  // Painted on the processor, never on the card: the card and the processor round a leaf edge differently, and which one
  // the browser picked moved a few pixels of a near tree between two renders of the same view.
  const g = canvas?.getContext("2d", { willReadFrequently: true }) as Paint | null | undefined;
  if (!canvas || !g) return null;
  paintLeafSheet(g, width / columns, usedLeafCells(), sprayCellCount());
  const t = new THREE.CanvasTexture(canvas as HTMLCanvasElement);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 1;
  t.userData.shared = true;
  return t;
}
const sprayCellCount = (): number => columns * columns;

// ---- the crown sheet ------------------------------------------------------------------------------------------

/** The bake's whole sheet: 8 views across, 4 heights for each of the 6 forms, 80 pixels a cell. */
export const CROWN_CELL_PX = 80;
export const CROWN_SHEET = { width: 8 * CROWN_CELL_PX, rows: 4 * CROWN_FORMS.length } as const;
/** A far tree is seen from low down: the sheet keeps the two low heights (0 and 30 degrees) of each form. */
export const CROWN_KEPT = {
  width: 8 * CROWN_CELL_PX,
  height: 2 * CROWN_FORMS.length * CROWN_CELL_PX,
} as const;

/** Bytes of a picture of this size on the card, with its mips. */
export const pictureBytes = (width: number, height: number): number =>
  Math.round((width * height * 4 * 4) / 3);

/** The stand-in spray picture every far-tree material also holds (`viewer/distant-trees.mjs`), in pixels a side. */
export const STAND_IN_PX = 128;

/** What the two sheets and the stand-in picture hold on a phone, for the memory test. */
export function phoneSheetBytes(): number {
  const leaf = leafSheetSize(true);
  return (
    pictureBytes(leaf.width, leaf.height) +
    pictureBytes(CROWN_KEPT.width, CROWN_KEPT.height) +
    pictureBytes(STAND_IN_PX, STAND_IN_PX)
  );
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const be32 = (b: Uint8Array, i: number): number =>
  ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;

/**
 * Reads the palette PNG `viewer/bake-crowns.mjs` writes (eight bits, a palette, a transparency list, rows stored
 * unfiltered) into RGBA, without a canvas: a canvas would premultiply the clear border, whose tint keeps the mips
 * from going dark. Throws on any other kind of picture.
 */
export async function decodeCrownSheet(
  png: Uint8Array,
): Promise<{ width: number; height: number; rgba: Uint8Array<ArrayBuffer> }> {
  let at = 8;
  let width = 0;
  let height = 0;
  const idat: Uint8Array[] = [];
  let palette: Uint8Array = new Uint8Array(0);
  let alpha: Uint8Array = new Uint8Array(0);
  while (at + 8 <= png.length) {
    const n = be32(png, at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const body = png.subarray(at + 8, at + 8 + n);
    if (type === "IHDR") {
      width = be32(body, 0);
      height = be32(body, 4);
      if (body[8] !== 8 || body[9] !== 3 || body[12] !== 0)
        throw new RangeError("not the crown sheet's kind of picture");
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") alpha = body;
    else if (type === "IDAT") idat.push(body);
    at += 12 + n;
  }
  const joined = new Uint8Array(idat.reduce((s, c) => s + c.length, 0));
  let fill = 0;
  for (const c of idat) {
    joined.set(c, fill);
    fill += c.length;
  }
  const raw = await inflate(joined);
  if (raw.length !== (width + 1) * height)
    throw new RangeError("the crown sheet is not the size its header says");
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    if (raw[y * (width + 1)] !== 0) throw new RangeError("the crown sheet has a filtered row");
    for (let x = 0; x < width; x++) {
      const p = raw[y * (width + 1) + 1 + x]!;
      rgba.set(
        [palette[3 * p]!, palette[3 * p + 1]!, palette[3 * p + 2]!, alpha[p] ?? 255],
        (y * width + x) * 4,
      );
    }
  }
  return { width, height, rgba };
}

/** The two low heights of every form, stacked: form `f`, height `h` is row `2f + h` of the result. */
export function keepLowRows(sheet: {
  width: number;
  height: number;
  rgba: Uint8Array;
}): Uint8Array<ArrayBuffer> {
  if (sheet.width !== CROWN_SHEET.width || sheet.height !== CROWN_SHEET.rows * CROWN_CELL_PX)
    throw new RangeError(`the crown sheet is ${sheet.width} x ${sheet.height}`);
  const out = new Uint8Array(CROWN_KEPT.width * CROWN_KEPT.height * 4);
  const rowBytes = sheet.width * 4 * CROWN_CELL_PX;
  for (let f = 0; f < CROWN_FORMS.length; f++)
    for (let h = 0; h < 2; h++)
      out.set(
        sheet.rgba.subarray((f * 4 + h) * rowBytes, (f * 4 + h + 1) * rowBytes),
        (f * 2 + h) * rowBytes,
      );
  return out;
}

/**
 * The rows of a picture turned end for end. The shader's page formula is Open Cambridge's, written for a picture
 * loaded by `TextureLoader` (which flips it, so the first row of the file is the top of the sheet); a data texture
 * is not flipped, so its rows go in bottom first.
 */
export function flipRows(rgba: Uint8Array, width: number, height: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(rgba.length);
  const rowBytes = width * 4;
  for (let y = 0; y < height; y++)
    out.set(rgba.subarray(y * rowBytes, (y + 1) * rowBytes), (height - 1 - y) * rowBytes);
  return out;
}

/** Where the bake's sheet is served from: beside the page, as a file of its own. */
export const crownSheetUrl = (): string => new URL("../../../walk/summer-crowns.png", import.meta.url).href;

/** The crown sheet as a picture of the card: a one-pixel stand-in until the file arrives (the shader then paints the fallback sprays). */
export class CrownSheet {
  texture: THREE.Texture = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  /** The one uniform every far-tree shader reads, so a picture that arrives reaches every one of them at once. */
  readonly uniform: { value: THREE.Texture };
  loaded = false;
  private arrived: (() => void)[] = [];
  private settling: Promise<void> | null = null;
  constructor() {
    this.texture.needsUpdate = true;
    this.uniform = { value: this.texture };
  }
  /** Gives the picture to every shader made so far and every one to come, and tells those waiting for it. */
  replace(rgba: Uint8Array<ArrayBuffer>): void {
    const t = new THREE.DataTexture(
      flipRows(rgba, CROWN_KEPT.width, CROWN_KEPT.height),
      CROWN_KEPT.width,
      CROWN_KEPT.height,
    );
    t.generateMipmaps = true;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.colorSpace = THREE.NoColorSpace;
    t.anisotropy = 1;
    t.needsUpdate = true;
    this.texture = t;
    this.uniform.value = t;
    this.loaded = true;
    for (const f of this.arrived) f();
  }
  /** Calls `f` each time the picture arrives (a viewer redraws then); it is not called for a picture already here. */
  onArrive(f: () => void): void {
    this.arrived.push(f);
  }
  /** Fetches and reads the file; a failed fetch leaves the stand-in, which draws the fallback sprays. */
  load(fetchBytes: () => Promise<Uint8Array>): Promise<boolean> {
    const run = (async () => {
      try {
        this.replace(keepLowRows(await decodeCrownSheet(await fetchBytes())));
        return true;
      } catch {
        return false;
      }
    })();
    this.settling = run.then(() => undefined);
    return run;
  }
  /** Settles once the file has arrived or failed (at once when none was asked for): a proof render waits on it. */
  whenSettled(): Promise<void> {
    return this.settling ?? Promise.resolve();
  }
}

let sheet: CrownSheet | null = null;
const waitingToArrive: (() => void)[] = [];
/**
 * Calls `f` each time the crown sheet arrives, without asking for the file: a page with no tree never downloads it.
 */
export function onCrownSheetArrive(f: () => void): void {
  if (sheet) sheet.onArrive(f);
  else waitingToArrive.push(f);
}
/** Settles once the crown sheet has arrived or failed; at once when nothing asked for it (no tree is drawn). */
export function crownSheetSettled(): Promise<void> {
  return sheet ? sheet.whenSettled() : Promise.resolve();
}
/** The one crown sheet of the page, its file asked for the first time it is needed in a browser. */
export function crownSheet(): CrownSheet {
  if (sheet) return sheet;
  sheet = new CrownSheet();
  for (const f of waitingToArrive.splice(0)) sheet.onArrive(f);
  if (typeof document !== "undefined" && typeof fetch === "function")
    void sheet.load(async () => new Uint8Array(await (await fetch(crownSheetUrl())).arrayBuffer()));
  return sheet;
}

/** The far tree's two quads and one strip: 4 triangles, drawn by `CrownSheet.patch`'s shader. */
export function farTreeGeometry(): { crown: THREE.BufferGeometry; leaf: THREE.MeshLambertMaterial } {
  return distantTrees() as { crown: THREE.BufferGeometry; leaf: THREE.MeshLambertMaterial };
}

/**
 * The leaf tint of a tree, as linear numbers the crown picture's grey is multiplied by: Open Cambridge's own
 * (a deep green for a conifer, else a hue that runs from a yellow green to a blue green with the tree's place in
 * `[0, 1)`). The same tint colours the near tree's leaves, divided by `TINT_MEAN`, so a tree keeps its colour as it
 * passes from near to far.
 */
export function crownTint(seed: number, evergreen: boolean): THREE.Color {
  const hue = (seed % 863) / 863;
  return evergreen
    ? new THREE.Color().setRGB(0.044, 0.103, 0.054, THREE.LinearSRGBColorSpace)
    : new THREE.Color().setRGB(
        0.055 + 0.064 * hue,
        0.134 + 0.056 * hue,
        0.049 - 0.014 * hue,
        THREE.LinearSRGBColorSpace,
      );
}
/** The tint of a middling deciduous tree (hue one half): the near leaves' own painted colour stands for it. */
export const TINT_MEAN = [0.087, 0.162, 0.042] as const;
/** The near tree's instance colour: the tree's tint relative to the middling one. */
export function nearTint(seed: number, evergreen: boolean): THREE.Color {
  const t = crownTint(seed, evergreen);
  return new THREE.Color().setRGB(
    t.r / TINT_MEAN[0],
    t.g / TINT_MEAN[1],
    t.b / TINT_MEAN[2],
    THREE.LinearSRGBColorSpace,
  );
}
