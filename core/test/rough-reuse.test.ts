// Reusing the rough files of an earlier publish (core/src/publish/reuse.ts, lod.ts): a file whose inputs and code are
// unchanged is taken from the store, a file whose inputs changed is worked out again, and either way the files are the
// bytes a full build gives. Plain functions and a temporary folder: no database.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BackdropInput } from "../src/publish/backdrop";
import {
  compilePyramid,
  numericIds,
  type PyramidBlob,
  type PyramidFeature,
  type PyramidInput,
  type RoughReuse,
  roughKeys,
} from "../src/publish/lod";
import {
  backdropKeyOf,
  canonical,
  loadRoughFiles,
  pruneReuseIndexes,
  type RoughEntry,
  roughCodeHash,
  roughEntryOf,
  writeReuseIndex,
} from "../src/publish/reuse";
import { localStore } from "../src/store";

const CODE = "test-code";
const house = (id: string, e: number, n: number): PyramidFeature => ({
  id,
  cls: "building",
  states: [
    {
      born_seq: 3,
      parts: [
        [
          [e, n],
          [e + 10, n],
          [e + 10, n + 8],
          [e, n + 8],
        ],
      ],
      z: 20,
      top: 27,
    },
  ],
});
const road = (id: string, n: number): PyramidFeature => ({
  id,
  cls: "road",
  states: [
    {
      born_seq: 0,
      parts: [
        [
          [-20, n],
          [150, n],
          [700, n],
        ],
      ],
      z: 20,
    },
  ],
});

// A hill on the first 100 m only: the far superchunk's ground is the same with or without it.
const ground = (bump: number) => (e: number) => 20 + (e < 100 ? bump : 0) + e * 0.002;
interface Change {
  moved?: boolean;
  bump?: number;
  roadAt?: number;
  epochStarts?: number[];
  landCellM?: number;
}
function townInput(o: Change = {}): PyramidInput {
  // Two houses and a rebuilt one in the first 800 m superchunk and one in the next: a change to one leaves the
  // others' files alone.
  const rebuilt: PyramidFeature = house("h-rebuilt", 430, 100);
  rebuilt.states = [
    { ...rebuilt.states[0]!, born_seq: 3, died_seq: 9 },
    { ...rebuilt.states[0]!, born_seq: 9, top: 28 },
  ];
  const features = [
    house("h-1", 30, 30),
    house("h-2", o.moved ? 52 : 42, 30),
    house("h-far", 1000, 40),
    rebuilt,
    road("road-1", o.roadAt ?? 10),
  ].sort((a, b) => a.id.localeCompare(b.id));
  return {
    features,
    groundAt: ground(o.bump ?? 0),
    ids: numericIds(features.map((f) => f.id)),
    epochStarts: o.epochStarts ?? [1, 9],
    ...(o.landCellM ? { land: { originH: 20, cellM: o.landCellM } } : {}),
  };
}

const reuseFrom = (earlier: PyramidBlob[]): RoughReuse => {
  const found = new Map<string, PyramidBlob>();
  for (const b of earlier) if (b.reuse_key) found.set(b.reuse_key, b);
  return { code: CODE, found };
};
const keyed = (input: PyramidInput) => compilePyramid(input, { code: CODE, found: new Map() });
const rough = (bs: PyramidBlob[]) => bs.filter((b) => b.role === "lod1" || b.role === "lod2");
const sha = (b: PyramidBlob) => createHash("sha256").update(b.bytes).digest("hex");
const shas = (bs: PyramidBlob[]) => bs.map((b) => `${b.role}:${b.chunk_id}:${sha(b)}`);

test("rough files reused from an earlier build are the bytes a full build gives, and only the touched ones are worked out", () => {
  const before = keyed(townInput());
  const changed = townInput({ moved: true });
  const reused = compilePyramid(changed, reuseFrom(before));
  expect(shas(reused)).toEqual(shas(compilePyramid(changed)));
  // A file taken from the earlier build is the very same bytes object; one worked out again is new.
  const taken = rough(reused).filter((b) => rough(before).some((o) => o.bytes === b.bytes));
  expect(taken.length).toBeGreaterThan(0);
  expect(taken.length).toBeLessThan(rough(reused).length);
});

