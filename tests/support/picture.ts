// A picture test: renders a scene and compares it with the picture committed in tests/golden.
// A missing picture fails. Only scripts/pictures.ts, run on the machine that makes them, writes one.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { PNG } from "pngjs";
import type { Sql } from "../../core/src/db";

export const GOLDEN_DIR = join(import.meta.dir, "../golden");
/** Every picture test's name starts with this, so scripts/pictures.ts can run them and nothing else. */
export const PICTURE_PREFIX = "picture: ";
/** The Mini and GitHub draw the same scene within 0.004; a few houses changing brick colour moves it by about 2. */
const TOLERANCE = 0.1;

/**
 * Gives every place in a test database the same id on every run. Where a source states no colour, the
 * renderer picks brick and tree variants by id, and ids are random: a new database draws a new street.
 */
export async function steadyIds(sql: Sql): Promise<void> {
  await sql`CREATE FUNCTION steady_id() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN NEW.id := md5(NEW.kind || ':' || NEW.stable_key)::uuid; RETURN NEW; END $$`;
  await sql`CREATE TRIGGER steady_id BEFORE INSERT ON entities FOR EACH ROW EXECUTE FUNCTION steady_id()`;
}

/** Mean difference per colour channel, 0 to 255. Pictures of different sizes differ completely. */
export function meanDiff(a: PNG, b: PNG): number {
  if (a.width !== b.width || a.height !== b.height) return 255;
  let sum = 0;
  for (let i = 0; i < a.data.length; i += 4)
    sum +=
      Math.abs(a.data[i]! - b.data[i]!) +
      Math.abs(a.data[i + 1]! - b.data[i + 1]!) +
      Math.abs(a.data[i + 2]! - b.data[i + 2]!);
  return sum / ((a.data.length / 4) * 3);
}

/** A frame with no more colours than this is blank, or only sky. */
export const BLANK_COLOURS = 40;

/** How many colours a picture has, to 4 bits a channel, sampled at every 13th pixel. */
export function colourCount(png: PNG): number {
  const colours = new Set<number>();
  for (let i = 0; i < png.data.length; i += 4 * 13)
    colours.add((png.data[i]! >> 4) * 256 + (png.data[i + 1]! >> 4) * 16 + (png.data[i + 2]! >> 4));
  return colours.size;
}

/** Side of the square blocks a picture is averaged over before it is compared with the committed one. */
const BLOCK = 8;

/**
 * Like meanDiff, but both pictures are first averaged over 8 x 8 pixel blocks (blocks at the right and
 * bottom edge average the pixels they have). Since three.js 0.188 the grain of a near road texture is drawn
 * slightly differently on the machine that makes the pictures and on the GitHub runner: about 0.4 per pixel,
 * but it averages out within a block. A real change (a door, a tree) covers whole blocks and keeps its score.
 */
export function blockDiff(a: PNG, b: PNG): number {
  if (a.width !== b.width || a.height !== b.height) return 255;
  let sum = 0;
  eachBlock(a, b, (_x, _y, d) => {
    sum += d;
  });
  return sum / (a.width * a.height * 3);
}

/** Calls `f` for each 8 x 8 block with its corner, its summed absolute difference over the three channels, and its far corner (exclusive). */
function eachBlock(
  a: PNG,
  b: PNG,
  f: (x: number, y: number, sum: number, x1: number, y1: number) => void,
): void {
  const { width, height } = a;
  for (let by = 0; by < height; by += BLOCK)
    for (let bx = 0; bx < width; bx += BLOCK) {
      const y1 = Math.min(by + BLOCK, height);
      const x1 = Math.min(bx + BLOCK, width);
      const n = (y1 - by) * (x1 - bx);
      let sum = 0;
      for (let c = 0; c < 3; c++) {
        let d = 0;
        for (let y = by; y < y1; y++)
          for (let x = bx; x < x1; x++) {
            const i = (y * width + x) * 4 + c;
            d += a.data[i]! - b.data[i]!;
          }
        sum += Math.abs(d / n) * n;
      }
      f(bx, by, sum, x1, y1);
    }
}

/** Side of the areas a failing picture is located by. */
const AREA = 100;

/**
 * The `count` 100 x 100 pixel areas (edge areas are smaller) where the pictures differ most, each with its
 * score: the block-averaged difference per pixel and channel over the area's own pixels. A block that
 * straddles two areas gives each the share of its pixels that lie in it, so the scores are exact.
 */
export function worstAreas(a: PNG, b: PNG, count = 3): { x: number; y: number; score: number }[] {
  if (a.width !== b.width || a.height !== b.height) return [];
  const sums = new Map<string, { x: number; y: number; sum: number }>();
  eachBlock(a, b, (bx, by, d, x1, y1) => {
    const perPixel = d / ((x1 - bx) * (y1 - by));
    for (let ay = Math.floor(by / AREA); ay <= Math.floor((y1 - 1) / AREA); ay++)
      for (let ax = Math.floor(bx / AREA); ax <= Math.floor((x1 - 1) / AREA); ax++) {
        const w = Math.min(x1, (ax + 1) * AREA) - Math.max(bx, ax * AREA);
        const h = Math.min(y1, (ay + 1) * AREA) - Math.max(by, ay * AREA);
        const key = `${ax},${ay}`;
        const cell = sums.get(key) ?? { x: ax * AREA, y: ay * AREA, sum: 0 };
        cell.sum += perPixel * w * h;
        sums.set(key, cell);
      }
  });
  return [...sums.values()]
    .map(({ x, y, sum }) => {
      const w = Math.min(AREA, a.width - x);
      const h = Math.min(AREA, a.height - y);
      return { x, y, score: sum / (w * h * 3) };
    })
    .sort((p, q) => q.score - p.score || p.y - q.y || p.x - q.x)
    .slice(0, count);
}

