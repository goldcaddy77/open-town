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
  const { width, height } = a;
  let sum = 0;
  for (let by = 0; by < height; by += BLOCK)
    for (let bx = 0; bx < width; bx += BLOCK) {
      const y1 = Math.min(by + BLOCK, height);
      const x1 = Math.min(bx + BLOCK, width);
      const n = (y1 - by) * (x1 - bx);
      for (let c = 0; c < 3; c++) {
        let d = 0;
        for (let y = by; y < y1; y++)
          for (let x = bx; x < x1; x++) {
            const i = (y * width + x) * 4 + c;
            d += a.data[i]! - b.data[i]!;
          }
        sum += Math.abs(d / n) * n;
      }
    }
  return sum / (width * height * 3);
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
  const diff = blockDiff(rendered, PNG.sync.read(readFileSync(path)));
  console.log(`${basename(path)}: ${diff.toFixed(3)} from the committed picture (limit ${tolerance})`);
  if (diff >= tolerance)
    throw new Error(`${path} differs from the render by ${diff.toFixed(2)} (limit ${tolerance}). ${HOW}`);
}

/** Registers a picture test for `file` in tests/golden. `render` is called twice and must repeat exactly. */
export function pictureTest(
  file: string,
  render: () => Promise<PNG>,
  timeout = 120_000,
  tolerance = TOLERANCE,
): void {
  test(
    `${PICTURE_PREFIX}${file}`,
    async () => {
      const first = await render();
      const second = await render();
      expect(meanDiff(first, second)).toBe(0);
      // Not a blank frame: a scene, not only sky.
      const colours = new Set<number>();
      for (let i = 0; i < first.data.length; i += 4 * 13)
        colours.add((first.data[i]! >> 4) * 256 + (first.data[i + 1]! >> 4) * 16 + (first.data[i + 2]! >> 4));
      expect(colours.size).toBeGreaterThan(40);
      comparePicture(join(GOLDEN_DIR, file), first, making(), tolerance);
    },
    timeout,
  );
}