// Each row changes one thing and names what must be worked out again: the files that thing is in, and only those.
const CASES: { what: string; change: Change }[] = [
  { what: "a building", change: { moved: true } },
  { what: "a road", change: { roadAt: 14 } },
  { what: "the ground", change: { bump: 3 } },
  { what: "the era starts (they come from the town's events)", change: { epochStarts: [1, 5] } },
];
for (const c of CASES)
  test(`a change to ${c.what} gives new keys to the rough files it touches and leaves the rest as they were`, () => {
    const a = new Set(roughKeys(townInput(), CODE));
    const b = roughKeys(townInput(c.change), CODE);
    const touched = b.filter((k) => !a.has(k));
    expect(touched.length).toBeGreaterThan(0);
    expect(touched.length).toBeLessThan(b.length);
    // And the result is the full build's either way.
    const before = keyed(townInput());
    expect(shas(compilePyramid(townInput(c.change), reuseFrom(before)))).toEqual(
      shas(compilePyramid(townInput(c.change))),
    );
  });

test("the land's settings are in no rough file, so they leave every rough key as it was, and a reused build still equals a full one", () => {
  const land = townInput({ landCellM: 50 });
  expect(roughKeys(land, CODE)).toEqual(roughKeys(townInput(), CODE));
  const before = keyed(townInput());
  expect(shas(compilePyramid(land, reuseFrom(before)))).toEqual(shas(compilePyramid(land)));
});

test("other code gives every rough file a new key", () => {
  const a = roughKeys(townInput(), "code-1");
  const b = new Set(roughKeys(townInput(), "code-2"));
  expect(a.length).toBeGreaterThan(0);
  expect(a.filter((k) => b.has(k))).toEqual([]);
});

test("canonical text does not depend on the order of keys, set members or map entries", () => {
  expect(canonical({ b: 1, a: new Set(["y", "x"]) })).toBe(canonical({ a: new Set(["x", "y"]), b: 1 }));
  expect(
    canonical(
      new Map([
        ["k2", 2],
        ["k1", 1],
      ]),
    ),
  ).toBe(
    canonical(
      new Map([
        ["k1", 1],
        ["k2", 2],
      ]),
    ),
  );
  expect(canonical({ a: 1 })).not.toBe(canonical({ a: 2 }));
});

// The store side: a reused file is read back and checked, and any doubt means it is built again.
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "opentown-reuse-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("rough files are read back from the store only when the index, its code and every file's bytes hold", async () => {
  const store = localStore(dir);
  const built = keyed(townInput()).filter((b) => b.reuse_key);
  const entries: Record<string, RoughEntry> = {};
  for (const b of built) {
    entries[b.reuse_key!] = roughEntryOf(b, sha(b));
    await store.put(`data/blobs/${sha(b)}.bin`, b.bytes, "application/octet-stream");
  }
  const keys = built.map((b) => b.reuse_key!);
  expect(await loadRoughFiles(store, "town", keys, CODE)).toEqual(new Map()); // no index yet
  await writeReuseIndex(store, "town", "rough", CODE, entries);
  expect((await loadRoughFiles(store, "town", keys, CODE)).size).toBe(new Set(keys).size);
  // An index made by other code is not read.
  expect((await loadRoughFiles(store, "town", keys, "other-code")).size).toBe(0);
  // A file whose bytes changed is not reused; the others still are.
  const first = built[0]!;
  writeFileSync(join(dir, `data/blobs/${sha(first)}.bin`), "tampered");
  const partly = await loadRoughFiles(store, "town", keys, CODE);
  expect(partly.has(first.reuse_key!)).toBe(false);
  expect(partly.size).toBe(new Set(keys).size - 1);
  // A file that is gone is not reused.
  rmSync(join(dir, `data/blobs/${sha(first)}.bin`));
  expect((await loadRoughFiles(store, "town", keys, CODE)).has(first.reuse_key!)).toBe(false);
  // An index that cannot be read is no index.
  writeFileSync(join(dir, "data/town/cache/rough.json"), "{not json");
  expect((await loadRoughFiles(store, "town", keys, CODE)).size).toBe(0);
  expect(readdirSync(join(dir, "data/blobs")).length).toBeGreaterThan(0);
});

