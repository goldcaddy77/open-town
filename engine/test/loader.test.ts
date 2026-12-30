import { describe, expect, test } from "bun:test";
import { loadTown } from "../src/loader";

const BASE = "https://x.test/data/";
const manifest = {
  schema: 1,
  town: { id: "t", slug: "t", name: "T" },
  release: { id: "r", seq: 1, created_at: "2026-01-01" },
  frame: { origin: { lon: 0, lat: 0, h_m: 0 }, working_srid: 3857, vertical_datum: "x" },
  chunk_size_m: 100,
  layers: [],
  attributes: {},
  areas: [
    {
      slug: "a",
      title: "A",
      bounds: [0, 0, 1, 1],
      outline: [],
      start_camera: { position: { e: 0, n: 0, u: 0 }, yaw_deg: 0 },
      chunks: ["c1"],
      default: true,
      listed: true,
    },
  ],
  chunks: [
    {
      id: "c1",
      bounds: [0, 0, 1, 1],
      layers: { buildings: { url: "blobs/c1.json", sha256: "0".repeat(64), bytes: 1, count: 0 } },
    },
  ],
  features: [],
  settings: {},
  attribution: [],
  packs: [],
};
const chunk = { features: [] };
const pointer = { manifest: { url: "blobs/m.json" } };
const html = () => new Response("<!doctype html><html></html>", { headers: { "content-type": "text/html" } });
const json = (o: unknown) => new Response(JSON.stringify(o));
const nap = async () => {};

function fake(chunkAnswers: Array<() => Response>, live: unknown = pointer) {
  const calls: Array<{ url: string; cache?: RequestCache }> = [];
  let n = 0;
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, cache: init?.cache });
    if (url.endsWith("live.json")) return json(live);
    if (url.endsWith("m.json")) return json(manifest);
    return (chunkAnswers[Math.min(n++, chunkAnswers.length - 1)] ?? html)();
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("loadTown retries", () => {
  test("a data file answered with HTML twice, then JSON, loads; retries use reload", async () => {
    const { f, calls } = fake([html, html, () => json(chunk)]);
    const r = await loadTown(BASE, "t", null, f, [1, 1, 1], nap);
    expect(r.area.slug).toBe("a");
    const asks = calls.filter((c) => c.url.endsWith("c1.json"));
    expect(asks.map((c) => c.cache)).toEqual([undefined, "reload", "reload"]);
  });

  test("a file that never becomes JSON fails with the usual message after the last retry", async () => {
    const { f, calls } = fake([html]);
    await expect(loadTown(BASE, "t", null, f, [1, 1], nap)).rejects.toThrow(/token '<'|not valid JSON/);
    expect(calls.filter((c) => c.url.endsWith("c1.json")).length).toBe(3);
  });

  test("a withdrawn town is asked for once", async () => {
    const { f, calls } = fake([], { withdrawn: true });
    await expect(loadTown(BASE, "t", null, f, [1, 1], nap)).rejects.toThrow("not published");
    expect(calls.length).toBe(1);
  });
});

describe("house models", () => {
  const spec = {
    v: 1,
    at: [0, 0],
    front_bearing_deg: 0,
    finishes: {},
    mesh: { url: "blobs/model.json", sha256: "0".repeat(64), bytes: 1 },
  };
  const withModel = { features: [{ properties: { _id: "b1", "house.model": spec } }] };
  /** The town loads; the model's file answers `missing` times with nothing. */
  const town = (missing: number) =>
    (async (url: string) => {
      if (url.endsWith("live.json")) return json(pointer);
      if (url.endsWith("m.json")) return json(manifest);
      if (url.endsWith("c1.json")) return json(withModel);
      return missing-- > 0 ? new Response("", { status: 404 }) : json({ glb: btoa("mesh") });
    }) as unknown as typeof fetch;

  test("a model's file comes with the town, tried again like any other file", async () => {
    const r = await loadTown(BASE, "t", null, town(1), [1, 1], nap);
    expect(new TextDecoder().decode(r.models.get("b1")!.glb)).toBe("mesh");
  });

  test("a model that never loads costs the town nothing but the model", async () => {
    const r = await loadTown(BASE, "t", null, town(99), [1, 1], nap);
    expect(r.models.size).toBe(0);
    expect(r.layers.get("buildings")).toHaveLength(1);
  });

  test("a model file that never answers is given up on, and the town opens", async () => {
    const quiet = (async (url: string) =>
      url.endsWith("model.json") ? new Promise(() => {}) : town(0)(url)) as unknown as typeof fetch;
    const r = await loadTown(BASE, "t", null, quiet, [1, 1], nap, 20);
    expect(r.models.size).toBe(0);
    expect(r.layers.get("buildings")).toHaveLength(1);
  });

  test("a missing model holds the town back about 3 seconds, one this page cannot draw not at all", async () => {
    const waited: number[] = [];
    const count = async (ms: number) => void waited.push(ms);
    await loadTown(BASE, "t", null, town(99), undefined, count);
    expect(waited).toEqual([1000, 2000]);
    waited.length = 0;
    const later = { ...spec, finishes: { wall: { color: "#ffffff", pattern: "thatch", title: "Wall" } } };
    const f = (async (url: string) => {
      if (url.endsWith("live.json")) return json(pointer);
      if (url.endsWith("m.json")) return json(manifest);
      return json({ features: [{ properties: { _id: "b1", "house.model": later } }] });
    }) as unknown as typeof fetch;
    const r = await loadTown(BASE, "t", null, f, undefined, count);
    expect(waited).toEqual([]);
    expect(r.models.size).toBe(0);
    expect(r.layers.get("buildings")).toHaveLength(1);
  });
});
