// build-site: the whole deployable site in one folder. Provisions and migrates the database,
// syncs packs, resolves and publishes every town into <out>/data, writes the town list,
// version.json and cache headers, then builds the static shell into the same folder.
// Any static host that serves <out> with a fallback to index.html for unknown paths can serve it.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PAGE_VERSION } from "@opentown/contracts";
import { runPipeline } from "../core/src/cli";
import { makeScenes } from "../scripts/make-scenes";
import { makeShowcase } from "../scripts/make-showcase";
import { headersFile } from "./headers";

/**
 * `dataUrl`: build the page alone. No database is touched and no `data/` folder is made; the page reads the town's
 * data from that address (which must allow cross-origin reads and end in `/data/`-style folder of `live.json` files).
 */
export async function buildSite(opts: {
  out: string;
  packs: string[];
  town?: string;
  dataUrl?: string;
  reviewed?: string[];
  /** Extra `VITE_` settings for the page's build (a browser test's invented modes). */
  viteEnv?: Record<string, string>;
}) {
  const out = resolve(opts.out);
  mkdirSync(out, { recursive: true });
  if (!opts.dataUrl) {
    mkdirSync(join(out, "data"), { recursive: true });
    await runPipeline({
      packs: opts.packs,
      store: `file://${out}`,
      town: opts.town,
      reviewed: opts.reviewed,
    });

    // The town list is written into <out>/data by the publish, like every other file of the data.
  }
  makeScenes(join(out, "scenes"));
  makeShowcase(join(out, "showcase"));
  const sha = (
    process.env.OPENTOWN_COMMIT ?? Bun.spawnSync(["git", "rev-parse", "HEAD"]).stdout.toString()
  ).trim();
  writeFileSync(join(out, "version.json"), JSON.stringify({ sha, page: PAGE_VERSION }));
  // Cloudflare-style _headers (also read by Netlify), from the table the store sets on its own files.
  writeFileSync(
    join(out, "_headers"),
    headersFile({ noindex: process.env.OPENTOWN_NOINDEX === "1", data: !opts.dataUrl }),
  );
  if (process.env.OPENTOWN_NOINDEX === "1")
    writeFileSync(join(out, "robots.txt"), "User-agent: *\nDisallow: /\n");
  const vite = Bun.spawnSync(["bunx", "vite", "build", "--config", join(import.meta.dir, "vite.config.ts")], {
    cwd: import.meta.dir,
    env: {
      ...process.env,
      ...opts.viteEnv,
      OPENTOWN_SITE_OUT: out,
      ...(opts.dataUrl ? { VITE_DATA_BASE: opts.dataUrl } : {}),
    },
    stdout: "inherit",
    stderr: "inherit",
  });
  if (vite.exitCode !== 0) throw new Error("vite build failed");
  console.error(`site written to ${out}`);
}
