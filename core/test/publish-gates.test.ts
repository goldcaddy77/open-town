// The checks between a finished release and `live.json`, and the page's side of the page-version gate. No database.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LivePointer, MIN_PAGE_FOR_DATA, PAGE_VERSION } from "@opentown/contracts";
import {
  assertNewerThanLive,
  assertPageCanRead,
  assertReadBack,
  livePageFromSite,
  liveText,
  PublishRefused,
  readLive,
  withdrawnText,
} from "../src/publish/live";
import { localStore, sha256Of } from "../src/store";

const ref = { url: "blobs/m.json", sha256: "0".repeat(64), bytes: 1 };
const refused = async (p: Promise<unknown> | (() => unknown), why: PublishRefused["why"]) => {
  const err = await (typeof p === "function" ? Promise.resolve().then(p) : p).then(
    () => null,
    (e) => e,
  );
  expect(err).toBeInstanceOf(PublishRefused);
  expect((err as PublishRefused).why).toBe(why);
};

test("the live file names the oldest page that reads it, and the page ships at least that version", () => {
  const pointer = LivePointer.parse(JSON.parse(liveText("t", 3, ref, 9)));
  expect("seq" in pointer && pointer.min_page).toBe(MIN_PAGE_FOR_DATA);
  expect(LivePointer.parse(JSON.parse(withdrawnText("t")))).toMatchObject({
    withdrawn: true,
    min_page: MIN_PAGE_FOR_DATA,
  });
  expect(PAGE_VERSION).toBeGreaterThanOrEqual(MIN_PAGE_FOR_DATA);
});

test("a release that is not newer than the live one is refused; a first or a withdrawn town is fine", async () => {
  const live = (seq: number) => ({ town: "t", seq, manifest: ref });
  await refused(() => assertNewerThanLive(live(5), 5), "not_newer");
  await refused(() => assertNewerThanLive(live(5), 4), "not_newer");
  expect(() => assertNewerThanLive(live(5), 6)).not.toThrow();
  expect(() => assertNewerThanLive(null, 1)).not.toThrow();
  expect(() => assertNewerThanLive({ town: "t", withdrawn: true }, 1)).not.toThrow();
});

test("going live is refused when the live page is older, unversioned or cannot be read", async () => {
  await refused(
    assertPageCanRead(async () => MIN_PAGE_FOR_DATA - 1, MIN_PAGE_FOR_DATA),
    "page_too_old",
  );
  await refused(
    assertPageCanRead(async () => undefined, MIN_PAGE_FOR_DATA),
    "page_too_old",
  );
  await refused(
    assertPageCanRead(async () => {
      throw new Error("HTTP 503");
    }),
    "page_unknown",
  );
  await assertPageCanRead(async () => MIN_PAGE_FOR_DATA, MIN_PAGE_FOR_DATA);
  await assertPageCanRead(undefined);
});

test("the live page version is read from the site's version.json", async () => {
  const site = (body: unknown, status = 200) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  expect(await livePageFromSite("https://s.test", site({ sha: "a", page: 4 }))()).toBe(4);
  expect(await livePageFromSite("https://s.test/", site({ sha: "a" }))()).toBeUndefined();
  await expect(livePageFromSite("https://s.test", site({}, 500))()).rejects.toThrow(/HTTP 500/);
});

test("every new file must read back under its own hash: a missing or changed file stops the flip", async () => {
  const dir = mkdtempSync(join(tmpdir(), "opentown-gates-"));
  try {
    const store = localStore(dir);
    await store.put("data/blobs/ok.json", "good", "application/json");
    await store.put("data/blobs/bad.json", "changed", "application/json");
    const good = { key: "data/blobs/ok.json", hash: sha256Of("good") };
    await assertReadBack(store, [good]);
    await refused(
      assertReadBack(store, [good, { key: "data/blobs/bad.json", hash: sha256Of("written") }]),
      "read_back",
    );
    await refused(
      assertReadBack(store, [good, { key: "data/blobs/gone.json", hash: sha256Of("x") }]),
      "read_back",
    );
    await refused(assertReadBack({ put: async () => {}, describe: () => "blind" }, [good]), "read_back");
    await assertReadBack(store, []);
    expect(await readLive(store, "t")).toBeNull();
    writeFileSync(join(dir, "data/t-live.txt"), "x");
    await store.put("data/t/live.json", "not json", "application/json");
    expect(await readLive(store, "t")).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
