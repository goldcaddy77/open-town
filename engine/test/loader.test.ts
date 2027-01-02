import { describe, expect, test } from "bun:test";
import { PAGE_VERSION, packNodes } from "@opentown/contracts";
import { indexLinks, loadAreaIndex, loadTown, loadTownIndex } from "../src/loader";

const BASE = "https://x.test/data/";
const manifest = {
  schema: 1,
  town: { id: "t", slug: "t", name: "T" },
  release: { id: "r", seq: 1, created_at: "2026-01-01" },
  frame: { origin: { lon: 0, lat: 0, h_m: 0 }, working_srid: 3857, vertical_datum: "x" },
  chunk_size_m: 200,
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
const pointer = {
  town: "t",
  seq: 1,
  manifest: { url: "blobs/m.json", sha256: "0".repeat(64), bytes: 1 },
};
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
    const { f, calls } = fake([], { town: "t", withdrawn: true });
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

describe("ground", () => {
  const cell = (v: number) => ({
    v: 1,
    id: "0_0",
    e0: 0,
    n0: 0,
    cell_m: 100,
    cols: 2,
    rows: 2,
    unit_m: 0.01,
    data: packNodes(Int16Array.from([v, v, v, v]), 2, 2),
  });
  const withGround = {
    ...manifest,
    areas: [{ ...manifest.areas[0]!, chunks: ["0_0", "2_0"] }],
    chunks: [
      {
        ...manifest.chunks[0]!,
        id: "0_0",
        ground: { url: "blobs/g1.json", sha256: "0".repeat(64), bytes: 1 },
      },
      // A chunk with no features of its own, inside the area's box, there for its ground.
      {
        id: "1_0",
        bounds: [0, 0, 1, 1],
        layers: {},
        ground: { url: "blobs/g2.json", sha256: "0".repeat(64), bytes: 1 },
      },
    ],
  };
  const boxed = {
    ...withGround,
    areas: [{ ...manifest.areas[0]!, chunks: ["0_0", "2_0"] }],
    chunks: [
      ...withGround.chunks,
      { id: "5_0", bounds: [0, 0, 1, 1], layers: {}, ground: withGround.chunks[1]!.ground },
    ],
  };
  const served = (m: unknown) =>
    (async (url: string) => {
      if (url.endsWith("live.json")) return json(pointer);
      if (url.endsWith("m.json")) return json(m);
      if (url.endsWith("g1.json")) return json(cell(500));
      if (url.endsWith("g2.json")) return json({ ...cell(900), id: "1_0", e0: 100 });
      return json(chunk);
    }) as unknown as typeof fetch;

  test("a town with ground loads each chunk's heights, its own and the ground-only ones", async () => {
    const r = await loadTown(BASE, "t", null, served(withGround), [1], nap);
    expect(r.ground.map((g) => g.id)).toEqual(["0_0", "1_0"]);
    expect(r.ground[0]!.h[0]).toBeCloseTo(5, 6);
  });

  test("an area loads the ground chunks in the box round its chunks, and none outside it", async () => {
    const r = await loadTown(BASE, "t", null, served(boxed), [1], nap);
    expect(r.ground.map((g) => g.id)).toEqual(["0_0", "1_0"]);
  });

  test("a town with no ground loads none", async () => {
    expect((await loadTown(BASE, "t", null, served(manifest), [1], nap)).ground).toEqual([]);
  });
});

describe("one feature per id", () => {
  test("a boundary pole in two chunks keeps the copy with more wire spans, whichever chunk comes first", async () => {
    const pole = (spans: string[]) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [0, 0] },
      properties: { _id: "p1", "wire.spans": Object.fromEntries(spans.map((k) => [k, 1])) },
    });
    const files: Record<string, unknown> = {
      "a.json": { features: [pole(["h1"])] },
      "b.json": { features: [pole(["h1", "h2"])] },
    };
    const m = {
      ...manifest,
      areas: [{ ...manifest.areas[0]!, chunks: ["c1", "c2"] }],
      chunks: [
        {
          ...manifest.chunks[0]!,
          layers: { poles: { url: "blobs/a.json", sha256: "0".repeat(64), bytes: 1, count: 1 } },
        },
        {
          ...manifest.chunks[0]!,
          id: "c2",
          layers: { poles: { url: "blobs/b.json", sha256: "0".repeat(64), bytes: 1, count: 1 } },
        },
      ],
    };
    const f = (async (url: string) => {
      if (url.endsWith("live.json")) return json(pointer);
      if (url.endsWith("m.json")) return json(m);
      return json(files[url.split("/").pop()!]);
    }) as unknown as typeof fetch;
    const r = await loadTown(BASE, "t", null, f, [1, 1, 1], nap);
    const list = r.layers.get("poles")!;
    expect(list.length).toBe(1);
    expect(Object.keys(list[0]!.properties["wire.spans"] as object)).toEqual(["h1", "h2"]);
  });
});

