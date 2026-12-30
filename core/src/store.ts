// The artifact store releases are written to: content-addressed blobs that never change, plus one
// small mutable pointer per town. A local directory (`file:///path`) or any S3-compatible bucket
// (`s3://bucket/prefix`, credentials from the standard S3_* variables).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface Store {
  /** Writes `bytes` at `key` (a path under the store root, e.g. `data/blobs/<sha>.json`). */
  put(key: string, bytes: Uint8Array | string, contentType: string): Promise<void>;
  describe(): string;
  /** Whether a file is already there. A content-named file that is skips its upload: it cannot have changed. */
  has?(key: string): Promise<boolean>;
}

export function localStore(root: string): Store {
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
  };
}

export function s3Store(bucket: string, prefix: string): Store {
  const client = new Bun.S3Client({
    bucket,
    endpoint: process.env.S3_ENDPOINT,
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
    region: process.env.S3_REGION ?? "auto",
  });
  return {
    async put(key, bytes, contentType) {
      await client.write(join(prefix, key), bytes, { type: contentType });
    },
    describe: () => `s3://${bucket}/${prefix}`,
    async has(key) {
      return client.exists(join(prefix, key));
    },
  };
}

export function storeFromUrl(url: string): Store {
  const u = new URL(url);
  if (u.protocol === "file:") return localStore(fileURLToPath(u));
  if (u.protocol === "s3:") return s3Store(u.hostname, u.pathname.replace(/^\//, ""));
  throw new Error(`unsupported ARTIFACT_STORE_URL ${url}: use file:///path or s3://bucket/prefix`);
}
