// The site's `_headers` file (Cloudflare style, also read by Netlify), made from the same table the store sets on
// each file it writes, so the files served beside the page and the files in a bucket carry the same headers.
import { headersFor } from "../core/src/store";

/** The headers of a path pattern, as the store would set them on a sample key, less what `/*` already sets. */
function rule(pattern: string, sampleKey: string, skip: Set<string>): string[] {
  const lines = Object.entries(headersFor(sampleKey))
    .filter(([name]) => !skip.has(name))
    .map(([name, value]) => `  ${name}: ${value}`);
  return [pattern, ...lines];
}

/** `data`: whether the site serves its own `/data` folder; a site that reads data from another address has none. */
export function headersFile(opts: { noindex: boolean; data: boolean }): string {
  const base = headersFor("index.html", { noindex: opts.noindex });
  const skipBase = new Set(["Access-Control-Allow-Origin", "Cache-Control"]);
  const all = [
    "/*",
    ...Object.entries(base)
      .filter(([name]) => !skipBase.has(name))
      .map(([name, value]) => `  ${name}: ${value}`),
  ];
  const already = new Set(Object.keys(base).filter((name) => !skipBase.has(name)));
  const lines = [...all];
  if (opts.data)
    lines.push(
      ...rule("/data/blobs/*", "data/blobs/x.json", already),
      ...rule("/data/*/live.json", "data/town/live.json", already),
      ...rule("/data/towns.json", "data/towns.json", already),
    );
  lines.push(
    ...rule(
      "/version.json",
      "version.json",
      new Set(["X-Content-Type-Options", "Access-Control-Allow-Origin"]),
    ),
    "/assets/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "",
  );
  return lines.join("\n");
}