test("the rough code hash is stable between two reads", () => {
  expect(roughCodeHash()).toBe(roughCodeHash());
});

// A background's key: each thing a background is made from gives a new key, and the same things give the same key.
const backdropBase = (): BackdropInput => ({
  area: [
    [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
    ],
  ],
  buildings: [
    {
      id: "b-1",
      ring: [
        [120, 10],
        [130, 10],
        [130, 20],
        [120, 20],
      ],
      base_m: 20,
      eave_m: 26,
      top_m: 28,
    },
  ],
  trees: [],
  woods: [],
  roads: [
    {
      id: "r-1",
      lines: [
        [
          [110, 0],
          [110, 90],
        ],
      ],
      width_m: 7,
    },
  ],
  drawn: new Set(["d-1"]),
  restricted: new Set<string>(),
  originH: 20,
});
const POLICY = { hidden: new Set<string>(), hiddenKeys: new Set<string>(), capped: new Set<string>() };
const BACKDROP_CASES: { what: string; key: () => string }[] = [
  {
    what: "a building",
    key: () =>
      backdropKeyOf(
        CODE,
        { ...backdropBase(), buildings: [{ ...backdropBase().buildings[0]!, top_m: 31 }] },
        POLICY,
      ),
  },
  {
    what: "a road",
    key: () =>
      backdropKeyOf(
        CODE,
        { ...backdropBase(), roads: [{ ...backdropBase().roads[0]!, width_m: 9 }] },
        POLICY,
      ),
  },
  { what: "the ground", key: () => backdropKeyOf(CODE, { ...backdropBase(), originH: 23 }, POLICY) },
  {
    what: "a setting (a home hidden)",
    key: () => backdropKeyOf(CODE, backdropBase(), { ...POLICY, hidden: new Set(["b-9"]) }),
  },
  {
    what: "a setting (a value erased)",
    key: () => backdropKeyOf(CODE, backdropBase(), { ...POLICY, hiddenKeys: new Set(["owner"]) }),
  },
  { what: "the code that draws it", key: () => backdropKeyOf("other-code", backdropBase(), POLICY) },
];
const BASE_KEY = backdropKeyOf(CODE, backdropBase(), POLICY);
test("the same background inputs give the same key whatever the order of sets and keys", () => {
  const shuffled = { ...backdropBase(), drawn: new Set(["d-1"]), restricted: new Set<string>() };
  expect(backdropKeyOf(CODE, shuffled, { ...POLICY })).toBe(BASE_KEY);
});
for (const c of BACKDROP_CASES)
  test(`a change to ${c.what} gives a background a new key`, () => {
    expect(c.key()).not.toBe(BASE_KEY);
  });

test("an entry that names a hidden home is left out of a written index and taken out of a stored one", async () => {
  const store = localStore(join(dir, "prune"));
  const entry = (id: string, hash: string) => ({ hash, kept: [id, "other"] });
  await writeReuseIndex(
    store,
    "town",
    "backdrop",
    CODE,
    { a: entry("h-1", "x"), b: entry("h-2", "y") },
    new Set(["h-1"]),
  );
  const read = async () => JSON.parse(readFileSync(join(dir, "prune/data/town/cache/backdrop.json"), "utf8"));
  expect(Object.keys((await read()).entries)).toEqual(["b"]);
  // An index written with no hidden set (as an older release did) is cleaned by name, whatever code made it.
  await writeReuseIndex(store, "town", "backdrop", "old-code", {
    a: entry("h-1", "x"),
    b: entry("h-2", "y"),
  });
  await writeReuseIndex(store, "town", "rough", CODE, {
    c: { ...roughEntryOf(keyed(townInput())[0]!, "z"), entities: ["h-1"] },
  });
  expect(await pruneReuseIndexes(store, "town", ["h-1"])).toBe(2);
  expect(Object.keys((await read()).entries)).toEqual(["b"]);
  expect(JSON.parse(readFileSync(join(dir, "prune/data/town/cache/rough.json"), "utf8")).entries).toEqual({});
  // Nothing hidden, nothing to do; a store with no index is left alone.
  expect(await pruneReuseIndexes(store, "town", [])).toBe(0);
  expect(await pruneReuseIndexes(store, "nowhere", ["h-1"])).toBe(0);
});
