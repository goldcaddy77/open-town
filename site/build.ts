// build-site: the whole deployable site in one folder. Provisions and migrates the database,
// syncs packs, resolves and publishes every town into <out>/data, writes the town list,
// version.json and cache headers, then builds the static shell into the same folder.
// Any static host that serves <out> with a fallback to index.html for unknown paths can serve it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runPipeline } from "../core/src/cli";
import { connect } from "../core/src/db";
import { makeScenes } from "../scripts/make-scenes";
import { makeShowcase } from "../scripts/make-showcase";

export async function buildSite(opts: { out: string; packs: string[]; town?: string }) {
  const out = resolve(opts.out);
  mkdirSync(join(out, "data"), { recursive: true });
  await runPipeline({ packs: opts.packs, store: `file://${out}`, town: opts.town });

  const sql = connect(process.env.DATABASE_URL!);
  try {
    // Only towns with a listed area appear on the town list; unlisted areas open by link.
    const towns = await sql`SELECT DISTINCT t.slug, t.name, t.region FROM towns t
      JOIN coverage_areas ca ON ca.town_id = t.id AND ca.published AND ca.listed
      JOIN town_packs tp ON tp.town_id = t.id AND tp.active_version_id = ca.pack_version_id AND tp.enabled
      WHERE t.live_release_id IS NOT NULL ORDER BY t.name`;
    writeFileSync(join(out, "data", "towns.json"), JSON.stringify(towns));
  } finally {
    await sql.end();
  }
  makeScenes(join(out, "scenes"));
  makeShowcase(join(out, "showcase"));
  const sha = (
    process.env.OPENTOWN_COMMIT ?? Bun.spawnSync(["git", "rev-parse", "HEAD"]).stdout.toString()
  ).trim();
  writeFileSync(join(out, "version.json"), JSON.stringify({ sha }));
  const noindex = process.env.OPENTOWN_NOINDEX === "1" ? "\n  X-Robots-Tag: noindex, nofollow" : "";
  // Cloudflare-style _headers (also read by Netlify): blobs never change, pointers are short-lived.
  writeFileSync(
    join(out, "_headers"),
    [
      `/*${noindex}`,
      "  X-Content-Type-Options: nosniff",
      "/data/blobs/*",
      "  Cache-Control: public, max-age=31536000, immutable",
      "/data/*/live.json",
      "  Cache-Control: public, max-age=60",
      "/data/towns.json",
      "  Cache-Control: public, max-age=60",
      "/version.json",
      "  Cache-Control: no-store",
      "/assets/*",
      "  Cache-Control: public, max-age=31536000, immutable",
      "",
    ].join("\n"),
  );
  if (process.env.OPENTOWN_NOINDEX === "1")
    writeFileSync(join(out, "robots.txt"), "User-agent: *\nDisallow: /\n");
  const vite = Bun.spawnSync(["bunx", "vite", "build", "--config", join(import.meta.dir, "vite.config.ts")], {
    cwd: import.meta.dir,
    env: { ...process.env, OPENTOWN_SITE_OUT: out },
    stdout: "inherit",
    stderr: "inherit",
  });
  if (vite.exitCode !== 0) throw new Error("vite build failed");
  console.error(`site written to ${out}`);
}
