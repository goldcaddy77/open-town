// The round map's own reader of a streamed town's outlines: which squares it reads, in what order, how many at once,
// that a square is read once, and that the map fills in as files arrive.
import { expect, test } from "bun:test";
import type { ChunkIndex, ReleaseManifest } from "@opentown/contracts";
import { TownOutlines } from "../src/streaming/outlines";
import type { StreetFiles } from "../src/streaming/street";

const SIZE = 200;
const manifest = {
  layers: [
    { key: "roads", render: { recipe: "ribbon" } },
    { key: "houses", render: { recipe: "building" } },
    { key: "poles", render: { recipe: "point" } },
  ],
} as unknown as ReleaseManifest;

/** A grid of squares `side` across, each with a road, a house and a pole file. */
function town(side: number) {
  const index = new Map<string, ChunkIndex[]>();
  for (let i = 0; i < side; i++)
    for (let j = 0; j < side; j++)
      index.set(`${i}_${j}`, [
        {
          id: `${i}_${j}@a`,
          layers: {
            roads: { url: `r/${i}_${j}.json` },
            houses: { url: `h/${i}_${j}.json` },
            poles: { url: `p/${i}_${j}.json` },
          },
        } as unknown as ChunkIndex,
      ]);
  const reads: string[] = [];
  const gates: (() => void)[] = [];
  let open = 0;
  let mostOpen = 0;
  let held = true;
  const files: StreetFiles = {
    manifest,
    frame: null as never,
    base: "http://x/",
    index,
    json: async (url) => {
      reads.push(url);
      open++;
      mostOpen = Math.max(mostOpen, open);
      if (held) await new Promise<void>((r) => gates.push(r));
      open--;
      const [, name] = url.replace("http://x/", "").split("/");
      const [i, j] = name!.replace(".json", "").split("_").map(Number) as [number, number];
      const at = [i * SIZE + 50, j * SIZE + 50] as [number, number];
      const kind = url.includes("/r/") ? "road" : "house";
      return {
        features: [
          kind === "road"
            ? {
                type: "Feature",
                geometry: { type: "LineString", coordinates: [at, [at[0] + 20, at[1]]] },
                properties: {},
              }
            : {
                type: "Feature",
                geometry: {
                  type: "Polygon",
                  coordinates: [[at, [at[0] + 9, at[1]], [at[0] + 9, at[1] + 9], at]],
                },
                properties: {},
              },
        ],
      };
    },
  };
  return {
    files,
    reads,
    mostOpen: () => mostOpen,
    release() {
      held = false;
      for (const g of gates.splice(0)) g();
    },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 10));
const make = (t: ReturnType<typeof town>, changed = () => {}) =>
  new TownOutlines({ files: async () => t.files, size: SIZE, toLocal: (lon, lat) => [lon, lat], changed });

test("walking, it reads every square the disc touches, and reaches the full radius from a square's corner", async () => {
  const t = town(20);
  t.release();
  const o = make(t);
  // 20 m inside a square's south-west corner: 200 m east and north reaches the next square over.
  o.need({ e: 20, n: 20, radiusM: 200 });
  await settle();
  const squares = new Set(t.reads.map((u) => u.split("/").pop()));
  // The disc spans -180 to 220 m each way: squares 0 and 1 exist there (the grid starts at 0), and none is past 220 m.
  expect([...squares].sort()).toEqual(["0_0.json", "0_1.json", "1_0.json", "1_1.json"]);
  // Only the layers the map draws are read: no poles.
  expect(t.reads.some((u) => u.includes("/p/"))).toBe(false);
  expect(o.shapes().roads.length).toBe(4);
  expect(o.shapes().buildings.length).toBe(4);
});

test("overhead, every square is read, nearest the walker first, a few files at a time, once each", async () => {
  const t = town(10);
  const o = make(t);
  o.need({ e: 1900, n: 1900, radiusM: 10 });
  await settle();
  o.need("whole");
  o.need("whole");
  await settle();
  // Nothing has arrived yet: the map is empty, not waiting.
  expect(o.shapes()).toEqual({ roads: [], buildings: [], water: [] });
  t.release();
  await settle();
  expect(o.shapes().roads.length).toBe(100);
  expect(t.reads.length).toBe(200);
  expect(new Set(t.reads).size).toBe(200);
  expect(t.mostOpen()).toBeLessThanOrEqual(8);
  expect(t.reads[0]).toContain("9_9");
});

test("the map is told as each square arrives, and keeps what it has when the disc moves on", async () => {
  const t = town(6);
  t.release();
  let told = 0;
  const o = make(t, () => told++);
  o.need({ e: 100, n: 100, radiusM: 10 });
  await settle();
  const first = o.revision;
  expect(first).toBe(1);
  expect(told).toBe(1);
  const same = o.shapes();
  expect(o.shapes()).toBe(same);
  o.need({ e: 1100, n: 1100, radiusM: 10 });
  await settle();
  expect(o.revision).toBe(2);
  expect(o.shapes().roads.length).toBe(2);
  // Coming back reads nothing again.
  const reads = t.reads.length;
  o.need({ e: 100, n: 100, radiusM: 10 });
  await settle();
  expect(t.reads.length).toBe(reads);
});

test("a square that cannot be read is reported and left out; the others still come", async () => {
  const t = town(2);
  t.release();
  const inner = t.files.json;
  t.files.json = (u) => (u.includes("1_0") ? Promise.reject(new Error("gone")) : inner(u));
  const errors: string[] = [];
  const o = new TownOutlines({
    files: async () => t.files,
    size: SIZE,
    toLocal: (lon, lat) => [lon, lat],
    changed() {},
    onError: (_e, cell) => errors.push(cell),
  });
  o.need("whole");
  await settle();
  expect(errors).toEqual(["1_0"]);
  expect(o.shapes().roads.length).toBe(3);
});

test("an index that cannot be read is reported, and the next ask tries again", async () => {
  const t = town(2);
  t.release();
  let tries = 0;
  const errors: string[] = [];
  const o = new TownOutlines({
    files: async () => {
      if (tries++ === 0) throw new Error("offline");
      return t.files;
    },
    size: SIZE,
    toLocal: (lon, lat) => [lon, lat],
    changed() {},
    onError: (_e, cell) => errors.push(cell),
  });
  o.need({ e: 10, n: 10, radiusM: 50 });
  await settle();
  expect(errors).toEqual(["index"]);
  o.need({ e: 10, n: 10, radiusM: 50 });
  await settle();
  expect(o.shapes().roads.length).toBe(1);
});