/** True when pictures are being made, not checked. A check on GitHub never makes one. */
export function making(env: Record<string, string | undefined> = process.env): boolean {
  if (env.OPENTOWN_UPDATE_GOLDEN !== "1") return false;
  if (env.CI)
    throw new Error("OPENTOWN_UPDATE_GOLDEN is set in CI: a check must never write its own pictures");
  return true;
}

const HOW =
  "A pull request built by the Factory gets its pictures from the Factory. On the Mini, run `bun scripts/pictures.ts <pull request number>` only for a pull request a person made, and look at what it pushes.";

/** Compares a render with the committed picture at `path`; throws when it is missing or differs. */
export function comparePicture(path: string, rendered: PNG, make: boolean, tolerance = TOLERANCE): void {
  if (make) {
    // An unchanged picture keeps its file, so a run that changes nothing commits nothing.
    if (!existsSync(path) || blockDiff(rendered, PNG.sync.read(readFileSync(path))) > 0)
      writeFileSync(path, PNG.sync.write(rendered));
    return;
  }
  if (!existsSync(path)) throw new Error(`No committed picture at ${path}. ${HOW}`);
  const committed = PNG.sync.read(readFileSync(path));
  const diff = blockDiff(rendered, committed);
  console.log(`${basename(path)}: ${diff.toFixed(3)} from the committed picture (limit ${tolerance})`);
  if (diff >= tolerance) {
    const where = worstAreas(rendered, committed)
      .map(
        (r) =>
          `x ${r.x}-${Math.min(r.x + AREA, rendered.width)}, y ${r.y}-${Math.min(r.y + AREA, rendered.height)}: ${r.score.toFixed(2)}`,
      )
      .join("; ");
    throw new Error(
      `${path} differs from the render by ${diff.toFixed(2)} (limit ${tolerance}).${where ? ` Largest differences by 100 x 100 pixel area: ${where}.` : ""} ${HOW}`,
    );
  }
}

/** Registers a picture test for `file` in tests/golden. `render` is called twice and must repeat exactly. */
export function pictureTest(
  file: string,
  render: () => Promise<PNG>,
  timeout = 120_000,
  tolerance = TOLERANCE,
  minColours = 40,
): void {
  test(
    `${PICTURE_PREFIX}${file}`,
    async () => {
      const first = await render();
      const second = await render();
      expect(meanDiff(first, second)).toBe(0);
      // Not a blank frame: a scene, not only sky. A night view of bare road and land holds fewer colours, so it may ask less.
      expect(colourCount(first)).toBeGreaterThan(minColours);
      comparePicture(join(GOLDEN_DIR, file), first, making(), tolerance);
    },
    timeout,
  );
}

export interface Pinhole {
  at: { e: number; n: number; u: number };
  yaw_deg: number;
  /** Positive looks up. */
  pitch_deg: number;
  vfov_deg: number;
  width: number;
  height: number;
}

/** The pixel a point shows in, by pixel centres (floor), or null when it is behind the camera. */
export function project(
  cam: Pinhole,
  p: { e: number; n: number; u: number },
): { x: number; y: number } | null {
  const rad = Math.PI / 180;
  const focal = cam.height / 2 / Math.tan((cam.vfov_deg / 2) * rad);
  const [de, dn, du] = [p.e - cam.at.e, p.n - cam.at.n, p.u - cam.at.u];
  const ahead = de * Math.sin(cam.yaw_deg * rad) + dn * Math.cos(cam.yaw_deg * rad);
  const right = de * Math.cos(cam.yaw_deg * rad) - dn * Math.sin(cam.yaw_deg * rad);
  const sin = Math.sin(cam.pitch_deg * rad);
  const cos = Math.cos(cam.pitch_deg * rad);
  const depth = ahead * cos + du * sin;
  const up = -ahead * sin + du * cos;
  if (depth <= 0) return null;
  return {
    x: Math.floor(cam.width / 2 + (focal * right) / depth),
    y: Math.floor(cam.height / 2 - (focal * up) / depth),
  };
}

/** Road grey: little colour, not dark, and not the lawn's green (nor sky blue, haze or a brown trunk). */
export function isRoadGrey(png: PNG, x: number, y: number): boolean {
  const i = (y * png.width + x) * 4;
  const [r, g, b] = [png.data[i]!, png.data[i + 1]!, png.data[i + 2]!];
  const chroma = Math.max(r, g, b) - Math.min(r, g, b);
  return chroma <= 40 && g - (r + b) / 2 <= 12 && Math.min(r, g, b) >= 50;
}
