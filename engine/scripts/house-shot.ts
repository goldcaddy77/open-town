// Draws one finished house model, alone, from given spots: what a pack's house will look like, with no town and no
// database.  bun engine/scripts/house-shot.ts MODEL.json SHOTS.json OUT_DIR
// MODEL.json is a `house.model` claim (compileModel). SHOTS.json is a list of { name, eye, look, fov, w?, h? } in the
// model's own frame: metres, x along the front, y up, z out of the front. Writes OUT_DIR/<name>.png.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readModelClaim } from "@opentown/contracts";
import { chromium } from "playwright-core";
import { z } from "zod";

const v3 = z.tuple([z.number(), z.number(), z.number()]);
export const Shot = z
  .object({
    name: z.string().regex(/^[a-z0-9-]+$/),
    eye: v3,
    look: v3,
    fov: z.number().min(10).max(110).default(50),
    w: z.number().int().min(64).max(2048).default(1200),
    h: z.number().int().min(64).max(2048).default(900),
  })
  .strict();
export type Shot = z.input<typeof Shot>;

export async function shootHouse(modelRaw: unknown, shotsRaw: unknown): Promise<Map<string, Uint8Array>> {
  const model = readModelClaim(modelRaw);
  const shots = z.array(Shot).min(1).parse(shotsRaw);
  const twice = shots.find((s, i) => shots.findIndex((x) => x.name === s.name) !== i);
  if (twice) throw new Error(`two shots are called ${twice.name}`);
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "house-shot-page.ts")],
    target: "browser",
  });
  if (!built.success) throw new Error(built.logs.join("\n"));
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setContent("<!doctype html><body></body>");
    await page.addScriptTag({ content: await built.outputs[0]!.text(), type: "module" });
    await page
      .waitForFunction(() => "drawHouse" in window, null, { timeout: 60_000 })
      .catch(() => {
        throw new Error(`the page did not start: ${errors.join("; ")}`);
      });
    const urls = await page.evaluate(
      ([m, s]) =>
        (window as unknown as { drawHouse(m: unknown, s: unknown): Promise<string[]> }).drawHouse(m, s),
      [model, shots] as const,
    );
    if (errors.length) throw new Error(errors.join("; "));
    return new Map(shots.map((s, i) => [s.name, Buffer.from(urls[i]!.split(",")[1]!, "base64")]));
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  const [model, shots, out] = process.argv.slice(2);
  if (!model || !shots || !out)
    throw new Error("usage: bun engine/scripts/house-shot.ts MODEL.json SHOTS.json OUT_DIR");
  mkdirSync(out, { recursive: true });
  const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));
  for (const [name, png] of await shootHouse(read(model), read(shots)))
    writeFileSync(join(out, `${name}.png`), png);
}
