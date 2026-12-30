// Materials for finished house models: every pattern is drawn by code, so no picture needs a licence.
// Colour comes from the vertices, so houses of different colours share one material a pattern.
import type { Pattern } from "@opentown/contracts";
import * as THREE from "three";

type Ctx = CanvasRenderingContext2D;
/** Draws colour into `c` and height (grey, light is high) into `h`, both `s` pixels square. */
type Draw = (c: Ctx, h: Ctx, s: number, rnd: () => number) => void;

const gray = (v: number) => `rgb(${v | 0},${v | 0},${v | 0})`;

function specks(
  c: Ctx,
  s: number,
  rnd: () => number,
  n: number,
  lo: number,
  hi: number,
  r: number,
  a: number,
) {
  for (let i = 0; i < n; i++) {
    const [red, green, blue] = [0, 0, 0].map(() => (lo + rnd() * (hi - lo)) | 0);
    c.fillStyle = `rgba(${red},${green},${blue},${a})`;
    c.fillRect(rnd() * s, rnd() * s, r * (0.5 + rnd()), r * (0.5 + rnd()));
  }
}

/** Overlapping rows, each split into `cols` pieces (none for boards), with `jitter` in where they split. */
const courses =
  (rows: number, cols: number, jitter: number, shade: number, gap: number): Draw =>
  (c, h, s, rnd) => {
    const row = s / rows;
    for (let r = 0; r < rows; r++) {
      const y = r * row;
      const high = h.createLinearGradient(0, y, 0, y + row);
      high.addColorStop(0, gray(70));
      high.addColorStop(0.93, gray(205));
      high.addColorStop(1, gray(60));
      h.fillStyle = high;
      h.fillRect(0, y, s, row);
      const tone = c.createLinearGradient(0, y, 0, y + row);
      tone.addColorStop(0, gray(255 - shade));
      tone.addColorStop(0.16, gray(250));
      tone.addColorStop(0.9, gray(255));
      tone.addColorStop(1, gray(255 - shade * 1.6));
      c.fillStyle = tone;
      c.fillRect(0, y, s, row);
      const w = s / Math.max(1, cols);
      let x = (r % 2) * w * 0.5;
      for (let k = 0; k < cols; k++, x += w) {
        const at = x + (rnd() - 0.5) * w * jitter;
        c.fillStyle = `rgba(0,0,0,${rnd() * 0.09})`;
        c.fillRect(at, y, w, row);
        if (at + w > s) c.fillRect(at - s, y, w, row);
        const seam = ((at % s) + s) % s;
        c.fillStyle = `rgba(0,0,0,${gap})`;
        c.fillRect(seam, y, Math.max(1.5, s / 340), row);
        h.fillStyle = gray(50);
        h.fillRect(seam, y, Math.max(1.5, s / 340), row);
      }
    }
  };

/** Rounded stones in mortar: each pixel belongs to its nearest of `n` points, wrapping at the edges. */
const stones =
  (n: number, tones: string[], mortar: string): Draw =>
  (c, h, s, rnd) => {
    const at = Array.from({ length: n }, () => [rnd() * s, rnd() * s, rnd()] as const);
    const rgb = (x: string) => [1, 3, 5].map((i) => Number.parseInt(x.slice(i, i + 2), 16));
    const cols = tones.map(rgb);
    const mo = rgb(mortar);
    const ci = c.getImageData(0, 0, s, s);
    const hi = h.getImageData(0, 0, s, s);
    for (let y = 0; y < s; y++)
      for (let x = 0; x < s; x++) {
        let a = Number.POSITIVE_INFINITY;
        let b = a;
        let own = 0;
        for (let i = 0; i < n; i++) {
          const ax = Math.abs(at[i]![0] - x);
          const ay = Math.abs(at[i]![1] - y);
          const dx = Math.min(ax, s - ax);
          const dy = Math.min(ay, s - ay) * 1.25;
          const d = dx * dx + dy * dy;
          if (d < a) {
            b = a;
            a = d;
            own = i;
          } else if (d < b) b = d;
        }
        const edge = Math.sqrt(b) - Math.sqrt(a);
        const w = Math.min(1, edge / (s * 0.022));
        const pick = at[own]![2];
        const tone = cols[Math.floor(pick * cols.length)]!;
        const v = (0.82 + 0.3 * ((pick * 97) % 1)) * (0.93 + rnd() * 0.12);
        const k = (y * s + x) * 4;
        for (let j = 0; j < 3; j++) {
          ci.data[k + j] = Math.min(255, mo[j]! * (1 - w) + tone[j]! * v * w);
          hi.data[k + j] = 60 + 170 * Math.min(1, edge / (s * 0.06));
        }
      }
    c.putImageData(ci, 0, 0);
    h.putImageData(hi, 0, 0);
  };

const FIELD = ["#8c8a86", "#6f7074", "#9a948a", "#8a6f55", "#a08d74", "#5f6166", "#7b7771"];