describe("a wider area", () => {
  const bareChunk = (id: string) => ({
    id,
    bounds: [0, 0, 1, 1],
    layers: { buildings: { url: `blobs/${id}.json`, sha256: "0".repeat(64), bytes: 1, count: 0 } },
  });
  const wideIds = Array.from({ length: 70 }, (_, i) => `${i + 10}_0`);
  const wideArea = {
    ...manifest.areas[0]!,
    slug: "whole",
    default: false,
    chunks: ["c1", ...wideIds],
  };
  const pyramid = { url: "blobs/p.json", sha256: "0".repeat(64), bytes: 1 };
  /** Serves a release; every file asked for is recorded. */
  const serve = (release: unknown, files: Record<string, unknown> = {}) => {
    const asked: string[] = [];
    const f = (async (url: string) => {
      asked.push(url);
      if (url.endsWith("live.json")) return json(pointer);
      if (url.endsWith("m.json")) return json(release);
      for (const [name, body] of Object.entries(files)) if (url.endsWith(name)) return json(body);
      return json(chunk);
    }) as unknown as typeof fetch;
    return { f, asked };
  };
  // What a publish makes of the same town with a wide area: the small area's chunk entries stay in the release's own
  // index, and the wide area's own entries are in a file of its own.
  const withWide = {
    ...manifest,
    pyramid,
    areas: [
      ...manifest.areas,
      { ...wideArea, index: { url: "blobs/wide.json", sha256: "0".repeat(64), bytes: 1 } },
    ],
  };
  const wideIndex = wideIds.map(bareChunk);

  test("the whole town never fetches its chunks: it is drawn from its tile pyramid", async () => {
    const { f, asked } = serve(withWide);
    const r = await loadTown(BASE, "t", "whole", f, [1], nap);
    expect(r.streamed).toBe(true);
    expect(r.layers.size + r.models.size + r.ground.length).toBe(0);
    // The pointer and the release manifest, and nothing else.
    expect(asked.map((u) => u.split("/").pop())).toEqual(["live.json", "m.json"]);
  });

  test("a small area and the whole town open through the same path, and the small one asks for no more files", async () => {
    const whole = serve(withWide);
    const wholeTown = await loadTown(BASE, "t", "whole", whole.f, [1], nap);
    const small = serve(withWide);
    const smallArea = await loadTown(BASE, "t", "a", small.f, [1], nap);
    expect(wholeTown.streamed).toBe(true);
    expect(smallArea.streamed).toBe(true);
    // Each keeps its own area, so the page opens at that area's start camera and inside its edge.
    expect(smallArea.area.slug).toBe("a");
    expect(wholeTown.area.slug).toBe("whole");
    expect(smallArea.layers.size + smallArea.models.size + smallArea.ground.length).toBe(0);
    expect(small.asked.length).toBeLessThanOrEqual(whole.asked.length);
    expect(small.asked.map((u) => u.split("/").pop())).toEqual(["live.json", "m.json"]);
    // A small area's first download does not grow with a wider area: only the area list does, by its entry.
    const alone = await loadTown(BASE, "t", "a", serve({ ...manifest, pyramid }).f, [1], nap);
    expect(smallArea.bytes - alone.bytes).toBe(JSON.stringify(withWide.areas[1]).length + 1);
  });

  test("a small area of a town cut in other squares opens whole, as no full street would stream there; its whole town still streams", async () => {
    const other = serve({ ...withWide, chunk_size_m: 120 }, { "wide.json": wideIndex });
    const small = await loadTown(BASE, "t", "a", other.f, [1], nap);
    expect(small.streamed).toBe(false);
    expect(small.layers.has("buildings")).toBe(true);
    expect((await loadTown(BASE, "t", "whole", other.f, [1], nap)).streamed).toBe(true);
  });

  test("a small area with a dock in it streams like any other: rowing reads its pond on the tap", async () => {
    const docked = serve({
      ...withWide,
      features: [{ id: "row", settings: {} }],
      settings: { "row.start_points": [{ lon: 0.5, lat: 0.5 }] },
    });
    expect((await loadTown(BASE, "t", "a", docked.f, [1], nap)).streamed).toBe(true);
  });

  test("a wide area with no tile pyramid reads its own chunk index and loads its chunks", async () => {
    const noPyramid = { ...withWide, pyramid: undefined };
    const { f, asked } = serve(noPyramid, { "wide.json": wideIndex });
    const r = await loadTown(BASE, "t", "whole", f, [1], nap);
    expect(r.streamed).toBe(false);
    expect(asked.some((u) => u.endsWith("wide.json"))).toBe(true);
    // The area's 70 chunks in its own index, and the small area's chunk from the release's index.
    expect(
      asked.filter((u) => u.includes("blobs/") && u.endsWith(".json") && /\/(c1|\d+_0)\.json$/.test(u))
        .length,
    ).toBe(71);
  });

  test("an area index of a shape the page does not know asks for a reload, without retrying", async () => {
    const { f } = serve({ ...withWide, pyramid: undefined }, { "wide.json": { cells: [] } });
    await expect(loadTown(BASE, "t", "whole", f, [1], nap)).rejects.toMatchObject({ name: "PageOutOfDate" });
  });

  test("the area's own index is read by grid cell, with the release's entries first, and names every file a street may ask for", async () => {
    const { f } = serve(withWide, { "wide.json": [...wideIndex, bareChunk("10_0@later")] });
    const loadedWide = await loadTown(BASE, "t", "whole", f, [1], nap);
    const index = await loadAreaIndex(BASE, withWide as never, loadedWide.area, f);
    // c1 from the release's own index, the wide area's cells from its file; a later area's entry shares its cell.
    expect(index.get("c1")?.map((c) => c.id)).toEqual(["c1"]);
    expect(index.get("10_0")?.map((c) => c.id)).toEqual(["10_0", "10_0@later"]);
    expect(index.size).toBe(71);
    const links = indexLinks(BASE, index);
    expect(links).toContain(`${BASE}blobs/10_0.json`);
    expect(links).toContain(`${BASE}blobs/10_0@later.json`);
    // The release's entry for a chunk another area owns keeps its ground but never its layer files.
    const other = {
      ...withWide,
      chunks: [
        { ...bareChunk("c1"), ground: { url: "blobs/g.json", sha256: "0".repeat(64), bytes: 1 } },
        bareChunk("c2"),
      ],
    };
    const shared = await loadAreaIndex(
      BASE,
      { ...other, areas: [{ ...withWide.areas[0]!, chunks: ["c1"] }] } as never,
      { ...withWide.areas[0]!, chunks: ["c1"] } as never,
      f,
    );
    expect(Object.keys(shared.get("c1")![0]!.layers)).toEqual(["buildings"]);
    expect(Object.keys(shared.get("c2")![0]!.layers)).toEqual([]);
    expect(shared.get("c1")![0]!.ground?.url).toBe("blobs/g.json");
    // An area with no index of its own reads the release's alone.
    const small = await loadAreaIndex(BASE, withWide as never, withWide.areas[0] as never, f);
    expect([...small.keys()]).toEqual(["c1"]);
  });
});

