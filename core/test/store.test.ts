// The store writes, reads, lists and deletes, and sets the headers the site sets. No database.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BLOB_MAX_AGE_S, headersFor, LIVE_MAX_AGE_S, localStore, type S3Like, s3Store } from "../src/store";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), "opentown-store-"));
  dirs.push(d);
  return d;
};
const text = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null);

test("a folder store reads back what it wrote, lists by prefix, and deletes (a missing file is no error)", async () => {
  const s = localStore(scratch());
  await s.put("data/blobs/a.json", "A", "application/json");
  await s.put("data/blobs/b.bin", new Uint8Array([1, 2]), "application/octet-stream");
  await s.put("data/t/live.json", "L", "application/json");
  expect(text(await s.get!("data/blobs/a.json"))).toBe("A");
  expect(await s.get!("data/blobs/none.json")).toBeNull();
  expect(await s.list!("data/blobs/")).toEqual(["data/blobs/a.json", "data/blobs/b.bin"]);
  expect(await s.list!("nothing/")).toEqual([]);
  await s.delete!("data/blobs/a.json");
  await s.delete!("data/blobs/a.json");
  expect(await s.has!("data/blobs/a.json")).toBe(false);
  expect(await s.list!("data/")).toEqual(["data/blobs/b.bin", "data/t/live.json"]);
});

test("headers: the live files are short, every other file is bounded, all are cross-origin and nosniff", () => {
  for (const key of ["data/town/live.json", "data/towns.json"])
    expect(headersFor(key)["Cache-Control"]).toBe(`public, max-age=${LIVE_MAX_AGE_S}`);
  for (const key of ["data/blobs/x.json", "data/blobs/x.bin"]) {
    const h = headersFor(key);
    expect(h["Cache-Control"]).toBe(`public, max-age=${BLOB_MAX_AGE_S}`);
    expect(h["Cache-Control"]).not.toContain("immutable");
  }
  expect(BLOB_MAX_AGE_S).toBeGreaterThan(LIVE_MAX_AGE_S);
  expect(headersFor("version.json")["Cache-Control"]).toBe("no-store");
  expect(headersFor("data/blobs/x.json")["Access-Control-Allow-Origin"]).toBe("*");
  expect(headersFor("data/blobs/x.json")["X-Content-Type-Options"]).toBe("nosniff");
  expect(headersFor("data/blobs/x.json")["X-Robots-Tag"]).toBeUndefined();
  expect(headersFor("data/blobs/x.json", { noindex: true })["X-Robots-Tag"]).toBe("noindex, nofollow");
});

/** A bucket held in memory, with a page size of two so listing must follow the pages. */
function fakeBucket() {
  const files = new Map<string, Uint8Array>();
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const client: S3Like = {
    write: async () => {},
    exists: async (p) => files.has(p),
    file: (p) => ({ bytes: async () => files.get(p)! }),
    delete: async (p) => void files.delete(p),
    list: async ({ prefix, startAfter }) => {
      const keys = [...files.keys()]
        .filter((k) => k.startsWith(prefix) && (!startAfter || k > startAfter))
        .sort();
      return { contents: keys.slice(0, 2).map((key) => ({ key })), isTruncated: keys.length > 2 };
    },
    presign: (p) => `https://bucket.test/${p}?signed`,
  };
  const send = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string> });
    files.set(new URL(url).pathname.slice(1), new TextEncoder().encode(String(init.body)));
    return new Response(null, { status: 200 });
  }) as unknown as typeof fetch;
  return { client, send, sent, files };
}

test("a bucket store sends each file with its headers, pages through a listing, and deletes", async () => {
  const b = fakeBucket();
  const s = s3Store("bkt", "pre", { client: b.client, send: b.send, noindex: true });
  for (const k of ["data/blobs/1.json", "data/blobs/2.json", "data/blobs/3.json"])
    await s.put(k, k, "application/json");
  await s.put("data/t/live.json", "L", "application/json");
  const live = b.sent.find((x) => x.url.includes("live.json"))!;
  expect(live.headers["Cache-Control"]).toBe(`public, max-age=${LIVE_MAX_AGE_S}`);
  expect(live.headers["Access-Control-Allow-Origin"]).toBe("*");
  expect(live.headers["X-Robots-Tag"]).toBe("noindex, nofollow");
  expect(live.headers["Content-Type"]).toBe("application/json");
  expect(b.sent[0]!.headers["Cache-Control"]).toBe(`public, max-age=${BLOB_MAX_AGE_S}`);
  // Three blobs over a page of two: all three come back, without the prefix.
  expect(await s.list!("data/blobs/")).toEqual([
    "data/blobs/1.json",
    "data/blobs/2.json",
    "data/blobs/3.json",
  ]);
  expect(text(await s.get!("data/t/live.json"))).toBe("L");
  expect(await s.get!("data/none.json")).toBeNull();
  await s.delete!("data/blobs/2.json");
  expect(await s.has!("data/blobs/2.json")).toBe(false);
});

test("a bucket that refuses a write fails the write", async () => {
  const b = fakeBucket();
  const s = s3Store("bkt", "", {
    client: b.client,
    send: (async () => new Response(null, { status: 403 })) as unknown as typeof fetch,
  });
  await expect(s.put("data/x.json", "x", "application/json")).rejects.toThrow(/HTTP 403/);
});

test("listing the root of a bucket store: no prefix sees every key, a prefix sees only its own folder", async () => {
  const bare = fakeBucket();
  const none = s3Store("bkt", "", { client: bare.client, send: bare.send });
  await none.put("data/blobs/1.json", "1", "application/json");
  expect(await none.list!("")).toEqual(["data/blobs/1.json"]);
  expect(none.describe()).toBe("s3://bkt/");

  const b = fakeBucket();
  b.files.set("pre2/data/x.json", new Uint8Array());
  for (const prefix of ["pre", "pre/", "/pre"]) {
    const s = s3Store("bkt", prefix, { client: b.client, send: b.send });
    await s.put("data/y.json", "y", "application/json");
    expect(await s.list!("")).toEqual(["data/y.json"]);
    expect(await s.has!("data/y.json")).toBe(true);
  }
});
