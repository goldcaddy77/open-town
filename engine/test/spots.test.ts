// A link that names only a building: the page asks where it stands from one small file of the release, and only
// then. A hidden building is in no file, so its link reads as an id that never existed.
import { expect, test } from "bun:test";
import { spotOf, spotShards } from "../../core/src/publish/spots";
import { loadPyramid } from "../src/loader";

const BASE = "https://town.test/data/";
const ref = (name: string) => ({ url: `blobs/${name}.json`, sha256: name.padEnd(64, "0"), bytes: 1 });

/** A release whose pyramid lists the given spot files; returns what was asked for. */
function town(spots: { chars: number; files: Record<string, unknown> } | null) {
  const files = new Map<string, string>();
  const asked: string[] = [];
  const shards: Record<string, ReturnType<typeof ref>> = {};
  for (const [key, body] of Object.entries(spots?.files ?? {})) {
    shards[key] = ref(`spots-${key || "all"}`);
    files.set(`${BASE}${shards[key]!.url}`, JSON.stringify(body));
  }
  files.set(`${BASE}town/live.json`, JSON.stringify({ town: "town", seq: 1, manifest: ref("release") }));
  files.set(
    `${BASE}${ref("release").url}`,
    JSON.stringify({
      schema: 1,
      town: { id: "t", slug: "town", name: "T" },
      release: { id: "r", seq: 1, created_at: "2026-01-01" },
      frame: { origin: { lon: 0, lat: 0, h_m: 0 }, working_srid: 3857, vertical_datum: "x" },
      chunk_size_m: 200,
      layers: [],
      attributes: {},
      areas: [],
      chunks: [],
      features: [],
      settings: {},
      attribution: [],
      packs: [],
      pyramid: ref("pyramid"),
    }),
  );
  files.set(
    `${BASE}${ref("pyramid").url}`,
    JSON.stringify({
      schema: "pyramid.v1",
      format_version: 1,
      min_engine_version: 1,
      origin_enu_f64: [0, 0, 0],
      high_water_seq: 1,
      chunk_m: 200,
      superchunk_m: 800,
      world_events: [],
      tileset: ref("tileset"),
      first_view: { radius_m: 0, files: 0, urls: [] },
      superchunks: [],
      ...(spots ? { spots: { chars: spots.chars, shards } } : {}),
    }),
  );
  const fetcher = (async (url: string | URL | Request) => {
    asked.push(String(url));
    const body = files.get(String(url));
    return body === undefined ? new Response("missing", { status: 404 }) : new Response(body);
  }) as typeof fetch;
  return { fetcher, asked };
}

test("a page that is asked for no spot fetches no spot file, and a spot is read from one file, once", async () => {
  const t = town({ chars: 1, files: { a: { "a-1": [500, 900], "a-2": [10, 20] }, b: { "b-1": [3, 4] } } });
  const pyramid = (await loadPyramid(BASE, "town", t.fetcher))!;
  expect(t.asked.filter((u) => u.includes("spots-"))).toEqual([]);
  expect(await pyramid.spotOf("a-1")).toEqual([500, 900]);
  expect(await pyramid.spotOf("a-2")).toEqual([10, 20]);
  expect(t.asked.filter((u) => u.includes("spots-"))).toEqual([`${BASE}blobs/spots-a.json`]);
});

test("an id in no file, in a file that is not listed, or named like an object's own key gets null, the same for each", async () => {
  const t = town({ chars: 1, files: { a: { "a-1": [1, 2] } } });
  const pyramid = (await loadPyramid(BASE, "town", t.fetcher))!;
  expect(await pyramid.spotOf("a-hidden")).toBeNull();
  expect(await pyramid.spotOf("z-1")).toBeNull();
  expect(await pyramid.spotOf("")).toBeNull();
  expect(await pyramid.spotOf("toString")).toBeNull();
  expect(await (await loadPyramid(BASE, "town", town(null).fetcher))!.spotOf("a-1")).toBeNull();
});

test("a spot file that fails to load is asked for again by the next link", async () => {
  const t = town({ chars: 0, files: { "": { "x-1": [7, 8] } } });
  const pyramid = (await loadPyramid(BASE, "town", t.fetcher))!;
  const broken = (await loadPyramid(BASE, "town", (async (u: string | URL | Request) =>
    String(u).includes("spots-") ? new Response("no", { status: 500 }) : t.fetcher(u)) as typeof fetch))!;
  await expect(broken.spotOf("x-1")).rejects.toThrow("500");
  await expect(broken.spotOf("x-1")).rejects.toThrow("500");
  expect(await pyramid.spotOf("x-1")).toEqual([7, 8]);
});

test("the spot of a building is the middle of its first outline in whole metres, and none without one", () => {
  expect(
    spotOf([
      [
        [0, 0],
        [10, 0],
        [10, 5],
        [0, 5],
      ],
    ]),
  ).toEqual([5, 3]);
  expect(spotOf([])).toBeNull();
  expect(spotOf([[]])).toBeNull();
});

test("spots split by the shortest id prefix that keeps every file under the limit, none dropped", () => {
  const ids = Array.from(
    { length: 400 },
    (_, i) => `${(i % 16).toString(16)}${i.toString(16).padStart(7, "0")}-aaaa`,
  );
  const spots = new Map(ids.map((id, i): [string, [number, number]] => [id, [i, -i]]));
  const whole = spotShards(spots, 1e9);
  expect(whole.chars).toBe(0);
  expect([...whole.shards.keys()]).toEqual([""]);
  const limit = 3000;
  const split = spotShards(spots, limit);
  expect(split.chars).toBeGreaterThan(0);
  const sizes = [...split.shards.values()].map((f) => JSON.stringify(f).length);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(limit);
  expect([...split.shards.values()].reduce((n, f) => n + Object.keys(f).length, 0)).toBe(400);
  // One fewer character would have been over the limit.
  expect(
    Math.max(...[...spotShards(spots, 1e9).shards.values()].map((f) => JSON.stringify(f).length)),
  ).toBeGreaterThan(limit);
  expect(spotShards(new Map()).shards.size).toBe(0);
});