describe("the index the full streets are built from", () => {
  const entry = (id: string) => ({
    id,
    bounds: [0, 0, 1, 1],
    layers: { buildings: { url: `blobs/${id}.json`, sha256: "0".repeat(64), bytes: 1, count: 0 } },
  });
  const wideIndex = [entry("c1@w"), entry("10_0")];
  const release = {
    ...manifest,
    areas: [
      ...manifest.areas,
      {
        ...manifest.areas[0]!,
        slug: "whole",
        default: false,
        chunks: ["c1", "c1@w", "10_0"],
        index: { url: "blobs/wide.json", sha256: "0".repeat(64), bytes: 1 },
      },
    ],
  };
  const serve = (async (url: string) => json(url.endsWith("wide.json") ? wideIndex : manifest)) as never;

  test("holds what a wider area publishes in a square it shares with a small one, and the squares only it holds", async () => {
    const town = await loadTownIndex(BASE, release as never, serve);
    // The square of the small area's own chunk also holds the wide area's; the wide area's own square is there too.
    expect(town.get("c1")?.map((c) => [c.id, Object.keys(c.layers)])).toEqual([
      ["c1", ["buildings"]],
      ["c1@w", ["buildings"]],
    ]);
    expect(town.get("10_0")?.map((c) => Object.keys(c.layers))).toEqual([["buildings"]]);
    // The small area's own index, which the streets used to be built from, lacks both.
    const small = await loadAreaIndex(BASE, release as never, release.areas[0] as never, serve);
    expect(small.get("c1")?.map((c) => c.id)).toEqual(["c1"]);
    expect(small.has("10_0")).toBe(false);
  });

  test("a release with no wide area reads no index file and is the release's own list", async () => {
    const asked: string[] = [];
    const f = (async (u: string) => {
      asked.push(u);
      return json([]);
    }) as never;
    const town = await loadTownIndex(BASE, manifest as never, f);
    expect([...town.keys()]).toEqual(["c1"]);
    expect(asked).toEqual([]);
  });
});

