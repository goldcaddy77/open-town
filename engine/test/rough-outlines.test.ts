// The overhead round map's reader of a streamed town's rough files: that every superchunk's streets, buildings and
// water come in (whatever squares are near), that a file is read once, that a dropped read is tried again a few times,
// and that trees and fences are left out.
import { expect, test } from "bun:test";
import { type DecodedBlob, FLAG_CANOPY, FLAG_ROAD, FLAG_WATER } from "@opentown/contracts";
import { ROUGH_TRIES, RoughOutlines, roughShapes } from "../src/streaming/rough-outlines";

const feature = (kind: "polygon" | "line", flags: number, cm: [number, number][], uv = 0) => ({
  kind,
  facade: { floors: 0, window_cols: 0, window_rows: 0, flags, uv_cm: uv },
  points_cm: cm,
});
const blob = (...features: ReturnType<typeof feature>[]) => ({ features }) as unknown as DecodedBlob;
/** A superchunk's file: a street, a house and a pond, 800 m apart from the next. */
const superchunk = (i: number) =>
  blob(
    feature(
      "line",
      FLAG_ROAD,
      [
        [i * 80000, 0],
        [i * 80000 + 5000, 0],
      ],
      900,
    ),
    feature("polygon", 0, [
      [i * 80000, 1000],
      [i * 80000 + 1000, 1000],
      [i * 80000 + 1000, 2000],
    ]),
    feature("polygon", FLAG_WATER, [
      [i * 80000, 5000],
      [i * 80000 + 1000, 5000],
      [i * 80000 + 1000, 6000],
    ]),
  );

const settle = () => new Promise((r) => setTimeout(r, 5));

test("a road, a house and a pond come out in metres, and a tree, a fence and a one-point shape do not", () => {
  const s = roughShapes(
    blob(
      feature(
        "line",
        FLAG_ROAD,
        [
          [100, 200],
          [300, 200],
        ],
        800,
      ),
      feature("line", 0, [
        [0, 0],
        [100, 0],
      ]),
      feature("polygon", FLAG_CANOPY, [
        [0, 0],
        [100, 0],
        [100, 100],
      ]),
      feature("polygon", 0, [
        [0, 0],
        [100, 0],
      ]),
      feature("polygon", 0, [
        [0, 0],
        [1000, 0],
        [1000, 1000],
      ]),
      feature("polygon", FLAG_WATER, [
        [0, 0],
        [1000, 0],
        [1000, 1000],
      ]),
    ),
  );
  expect(s.roads).toEqual([
    {
      line: [
        [1, 2],
        [3, 2],
      ],
      width: 8,
    },
  ]);
  expect(s.buildings).toEqual([
    [
      [0, 0],
      [10, 0],
      [10, 10],
    ],
  ]);
  expect(s.water.length).toBe(1);
});

test("every superchunk's file is read once, whichever end the walker is at, and each adds its shapes", async () => {
  const reads: string[] = [];
  let changed = 0;
  const r = new RoughOutlines({
    urls: [0, 1, 2, 3, 4].map((i) => `sc${i}`),
    read: async (url) => {
      reads.push(url);
      return superchunk(Number(url.slice(2)));
    },
    changed: () => changed++,
  });
  expect(r.shapes().roads).toEqual([]);
  r.need();
  r.need();
  await settle();
  expect(reads.sort()).toEqual(["sc0", "sc1", "sc2", "sc3", "sc4"]);
  expect(changed).toBe(5);
  expect(r.revision).toBe(5);
  const s = r.shapes();
  expect(s.roads.length).toBe(5);
  expect(s.buildings.length).toBe(5);
  expect(s.water.length).toBe(5);
  // A street in each superchunk's own 800 m.
  expect(s.roads.map((x) => Math.floor(x.line[0]![0] / 800)).sort()).toEqual([0, 1, 2, 3, 4]);
  expect(r.shapes()).toBe(s);
  r.need();
  await settle();
  expect(reads.length).toBe(5);
});

test("no more than the set number of files are read at once", async () => {
  let open = 0;
  let most = 0;
  const gates: (() => void)[] = [];
  const r = new RoughOutlines({
    urls: Array.from({ length: 9 }, (_, i) => `sc${i}`),
    read: async (url) => {
      open++;
      most = Math.max(most, open);
      await new Promise<void>((done) => gates.push(done));
      open--;
      return superchunk(Number(url.slice(2)));
    },
    changed: () => {},
    readsAtOnce: 2,
  });
  r.need();
  await settle();
  expect(gates.length).toBe(2);
  // Each read that finishes lets the next start, until all nine are in.
  while (r.shapes().roads.length < 9) {
    gates.shift()!();
    await settle();
  }
  expect(most).toBe(2);
});

test("a dropped read is tried again a few times and then left, and the other files still come in", async () => {
  const tries = new Map<string, number>();
  const errors: string[] = [];
  const r = new RoughOutlines({
    urls: ["a", "b"],
    read: async (url) => {
      tries.set(url, (tries.get(url) ?? 0) + 1);
      if (url === "a") throw new Error("down");
      return superchunk(1);
    },
    changed: () => {},
    onError: (_e, url) => errors.push(url),
  });
  r.need();
  await settle();
  expect(tries.get("a")).toBe(ROUGH_TRIES);
  expect(tries.get("b")).toBe(1);
  expect(errors.length).toBe(ROUGH_TRIES);
  expect(r.shapes().roads.length).toBe(1);
});
