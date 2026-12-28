// A local static server for a built site: files from DIR, index.html for any other path.
//   bun scripts/serve.ts DIR [PORT]
import { existsSync, statSync } from "node:fs";
import { join, normalize } from "node:path";

export function serve(dir: string, port = 0) {
  return Bun.serve({
    port,
    fetch(req) {
      const path = normalize(decodeURIComponent(new URL(req.url).pathname)).replace(/^(\.\.[/\\])+/, "");
      const file = join(dir, path);
      if (file.startsWith(dir) && existsSync(file) && statSync(file).isFile())
        return new Response(Bun.file(file));
      return new Response(Bun.file(join(dir, "index.html")), { headers: { "content-type": "text/html" } });
    },
  });
}

if (import.meta.main) {
  const [dir, port] = process.argv.slice(2);
  if (!dir) throw new Error("usage: bun scripts/serve.ts DIR [PORT]");
  const s = serve(dir, Number(port ?? 0));
  console.log(`serving ${dir} at http://localhost:${s.port}/`);
}