describe("loadTown page gate", () => {
  const load = (live: unknown, answers: { manifest?: unknown } = {}) => {
    const asked: string[] = [];
    const f = (async (url: string) => {
      asked.push(url);
      if (url.endsWith("live.json")) return json(live);
      if (url.endsWith("m.json")) return json(answers.manifest ?? manifest);
      return json(chunk);
    }) as unknown as typeof fetch;
    return { run: () => loadTown(BASE, "t", null, f, [1, 1], nap), asked };
  };

  test("a pointer that needs a newer page asks for a reload and fetches nothing else", async () => {
    const t = load({ ...pointer, min_page: PAGE_VERSION + 1 });
    await expect(t.run()).rejects.toMatchObject({
      name: "PageOutOfDate",
      message: expect.stringContaining("Reload"),
    });
    expect(t.asked.map((u) => u.split("/").pop())).toEqual(["live.json"]);
  });

  test("a manifest of a shape the page does not know asks for a reload, without retrying or using an older release", async () => {
    const t = load(pointer, { manifest: { schema: 99 } });
    await expect(t.run()).rejects.toMatchObject({ name: "PageOutOfDate" });
    expect(t.asked.map((u) => u.split("/").pop())).toEqual(["live.json", "m.json"]);
  });

  test("a pointer of a shape the page does not know asks for a reload, without retrying", async () => {
    for (const odd of [{ town: "t", v: 2 }, null, "x"]) {
      const t = load(odd);
      await expect(t.run()).rejects.toMatchObject({ name: "PageOutOfDate" });
      expect(t.asked.map((u) => u.split("/").pop())).toEqual(["live.json"]);
    }
  });

  test("a pointer that needs a newer page is refused before its shape is looked at", async () => {
    await expect(load({ v: 2, min_page: PAGE_VERSION + 1 }).run()).rejects.toMatchObject({
      name: "PageOutOfDate",
    });
  });

  test("a pointer for this page or an older one loads", async () => {
    await expect(load({ ...pointer, min_page: PAGE_VERSION }).run()).resolves.toBeDefined();
    await expect(load(pointer).run()).resolves.toBeDefined();
  });
});
