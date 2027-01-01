// The artifact store releases are written to: content-addressed blobs, plus one small mutable pointer per town.
// A local directory (`file:///path`) or any S3-compatible bucket (`s3://bucket/prefix`, credentials from the
// standard S3_* variables). It can write, read, list and delete, so a publisher can check what it wrote and
// take a file back off the public site.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface Store {
  /** Writes `bytes` at `key` (a path under the store root, e.g. `data/blobs/<sha>.json`). */
  put(key: string, bytes: Uint8Array | string, contentType: string): Promise<void>;
  describe(): string;
  /** Whether a file is already there. A content-named file that is skips its upload: it cannot have changed. */
  has?(key: string): Promise<boolean>;
  /** The file's bytes, or null when it is not there. */
  get?(key: string): Promise<Uint8Array | null>;
  /** Every key that starts with `prefix`, sorted. */
  list?(prefix: string): Promise<string[]>;
  /** Takes a file away; a file that is not there is not an error. */
  delete?(key: string): Promise<void>;
}

/** How long a cache may keep the small live files (pointers, the town list), in seconds. */
export const LIVE_MAX_AGE_S = 60;
/**
 * How long a cache may keep every other file, in seconds. Bounded, not forever: a home that is hidden has its
 * files taken off the store, and they leave every cache within this time.
 */
export const BLOB_MAX_AGE_S = 86400;

/** The headers a file is served with, by its key. The site's `_headers` and a bucket's objects use this one table. */
export function headersFor(key: string, opts: { noindex?: boolean } = {}): Record<string, string> {
  const h: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": "*",
  };
  if (opts.noindex) h["X-Robots-Tag"] = "noindex, nofollow";
  if (key === "version.json") h["Cache-Control"] = "no-store";
  else if (/^data\/([^/]+\/live\.json|towns\.json)$/.test(key))
    h["Cache-Control"] = `public, max-age=${LIVE_MAX_AGE_S}`;
  else h["Cache-Control"] = `public, max-age=${BLOB_MAX_AGE_S}`;
  return h;
}

/** Whether the process asks for every file to carry `noindex` (the same switch the site build reads). */
export const noindexFromEnv = () => process.env.OPENTOWN_NOINDEX === "1";

export const sha256Of = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

export function localStore(root: string): Store {
  const listUnder = (dir: string, out: string[], rel: string) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true }))
      if (e.isDirectory()) listUnder(join(dir, e.name), out, `${rel}${e.name}/`);
      else out.push(`${rel}${e.name}`);
  };
  return {
    async put(key, bytes) {
      const p = join(root, key);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, bytes);
    },
    describe: () => root,
    async has(key) {
      return existsSync(join(root, key));
    },
    async get(key) {
      const p = join(root, key);
      return existsSync(p) ? new Uint8Array(readFileSync(p)) : null;
    },
    async list(prefix) {
      const all: string[] = [];
      listUnder(root, all, "");
      return all.filter((k) => k.startsWith(prefix)).sort();
    },
    async delete(key) {
      rmSync(join(root, key), { force: true });
    },
  };
}

/** What `s3Store` needs of an S3 client, so a test can stand in for the bucket. */
export interface S3Like {
  write(path: string, bytes: Uint8Array | string, opts: { type: string }): Promise<unknown>;
  exists(path: string): Promise<boolean>;
  file(path: string): { bytes(): Promise<Uint8Array> };
  delete(path: string): Promise<void>;
  list(input: { prefix: string; startAfter?: string; maxKeys?: number }): Promise<{
    contents?: { key: string }[];
    isTruncated?: boolean;
  }>;
  presign(path: string, opts: { method: "PUT"; expiresIn: number }): string;
}

/**
 * A file goes up with its headers: Bun's client cannot set `Cache-Control`, so the file is sent to a short-lived
 * signed address with those headers added. A bucket keeps only some of them (`Content-Type`, `Cache-Control`): its
 * cross-origin rule and the `nosniff` and `noindex` response headers are set on the bucket or its edge, the same
 * table (`headersFor`) being the list of what to set there; `robots.txt` is also written when `noindex` is on.
 */
export function s3Store(
  bucket: string,
  prefix: string,
  opts: { client?: S3Like; send?: typeof fetch; noindex?: boolean } = {},
): Store {
  const client: S3Like =
    opts.client ??
    (new Bun.S3Client({
      bucket,
      endpoint: process.env.S3_ENDPOINT,
      accessKeyId: process.env.S3_ACCESS_KEY_ID,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
      region: process.env.S3_REGION ?? "auto",
    }) as unknown as S3Like);
  const send = opts.send ?? fetch;
  const noindex = opts.noindex ?? noindexFromEnv();
  // The folder of the store inside the bucket, always ending in a slash, so "pre" never reaches "pre2/".
  const root = prefix.replace(/^\/+|\/+$/g, "") ? `${prefix.replace(/^\/+|\/+$/g, "")}/` : "";
  const at = (key: string) => `${root}${key.replace(/^\/+/, "")}`;
  return {
    async put(key, bytes, contentType) {
      const res = await send(client.presign(at(key), { method: "PUT", expiresIn: 300 }), {
        method: "PUT",
        headers: { "Content-Type": contentType, ...headersFor(key, { noindex }) },
        body: bytes as BodyInit,
      });
      if (!res.ok) throw new Error(`writing ${key} to ${bucket}: HTTP ${res.status}`);
    },
    describe: () => `s3://${bucket}/${root}`,
    async has(key) {
      return client.exists(at(key));
    },
    async get(key) {
      return (await client.exists(at(key))) ? client.file(at(key)).bytes() : null;
    },
    async list(under) {
      const out: string[] = [];
      let startAfter: string | undefined;
      for (;;) {
        const page = await client.list({ prefix: at(under), ...(startAfter ? { startAfter } : {}) });
        const keys = (page.contents ?? []).map((c) => c.key);
        out.push(...keys.filter((k) => k.startsWith(root)).map((k) => k.slice(root.length)));
        if (!page.isTruncated || !keys.length) break;
        startAfter = keys.at(-1);
      }
      return out.sort();
    },
    async delete(key) {
      await client.delete(at(key));
    },
  };
}

export function storeFromUrl(url: string): Store {
  const u = new URL(url);
  if (u.protocol === "file:") return localStore(fileURLToPath(u));
  if (u.protocol === "s3:") return s3Store(u.hostname, u.pathname.replace(/^\//, ""));
  throw new Error(`unsupported ARTIFACT_STORE_URL ${url}: use file:///path or s3://bucket/prefix`);
}