interface Look {
  /** Pixels across, metres across, how deep the relief looks, how rough. */
  px: number;
  size_m: number;
  bump: number;
  rough: number;
  draw: Draw;
}

const LOOKS: Partial<Record<Pattern, Look>> = {
  clapboard: { px: 256, size_m: 0.8, bump: 1.6, rough: 0.7, draw: courses(8, 0, 0, 34, 0) },
  shake: { px: 512, size_m: 1.6, bump: 1.8, rough: 0.78, draw: courses(9, 8, 0.55, 40, 0.3) },
  shingle: {
    px: 512,
    size_m: 2,
    bump: 1.2,
    rough: 0.95,
    draw: (c, h, s, rnd) => {
      courses(14, 12, 0.7, 60, 0.4)(c, h, s, rnd);
      specks(c, s, rnd, 9000, 60, 255, 2, 0.16);
    },
  },
  louver: { px: 128, size_m: 0.36, bump: 2.2, rough: 0.6, draw: courses(8, 0, 0, 70, 0) },
  fieldstone: { px: 256, size_m: 2.4, bump: 2, rough: 0.95, draw: stones(95, FIELD, "#4a463f") },
  block: {
    px: 256,
    size_m: 1.2,
    bump: 1.8,
    rough: 0.95,
    draw: (c, h, s, rnd) => {
      courses(8, 3, 0, 50, 0.5)(c, h, s, rnd);
      specks(c, s, rnd, 2500, 80, 255, 3, 0.2);
    },
  },
  brick: {
    px: 512,
    size_m: 0.9,
    bump: 1.2,
    rough: 0.92,
    draw: (c, h, s, rnd) => {
      courses(12, 4, 0, 40, 0.45)(c, h, s, rnd);
      specks(c, s, rnd, 4000, 90, 255, 2, 0.18);
    },
  },
  paver: { px: 256, size_m: 0.8, bump: 1.4, rough: 0.95, draw: courses(8, 4, 0, 30, 0.4) },
  asphalt: {
    px: 256,
    size_m: 1.6,
    bump: 0.8,
    rough: 0.95,
    draw: (c, h, s, rnd) => {
      specks(c, s, rnd, 16000, 140, 255, 2, 0.45);
      specks(h, s, rnd, 9000, 60, 200, 2, 0.5);
    },
  },
};

/** Metres one repeat of a pattern covers. */
export const patternSize = (p: Pattern): number => LOOKS[p]?.size_m ?? 1;

function textures(look: Look): { map: THREE.Texture; normalMap: THREE.Texture } {
  // The same numbers every time, so a picture of the town never changes by itself.
  let seed = 7;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const s = look.px;
  const canvas = (fill: string) => {
    const el = document.createElement("canvas");
    el.width = el.height = s;
    const c = el.getContext("2d", { willReadFrequently: true })!;
    c.fillStyle = fill;
    c.fillRect(0, 0, s, s);
    return c;
  };
  const c = canvas("#fff");
  const h = canvas("#808080");
  look.draw(c, h, s, rnd);
  const high = h.getImageData(0, 0, s, s).data;
  const normal = h.createImageData(s, s);
  const at = (x: number, y: number) => high[(((y + s) % s) * s + ((x + s) % s)) * 4]! / 255;
  for (let y = 0; y < s; y++)
    for (let x = 0; x < s; x++) {
      const dx = (at(x - 1, y) - at(x + 1, y)) * look.bump;
      const dy = (at(x, y + 1) - at(x, y - 1)) * look.bump;
      const l = Math.hypot(dx, dy, 1);
      const i = (y * s + x) * 4;
      normal.data[i] = (dx / l) * 127 + 128;
      normal.data[i + 1] = (dy / l) * 127 + 128;
      normal.data[i + 2] = (1 / l) * 127 + 128;
      normal.data[i + 3] = 255;
    }
  h.putImageData(normal, 0, 0);
  const texture = (x: Ctx, color: boolean) => {
    const t = new THREE.CanvasTexture(x.canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (color) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: texture(c, true), normalMap: texture(h, false) };
}

/**
 * How much a finish is lifted: the town's daylight is set for flat estimated walls and has no light bounced off the
 * sky, so a stated colour in shade would come out near half of itself.
 */
const LIFT = 1.4;

export function patternMaterial(p: Pattern): THREE.Material {
  const m = plainMaterial(p);
  m.color.setScalar(LIFT);
  return m;
}

function plainMaterial(p: Pattern): THREE.MeshStandardMaterial {
  const look = LOOKS[p];
  if (look)
    return new THREE.MeshStandardMaterial({
      vertexColors: true,
      metalness: 0,
      roughness: look.rough,
      ...textures(look),
    });
  if (p === "glass")
    return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.12, metalness: 0.1 });
  if (p === "metal")
    return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.2 });
  return new THREE.MeshStandardMaterial({
    vertexColors: true,
    metalness: 0,
    roughness: p === "leaf" ? 0.95 : 0.65,
    side: p === "leaf" ? THREE.DoubleSide : THREE.FrontSide,
  });
}
