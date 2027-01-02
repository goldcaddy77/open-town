// Rowing on a streamed town's pond: the whole outline is read on the tap (`readPond`), and the boat floats only
// where that outline says there is water. The pond is invented: 100 m wide, 600 m long, across four squares of 200 m,
// with an island in the middle, filed under the one square of its middle, two squares from where the boat starts.
import { expect, test } from "bun:test";
import { projector } from "@opentown/contracts";
import { readPond } from "@opentown/engine";
import { BOAT, boatAt, stepBoat, stepOnWater } from "../src/boat";
import { floatsAt } from "../src/shore";

const frame = projector({ lon: 174.7805, lat: -41.2905, h_m: 0 });
const lonLat = (e: number, n: number): [number, number] =>
  frame.toLonLat(e, n, 0).slice(0, 2) as [number, number];
const ring = (e0: number, n0: number, e1: number, n1: number) =>
  [
    [e0, n0],
    [e0, n1],
    [e1, n1],
    [e1, n0],
    [e0, n0],
  ].map(([e, n]) => lonLat(e!, n!));

const POND = { e: [-50, 50], n: [50, 650] } as const;
const ISLAND = { e: [-10, 10], n: [300, 340] } as const;
const pondFeature = {
  type: "Feature",
  geometry: {
    type: "Polygon",
    coordinates: [
      ring(POND.e[0], POND.n[0], POND.e[1], POND.n[1]),
      ring(ISLAND.e[0], ISLAND.n[0], ISLAND.e[1], ISLAND.n[1]),
    ],
  },
  properties: { _id: "pond-1", _kind: "pond", _p: {} },
};

/** A town of one layer of water, its file filed under the square `0_1` (the pond's middle is at n = 350). */
function town(overrides: { json?: (url: string) => Promise<unknown> } = {}) {
  const asked: string[] = [];
  const files = {
    manifest: {
      chunk_size_m: 200,
      layers: [{ key: "ponds", render: { recipe: "surface", look: "water" } }],
    },
    frame,
    base: "http://town.test/data/",
    index: new Map([
      ["0_1", [{ id: "0_1", bounds: [0, 0, 0, 0], layers: { ponds: { url: "ponds-0_1.json", count: 1 } } }]],
      // Squares that hold no water list no file.
      ["0_0", [{ id: "0_0", bounds: [0, 0, 0, 0], layers: {} }]],
    ]),
    json:
      overrides.json ??
      (async (url: string) => {
        asked.push(url);
        return { features: [pondFeature] };
      }),
  };
  return { files: files as never, asked };
}

const both = { left: true, right: true };
/** Rows from `from` at `yaw` for `seconds`, as the feature does, and where the boat ends. */
function row(
  heightAt: (e: number, n: number) => number | null,
  from: [number, number],
  yaw: number,
  seconds: number,
) {
  const floats = (e: number, n: number) => floatsAt((x, y) => heightAt(x, y) !== null, e, n);
  let b = boatAt(from[0], from[1], yaw);
  for (let i = 0; i < seconds * 60; i++) b = stepOnWater(b, stepBoat(b, both, 1 / 60, BOAT), floats, 1 / 60);
  return b;
}

test("nothing is read until asked, then the pond is whole: its water, its island, its shore", async () => {
  const { files, asked } = town();
  expect(asked).toEqual([]);
  const pond = await readPond(files, { e: 0, n: 10 });
  expect(asked).toEqual(["http://town.test/data/ponds-0_1.json"]);
  expect(pond.count).toBe(1);
  // Water in the square the pond is filed under, in one that holds only its edge, and far from the start's square.
  for (const n of [350 - 100, 90, 620]) expect(pond.heightAt(-30, n)).not.toBeNull();
  expect(pond.heightAt(0, 320)).toBeNull(); // the island
  expect(pond.heightAt(0, 10)).toBeNull(); // the start's own grass
  expect(pond.heightAt(60, 200)).toBeNull(); // past the shore
  expect(pond.heightAt(-30, 660)).toBeNull();
});

test("a boat rowed from a shore stops at the far shore, crossing squares that were not loaded when it began", async () => {
  const pond = await readPond(town().files, { e: 0, n: 10 });
  // North along the western side: from square 0_0's edge over 0_1 and 0_2 to 0_3, where the water ends at n = 650.
  const end = row((e, n) => pond.heightAt(e, n), [-30, 60], 0, 240);
  expect(end.n).toBeGreaterThan(600);
  expect(end.n).toBeLessThanOrEqual(650 - 1.1);
  expect(end.e).toBeCloseTo(-30, 3);
  expect(end.speed).toBeLessThan(0.5);
});

test("a boat rowed at the island stops at it and never floats on it", async () => {
  const pond = await readPond(town().files, { e: 0, n: 10 });
  const end = row((e, n) => pond.heightAt(e, n), [0, 60], 0, 120);
  // The island's south side is at n = 300; the hull is 1.1 m across from the boat's middle.
  expect(end.n).toBeLessThanOrEqual(300 - 1.1);
  expect(end.n).toBeGreaterThan(280);
});

test("a read that fails, or that never ends, is an error, never a smaller pond", async () => {
  const failing = town({
    json: async () => {
      throw new Error("500");
    },
  });
  await expect(readPond(failing.files, { e: 0, n: 10 })).rejects.toThrow("500");
  const hanging = town({ json: () => new Promise(() => {}) });
  await expect(readPond(hanging.files, { e: 0, n: 10 }, { timeoutMs: 20 })).rejects.toThrow(
    "took over 20 ms",
  );
});

test("a start with no water in reach reads to an empty pond", async () => {
  const pond = await readPond(town().files, { e: 5000, n: 5000 });
  expect(pond.count).toBe(0);
  expect(pond.heightAt(0, 100)).toBeNull();
});
