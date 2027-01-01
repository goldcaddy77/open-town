// The site's `_headers` file is made from the store's table, and a page built for another address has no data rules.
import { expect, test } from "bun:test";
import { headersFile } from "./headers";

const block = (text: string, pattern: string) => {
  const lines = text.split("\n");
  const at = lines.indexOf(pattern);
  const out: string[] = [];
  for (let i = at + 1; i < lines.length && lines[i]!.startsWith("  "); i++) out.push(lines[i]!.trim());
  return out;
};

test("blobs have a bounded life, the live files a short one, and data is readable cross-origin", () => {
  const t = headersFile({ noindex: false, data: true });
  expect([...block(t, "/data/blobs/*")].sort()).toEqual(
    ["Access-Control-Allow-Origin: *", "Cache-Control: public, max-age=86400"].sort(),
  );
  expect(block(t, "/data/*/live.json")).toContain("Cache-Control: public, max-age=60");
  expect(block(t, "/data/towns.json")).toContain("Cache-Control: public, max-age=60");
  expect(block(t, "/version.json")).toEqual(["Cache-Control: no-store"]);
  expect(block(t, "/data/blobs/*").join()).not.toContain("immutable");
  expect(block(t, "/*")).toEqual(["X-Content-Type-Options: nosniff"]);
});

test("noindex goes on every path once; a page with no data folder has no data rules", () => {
  expect(block(headersFile({ noindex: true, data: true }), "/*")).toContain(
    "X-Robots-Tag: noindex, nofollow",
  );
  const alone = headersFile({ noindex: false, data: false });
  expect(alone).not.toContain("/data/");
  expect(alone).toContain("/assets/*");
});
