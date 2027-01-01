import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Method } from "@opentown/contracts";
import {
  type Alias,
  conflate,
  type ExistingEntity,
  type Incoming,
  type IncomingAttr,
  rankCmp,
  suppressPointOverlaps,
  totals,
} from "../src/conflation";
import { minCostAssignment } from "../src/conflation/bipartite";
import { overlap, snapRing } from "../src/conflation/geom";
import { type ReviewClaim, reviewCorrections, valueHash } from "../src/resolve/corrections";
import { pick } from "../src/resolve/pick";

// ---- helpers ----
const sq = (x: number, y: number, w: number, h: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];
const attr = (
  value: unknown,
  method: Method = "recorded",
  precedence = 50,
  as_of: string | null = "2025-06-01",
): IncomingAttr => ({ value, method, precedence, as_of });

const tree = (ns: string, id: string, x: number, y: number, over: Partial<Incoming> = {}): Incoming => ({
  source_namespace: ns,
  pack_version: "1",
  external_id: id,
  id_stability: "stable",
  kind: "tree",
  geom: { type: "point", x, y },
  as_of: "2025-06-01",
  precedence: 50,
  ...over,
});
const bldg = (
  ns: string,
  id: string,
  ring: { x: number; y: number }[],
  over: Partial<Incoming> = {},
): Incoming => ({
  source_namespace: ns,
  pack_version: "1",
  external_id: id,
  id_stability: "stable",
  kind: "building",
  geom: { type: "polygon", ring },
  as_of: "2024-01-01",
  precedence: 50,
  ...over,
});
const ent = (id: string, over: Partial<ExistingEntity>): ExistingEntity => ({
  id,
  kind: "tree",
  geom: { type: "point", x: 0, y: 0 },
  as_of: "2020-01-01",
  valid_to: null,
  origin: { source_namespace: "census", pack_version: "1" },
  precedence: 80,
  claims: [],
  ...over,
});

/** A small seeded shuffle, so a failure reproduces. */
function shuffle<T>(xs: T[], seed: number): T[] {
  const a = [...xs];
  let s = seed;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) % 4294967296;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

// ---- purity ----
test("conflation source makes no model, network, clock or random calls", () => {
  const dir = join(import.meta.dir, "../src/conflation");
  const banned =
    /fetch\(|https?:\/\/|anthropic|openai|\bllm\b|XMLHttpRequest|node:(net|http|https|dns|child_process)|Bun\.|process\.env|Math\.random|Date\.now|new Date\(/i;
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
    const text = readFileSync(join(dir, f), "utf8").replace(/\/\/.*$/gm, "");
    expect({ f, hit: banned.exec(text)?.[0] ?? null }).toEqual({ f, hit: null });
  }
});

function scenario() {
  const existing: ExistingEntity[] = [
    ent("t-census-1", {
      geom: { type: "point", x: 10, y: 0 },
      road_id: "elm",
      curb_side: "L",
      s_m: 10,
      size: 8,
      in_row: true,
      claims: [
        {
          id: "c1",
          key: "species",
          value: "Acer rubrum",
          method: "recorded",
          precedence: 80,
          as_of: "2024-01-01",
          credit: "census",
        },
      ],
    }),
    ent("t-census-2", {
      geom: { type: "point", x: 20, y: 0 },
      road_id: "elm",
      curb_side: "L",
      s_m: 20,
      size: 9,
      in_row: true,
    }),
    ent("b-1", {
      kind: "building",
      geom: { type: "polygon", ring: sq(100, 100, 10, 10) },
      origin: { source_namespace: "assessor", pack_version: "1" },
    }),
  ];
  const incoming: Incoming[] = [
    tree("lidar", "L1", 10.4, 0.3, {
      tree_authority: "refiner",
      in_row: true,
      road_id: "elm",
      curb_side: "L",
      s_m: 10.2,
      size: 8.5,
      attrs: { height_m: attr(8.5, "measured"), species: attr("Acer rubrum", "measured", 10) },
    }),
    tree("lidar", "L2", 21.1, 0.9, {
      tree_authority: "refiner",
      in_row: true,
      road_id: "elm",
      curb_side: "L",
      s_m: 21,
      size: 9.4,
      attrs: { height_m: attr(9.4, "measured") },
    }),
    tree("lidar", "L3", 60, 40, {
      tree_authority: "refiner",
      in_row: false,
      attrs: { height_m: attr(12, "measured") },
    }),
    tree("lidar", "L4", 45, 0, {
      tree_authority: "refiner",
      in_row: true,
      road_id: "elm",
      curb_side: "L",
      attrs: { height_m: attr(5, "measured") },
    }),
    bldg("gis", "G1", sq(100.2, 100.1, 10, 10), { attrs: { levels: attr(2) } }),
    bldg("gis", "G2", sq(300, 300, 8, 8), { id_stability: "none", attrs: { levels: attr(1) } }),
  ];
  return { existing, incoming };
}

test("shuffled input rows give byte-identical matches, lineage, drops and attribution", () => {
  const { existing, incoming } = scenario();
  const base = JSON.stringify(conflate(incoming, existing));
  for (let seed = 1; seed <= 8; seed++) {
    const r = conflate(shuffle(incoming, seed), shuffle(existing, seed + 100), shuffle([] as Alias[], seed));
    expect(JSON.stringify(r)).toBe(base);
  }
});

test("a run makes no network calls", () => {
  const real = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("network call during conflation");
  }) as never;
  try {
    const { existing, incoming } = scenario();
    expect(conflate(incoming, existing).matches.length).toBeGreaterThan(0);
  } finally {
    globalThis.fetch = real;
  }
});

// ---- trees ----
test("trees within 1.0 m always match, even with jittered coordinates", () => {
  const existing = [ent("t1", { geom: { type: "point", x: 5, y: 5 } })];
  for (const [dx, dy] of [
    [0.9, 0],
    [0, -0.95],
    [0.6, 0.6],
    [-0.7, 0.69],
  ]) {
    const r = conflate([tree("photo", "p", 5 + dx!, 5 + dy!, { attrs: { height_m: attr(7) } })], existing);
    expect(r.minted).toEqual([]);
    expect(r.matches).toEqual([
      { source_namespace: "photo", external_id: "p", entity_id: "t1", stage: "exclusion" },
    ]);
  }
});

test("LiDAR refines census street trees in curb order and mints yard trees outside the right-of-way", () => {
  const { existing, incoming } = scenario();
  const r = conflate(incoming.slice(0, 4), existing);
  const by = Object.fromEntries(r.matches.map((m) => [m.external_id, m]));
  expect(by.L1).toMatchObject({ entity_id: "t-census-1", stage: "exclusion" });
  expect(by.L2).toMatchObject({ entity_id: "t-census-2", stage: "bipartite" });
  expect(r.minted.map((m) => m.external_id)).toEqual(["L3"]); // yard tree outside ROW
  expect(r.dropped).toEqual([{ source_namespace: "lidar", external_id: "L4", reason: "row_no_mint" }]);
  expect(
    r.attribution.filter((a) => a.entity_id.startsWith("new:")).every((a) => a.entity_id === "new:lidar:L3"),
  ).toBe(true);
});

test("curb-order assignment is 1:1 and keeps trees on their own road and side", () => {
  const existing = [
    ent("a", { geom: { type: "point", x: 0, y: 0 }, road_id: "r", curb_side: "L", s_m: 0 }),
    ent("b", { geom: { type: "point", x: 3, y: 0 }, road_id: "r", curb_side: "L", s_m: 3 }),
    ent("c", { geom: { type: "point", x: 1.5, y: 4 }, road_id: "r", curb_side: "R", s_m: 1.5 }),
  ];
  const inc = [
    tree("lidar", "x1", 1.6, 0.1, {
      road_id: "r",
      curb_side: "L",
      s_m: 1.6,
      tree_authority: "refiner",
      in_row: true,
    }),
    tree("lidar", "x2", 4.4, 0.1, {
      road_id: "r",
      curb_side: "L",
      s_m: 4.4,
      tree_authority: "refiner",
      in_row: true,
    }),
  ];
  const r = conflate(inc, existing);
  expect(r.matches.map((m) => m.entity_id).sort()).toEqual(["a", "b"]);
  expect(r.matches.find((m) => m.external_id === "x1")!.entity_id).toBe("a");
  expect(r.matches.find((m) => m.external_id === "x2")!.entity_id).toBe("b");
});

test("a community add_tree inside the right-of-way mints when outside the 1.0 m exclusion", () => {
  const existing = [ent("t1", { geom: { type: "point", x: 0, y: 0 } })];
  const r = conflate(
    [tree("neighbors", "n1", 1.5, 0, { in_row: true, tree_authority: "refiner", explicit_add: true })],
    existing,
  );
  expect(r.minted.map((m) => m.external_id)).toEqual(["n1"]);
  const near = conflate([tree("neighbors", "n2", 0.5, 0, { in_row: true, explicit_add: true })], existing);
  expect(near.minted).toEqual([]);
});

test("a trampling duplicate pack is dropped and credit stays with the original source", () => {
  const claim = (key: string, value: unknown, precedence: number) => ({
    id: `c-${key}`,
    key,
    value,
    method: "recorded" as const,
    precedence,
    as_of: "2025-01-01",
    credit: "census",
  });
  const existing = [
    ent("t1", {
      geom: { type: "point", x: 0, y: 0 },
      claims: [claim("species", "Oak", 80), claim("dbh_cm", 40, 80)],
    }),
    ent("t2", { geom: { type: "point", x: 10, y: 0 }, claims: [claim("species", "Elm", 80)] }),
    ent("t3", { geom: { type: "point", x: 30, y: 0 }, claims: [claim("species", "Ash", 80)] }),
  ];
  const noisy: Incoming[] = [
    // identical value: dropped
    tree("dump", "d1", 0.2, 0, {
      precedence: 10,
      attrs: { species: attr(" oak ", "recorded", 10, "2026-01-01") },
    }),
    // weaker conflicting value: dropped as a trample attempt
    tree("dump", "d2", 10.1, 0, {
      precedence: 10,
      attrs: { species: attr("Birch", "recorded", 10, "2024-01-01") },
    }),
    // a winning refinement on a key nobody had, and a net-new tree
    tree("dump", "d3", 30.1, 0.1, {
      precedence: 10,
      id_stability: "none",
      attrs: { height_m: attr(9, "recorded", 10) },
    }),
    tree("dump", "d4", 50, 50, { precedence: 10, attrs: { species: attr("Pine", "recorded", 10) } }),
  ];
  const r = conflate(noisy, existing, [], [], { quarantine_min: 1, quarantine_ratio: 0.3 });
  const credited = r.attribution.map((a) => `${a.entity_id}:${a.key}:${a.kind}:${a.contributor}`);
  expect(credited).toEqual([
    "new:dump:d4:$geometry:net_new:dump",
    "new:dump:d4:species:net_new:dump",
    "t3:height_m:net_new:dump",
  ]);
  expect(r.attribution.some((a) => a.entity_id === "t2")).toBe(false);
  expect(r.field_drops.map((d) => `${d.entity_id}:${d.key}:${d.reason}`)).toEqual([
    "t1:species:identical",
    "t2:species:lower_rank",
  ]);
  const m = r.metrics[0]!;
  expect(m).toMatchObject({
    duplicate_count: 1,
    trample_attempt_count: 1,
    refinement_count: 1,
    net_new_count: 1,
    quarantined: true,
  });
  expect(totals(r).quarantined_packs).toEqual(["dump@1"]);
});

test("a strictly stronger claim is a refinement and is credited to the contributor", () => {
  const existing = [
    ent("t1", {
      claims: [
        {
          id: "c",
          key: "height_m",
          value: 6,
          method: "estimated",
          precedence: 10,
          as_of: "2024-01-01",
          credit: "model",
        },
      ],
    }),
  ];
  const r = conflate(
    [
      tree("lidar", "l", 0, 0.2, {
        contributor: "lidar-team",
        attrs: { height_m: attr(8.1, "measured", 50) },
      }),
    ],
    existing,
  );
  expect(r.attribution).toMatchObject([
    { entity_id: "t1", key: "height_m", kind: "refinement", contributor: "lidar-team" },
  ]);
});

test("two trees from the same pack version are never fused into one entity", () => {
  const existing = [
    ent("t1", { geom: { type: "point", x: 0, y: 0 }, origin: { source_namespace: "x", pack_version: "9" } }),
  ];
  const r = conflate([tree("lidar", "a", 0.3, 0), tree("lidar", "b", 0.5, 0)], existing);
  expect(r.matches.length).toBe(1);
  expect(r.cannot_link.length).toBe(1);
  expect(r.minted.length).toBe(1);
});

// ---- buildings, aliases, lineage ----
test("an id-unstable pack cannot shift overrides onto a neighbouring building", () => {
  const A = ent("bA", {
    kind: "building",
    geom: { type: "polygon", ring: sq(0, 0, 10, 10) },
    origin: { source_namespace: "arc", pack_version: "1" },
    claims: [
      {
        id: "ov",
        key: "levels",
        value: 3,
        method: "seen",
        precedence: 90,
        as_of: "2025-01-01",
        credit: "visitor",
      },
    ],
  });
  const B = ent("bB", {
    kind: "building",
    geom: { type: "polygon", ring: sq(20, 0, 10, 10) },
    origin: { source_namespace: "arc", pack_version: "1" },
  });
  // The previous run gave OBJECTID 7 to A; after renumbering, 7 is the neighbour B.
  const aliases: Alias[] = [
    { source_namespace: "arc", external_id: "7", entity_id: "bA", pack_version: "1" },
  ];
  const inc = bldg("arc", "7", sq(20.1, 0, 10, 10), {
    pack_version: "2",
    id_stability: "none",
    attrs: { levels: attr(1) },
  });
  const r = conflate([inc], [A, B], aliases);
  expect(r.matches).toEqual([
    { source_namespace: "arc", external_id: "7", entity_id: "bB", stage: "hungarian" },
  ]);
  expect(r.attribution.some((a) => a.entity_id === "bA")).toBe(false);
  expect(r.alias_detaches).toEqual([
    { source_namespace: "arc", external_id: "7", entity_id: "bA", reason: "reassigned" },
  ]);
  // A stable pack with the same alias is checked against geometry and refused too.
  const stable = conflate([{ ...inc, id_stability: "stable" }], [A, B], aliases);
  expect(stable.alias_detaches[0]).toMatchObject({ entity_id: "bA", reason: "geometry_moved" });
  expect(stable.matches[0]).toMatchObject({ entity_id: "bB" });
});

test("a demolished house replaced by a duplex closes via replaced_by, and a reused old id routes to the duplex", () => {
  const house = ent("house", {
    kind: "building",
    geom: { type: "polygon", ring: sq(0, 0, 10, 8) },
    as_of: "2015-01-01",
    origin: { source_namespace: "gis", pack_version: "1" },
    claims: [
      {
        id: "k",
        key: "units",
        value: 1,
        method: "recorded",
        precedence: 50,
        as_of: "2015-01-01",
        credit: "gis",
      },
    ],
  });
  const aliases: Alias[] = [
    { source_namespace: "gis", external_id: "B1", entity_id: "house", pack_version: "1" },
  ];
  // 2023 permit data: a duplex stands where the house was.
  const step1 = conflate(
    [
      bldg("permits", "P9", sq(-0.5, -0.5, 11, 9), {
        as_of: "2023-05-01",
        built_year: 2022,
        attrs: { units: attr(2, "recorded", 60, "2023-05-01") },
      }),
    ],
    [house],
    aliases,
  );
  expect(step1.closed).toEqual([{ entity_id: "house", valid_to: "2023-05-01" }]);
  expect(step1.lineage).toEqual([{ from: "house", to: "new:permits:P9", kind: "replaced_by" }]);
  expect(step1.matches).toEqual([]);
  // Next run: the GIS layer reuses id B1 for the duplex outline.
  const duplex = ent("new:permits:P9", {
    kind: "building",
    geom: { type: "polygon", ring: sq(-0.5, -0.5, 11, 9) },
    as_of: "2023-05-01",
    origin: { source_namespace: "permits", pack_version: "1" },
  });
  const closed = { ...house, valid_to: "2023-05-01" };
  const step2 = conflate(
    [
      bldg("gis", "B1", sq(-0.4, -0.4, 10.9, 8.9), {
        pack_version: "2",
        as_of: "2024-03-01",
        attrs: { stories: attr(2) },
      }),
    ],
    [closed, duplex],
    aliases,
    step1.lineage,
  );
  expect(step2.alias_detaches).toEqual([
    { source_namespace: "gis", external_id: "B1", entity_id: "house", reason: "entity_closed" },
  ]);
  expect(step2.matches).toEqual([
    { source_namespace: "gis", external_id: "B1", entity_id: "new:permits:P9", stage: "rematch" },
  ]);
  expect(step2.alias_upserts).toMatchObject([{ external_id: "B1", entity_id: "new:permits:P9" }]);
  expect(step2.attribution.every((a) => a.entity_id === "new:permits:P9")).toBe(true);
});

test("a new footprint with no teardown evidence never resurrects a closed building", () => {
  const closed = ent("gone", {
    kind: "building",
    geom: { type: "polygon", ring: sq(0, 0, 10, 10) },
    valid_to: "2020-01-01",
  });
  const r = conflate([bldg("gis", "n", sq(0, 0, 10, 10), { as_of: "2024-01-01" })], [closed]);
  expect(r.matches).toEqual([]);
  expect(r.minted.length).toBe(1);
});

test("rowhouse overlap with IoS >= 0.70 emits a part_of group instead of overlapping shells", () => {
  const whole = ent("row", {
    kind: "building",
    geom: { type: "polygon", ring: sq(0, 0, 40, 10) },
    precedence: 60,
    origin: { source_namespace: "assessor", pack_version: "1" },
  });
  // Two unit footprints from one pack: each lies inside the block, so they cannot be merged with it or each other.
  const r = conflate(
    [
      bldg("units", "u1", sq(0, 0, 10, 10), { precedence: 70 }),
      bldg("units", "u2", sq(10, 0, 10, 10), { precedence: 70 }),
    ],
    [whole],
  );
  expect(r.matches).toEqual([]);
  expect(r.lineage.map((l) => `${l.from}>${l.to}:${l.kind}`)).toEqual([
    "new:units:u1>row:part_of",
    "new:units:u2>row:part_of",
  ]);
  expect(r.part_groups).toEqual([
    {
      whole: "row",
      parts: ["new:units:u1", "new:units:u2"],
      massing: ["new:units:u1", "new:units:u2"],
      attributes_only: ["row"],
    },
  ]);
  expect(r.suppressed_overlap).toEqual([]);
});

test("building overlap rules: IoU >= 0.50 matches 1:1, the ambiguity band keeps both and suppresses the weaker", () => {
  const e1 = ent("e1", { kind: "building", geom: { type: "polygon", ring: sq(0, 0, 10, 10) } });
  const near = bldg("gis", "same", sq(0.5, 0.5, 10, 10));
  expect(conflate([near], [e1]).matches[0]).toMatchObject({ entity_id: "e1", stage: "hungarian" });
  // overlap 5 x 10 of 10 x 10 each: IoU 1/3, IoS 0.5
  // the one order: the newer outline (2024) wins inside one strength whatever its pack rank (20 against 80)
  const band = conflate([bldg("gis", "band", sq(5, 0, 10, 10), { precedence: 20 })], [e1]);
  expect(band.matches).toEqual([]);
  expect(band.minted.length).toBe(1);
  expect(band.suppressed_overlap).toEqual([{ entity_id: "e1", by: "new:gis:band" }]);
  // the same day: the pack rank decides
  const same = conflate(
    [bldg("gis", "band", sq(5, 0, 10, 10), { precedence: 20, as_of: "2020-01-01" })],
    [e1],
  );
  expect(same.suppressed_overlap).toEqual([{ entity_id: "new:gis:band", by: "e1" }]);
  // a stronger method beats a newer one
  const strong = conflate(
    [bldg("gis", "band", sq(5, 0, 10, 10), { precedence: 20 })],
    [{ ...e1, method: "surveyed" }],
  );
  expect(strong.suppressed_overlap).toEqual([{ entity_id: "new:gis:band", by: "e1" }]);
});

test("the Hungarian assignment finds the cheapest 1:1 pairing and breaks ties by order", () => {
  expect(
    minCostAssignment([
      [4, 1],
      [2, 8],
    ]).map((a) => [a.row, a.col]),
  ).toEqual([
    [0, 1],
    [1, 0],
  ]);
  expect(
    minCostAssignment([
      [1, 1],
      [1, 1],
    ]).map((a) => [a.row, a.col]),
  ).toEqual([
    [0, 0],
    [1, 1],
  ]);
  expect(
    minCostAssignment([
      [null, 5],
      [null, 1],
    ]).map((a) => [a.row, a.col]),
  ).toEqual([[1, 1]]);
  const o = overlap(snapRing(sq(0, 0, 10, 10)), snapRing(sq(5, 0, 10, 10)));
  expect(o.iou).toBeCloseTo(1 / 3, 6);
  expect(o.ios).toBeCloseTo(0.5, 6);
});

test("street furniture matches within its class and gate; linear classes keep one authority", () => {
  const bench = (id: string, x: number, class_ = "bench"): Incoming => ({
    source_namespace: "survey",
    pack_version: "1",
    external_id: id,
    id_stability: "stable",
    kind: "furniture",
    class: class_,
    geom: { type: "point", x, y: 0 },
    as_of: "2025-01-01",
    precedence: 50,
  });
  const existing = [ent("bn", { kind: "furniture", class: "bench", geom: { type: "point", x: 0, y: 0 } })];
  const r = conflate([bench("a", 1.8), bench("h", 0.3, "hydrant")], existing);
  expect(r.matches).toMatchObject([{ external_id: "a", entity_id: "bn", stage: "bipartite" }]);
  expect(r.minted.map((m) => m.external_id)).toEqual(["h"]);

  const fence = (ns: string, id: string, precedence: number): Incoming => ({
    source_namespace: ns,
    pack_version: "1",
    external_id: id,
    id_stability: "stable",
    kind: "linear",
    class: "fence",
    coverage_area: "ward1",
    geom: {
      type: "line",
      pts: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ],
    },
    as_of: "2025-01-01",
    precedence,
  });
  const lines = conflate([fence("osm", "o1", 20), fence("town", "t1", 80)], []);
  expect(lines.minted.map((m) => m.external_id)).toEqual(["o1", "t1"].filter((x) => x === "t1"));
  expect(lines.dropped).toEqual([
    { source_namespace: "osm", external_id: "o1", reason: "not_authoritative" },
  ]);
});

// ---- corrections and pick ----
const claim = (over: Partial<ReviewClaim> & { id: string }): ReviewClaim => ({
  entity_id: "b1",
  key: "levels",
  value: 2,
  method: "recorded",
  as_of: "2026-01-01",
  pack: "town",
  ...over,
});
const seenClaim = (over: Partial<ReviewClaim> = {}) =>
  claim({ id: "s1", method: "seen", as_of: "2025-06-01", value: 3, pack: "visits", ...over });

test("pick stays inside one incarnation and refuses a mix", () => {
  const c = (id: string, inc: string, v: number) => ({
    id,
    value: v,
    method: "recorded" as const,
    confidence: "medium" as const,
    precedence: 50,
    as_of: "2025-01-01",
    source_key: null,
    incarnation: inc,
  });
  const cands = [c("a", "old", 1), c("b", "new", 2)];
  expect(pick(cands, { incarnation: "new" })!.value).toBe(2);
  expect(pick(cands, { incarnation: "old" })!.value).toBe(1);
  expect(() => pick(cands)).toThrow();
});

test("reviewCorrections does not let claims bleed across incarnations", () => {
  const r = reviewCorrections([
    seenClaim({ incarnation: "inc-2" }),
    claim({ id: "t-old", value: 3, incarnation: "inc-1" }),
  ]);
  expect(r).toEqual({ retired: [], conflicts: [] });
  const same = reviewCorrections([
    seenClaim({ incarnation: "inc-2" }),
    claim({ id: "t-new", value: 3, incarnation: "inc-2" }),
  ]);
  expect(same.retired.map((x) => x.record_id)).toEqual(["t-new"]);
});

test("resolution pins decide which record counts, and a pinned correction is left alone", () => {
  const weak = claim({ id: "t-weak", value: 5, as_of: "2026-03-01", precedence: 10 });
  const strong = claim({ id: "t-strong", value: 3, as_of: "2026-02-01", precedence: 90 });
  const none = reviewCorrections([seenClaim(), weak, strong]);
  // Between equals the newest wins, whatever the pack rank: the newer weak-pack record decides.
  expect(none.retired).toEqual([]);
  expect(none.conflicts.map((x) => x.record_id)).toEqual(["t-weak"]);
  // A pin is set by hand and outranks the date.
  const pinned = reviewCorrections([seenClaim(), weak, strong], {
    resolution_pins: [{ entity_id: "b1", key: "levels", claim_id: "t-strong" }],
  });
  expect(pinned.retired.map((x) => x.record_id)).toEqual(["t-strong"]);
  expect(pinned.conflicts).toEqual([]);
  expect(
    reviewCorrections([seenClaim(), strong], {
      resolution_pins: [{ entity_id: "b1", key: "levels", claim_id: "s1" }],
    }),
  ).toEqual({ retired: [], conflicts: [] });
});

test("a third-value town update is a conflict; re-dating the replaced value is not news", () => {
  const base = valueHash(2);
  const third = reviewCorrections([seenClaim({ base_value_hash: base }), claim({ id: "t", value: 4 })]);
  expect(third.conflicts).toMatchObject([{ record_value: 4, third_value: true }]);
  const redated = reviewCorrections([seenClaim({ base_value_hash: base }), claim({ id: "t", value: 2 })]);
  expect(redated).toEqual({ retired: [], conflicts: [] });
  const agree = reviewCorrections([seenClaim({ base_value_hash: base }), claim({ id: "t", value: "3" })]);
  expect(agree.retired.length).toBe(1);
});

test("a record anchored far from the correction is about something else", () => {
  const r = reviewCorrections([
    seenClaim({ anchor: { x: 0, y: 0 } }),
    claim({ id: "t", value: 9, anchor: { x: 400, y: 0 } }),
  ]);
  expect(r).toEqual({ retired: [], conflicts: [] });
});

test("a detached alias row never shadows the live one, whatever order the rows arrive in", () => {
  const e = ent("b1", {
    kind: "building",
    geom: { type: "polygon", ring: sq(0, 0, 10, 10) },
    as_of: "2020-01-01",
  });
  const live: Alias = { source_namespace: "gis", external_id: "7", entity_id: "b1", pack_version: "1" };
  const old: Alias = { ...live, entity_id: "gone", detached: true };
  const inc = [bldg("gis", "7", sq(0, 0, 10, 10), { pack_version: "2" })];
  for (const aliases of [
    [live, old],
    [old, live],
  ]) {
    const r = conflate(inc, [e], aliases);
    expect(r.matches).toEqual([
      { source_namespace: "gis", external_id: "7", entity_id: "b1", stage: "alias" },
    ]);
  }
});

test("rows repeating one key give the same survivor in any order, and pack versions each keep their own", () => {
  const rows = [
    tree("lidar", "t", 0, 0, { attrs: { height_m: attr(9) } }),
    tree("lidar", "t", 0, 0, { attrs: { height_m: attr(11) } }),
    tree("lidar", "t", 0, 0, { as_of: "2025-07-01", attrs: { height_m: attr(11) } }),
  ];
  const first = JSON.stringify(conflate(rows, []));
  for (let seed = 1; seed <= 6; seed++) expect(JSON.stringify(conflate(shuffle(rows, seed), []))).toBe(first);
  expect(conflate(rows, []).dropped.length).toBe(2);
  const versions = conflate(
    [tree("gis", "t", 0, 0, { pack_version: "1" }), tree("gis", "t", 30, 0, { pack_version: "2" })],
    [],
  );
  expect(versions.dropped).toEqual([]);
  expect(versions.minted.length).toBe(2);
});

test("snapRing drops a repeated closing vertex and starts a self-touching ring the same way from any rotation", () => {
  const a = { x: 0, y: 0 };
  const ring = [a, { x: 10, y: 0 }, { x: 10, y: 10 }, a, { x: -5, y: 5 }, { x: -5, y: -5 }];
  expect(snapRing([...ring, a, a])).toEqual(snapRing(ring));
  for (let i = 0; i < ring.length; i++)
    expect(snapRing([...ring.slice(i), ...ring.slice(0, i)])).toEqual(snapRing(ring));
});

test("a feature that adds one field but tries to overwrite another is still a trample attempt", () => {
  const e = ent("t1", {
    claims: [
      {
        id: "c1",
        key: "height_m",
        value: 20,
        method: "measured",
        precedence: 90,
        as_of: "2025-01-01",
        credit: "census",
      },
    ],
  });
  const r = conflate(
    [tree("dump", "d", 0, 0, { attrs: { height_m: attr(5, "estimated", 10), species: attr("Oak") } })],
    [e],
  );
  expect(r.attribution.map((a) => a.key)).toEqual(["species"]);
  expect(totals(r).trample_attempt_count).toBe(1);
});

test("an unknown method ranks weakest and never outranks a real one", () => {
  const w = { method: "surveyed" as Method, precedence: 1, as_of: null };
  const odd = { method: "observed_lidar" as unknown as Method, precedence: 99, as_of: null };
  expect(rankCmp(odd, w)).toBeGreaterThan(0);
  expect(rankCmp(w, odd)).toBeLessThan(0);
});

test("cannot-link is only recorded for a feature that ended up unmatched", () => {
  // t1 and t2 are 2.2 m apart. The first feature sits 0.2 m from t1 and claims it by exclusion; the
  // second sits 1.1 m from t2 and is refused nothing real: it matches t2 cleanly.
  const t1 = ent("t1", { geom: { type: "point", x: 0, y: 0 } });
  const t2 = ent("t2", { geom: { type: "point", x: 2.2, y: 0 } });
  const r = conflate([tree("lidar", "L1", 0.2, 0), tree("lidar", "L2", 1.1, 0)], [t1, t2]);
  expect(r.matches.map((m) => `${m.external_id}>${m.entity_id}`)).toEqual(["L1>t1", "L2>t2"]);
  expect(r.cannot_link).toEqual([]);
  expect(totals(r).cannot_link_count).toBe(0);
});

test("a base hash agrees with the database's for scalars, and keys are ordered", () => {
  expect(valueHash(2)).not.toBe(valueHash("2"));
  expect(valueHash({ a: 1, b: 2 })).toBe(valueHash({ b: 2, a: 1 }));
});

test("of trees within 1 m only one is drawn: more facts first, then the lower id, whatever the order", () => {
  const pts = [
    { id: "c", x: 0, y: 0, facts: 2 },
    { id: "a", x: 0.4, y: 0, facts: 2 },
    { id: "b", x: 0.2, y: 0.1, facts: 5 },
    { id: "e", x: 10, y: 0, facts: 0 },
    { id: "d", x: 10, y: 1, facts: 0 },
  ];
  const want = [
    { entity_id: "a", by: "b" },
    { entity_id: "c", by: "b" },
    { entity_id: "e", by: "d" },
  ];
  expect(suppressPointOverlaps(pts)).toEqual(want);
  expect(suppressPointOverlaps([...pts].reverse())).toEqual(want);
  // Exactly 1 m apart still counts as one tree; 1.01 m does not.
  expect(
    suppressPointOverlaps([
      { id: "x", x: 0, y: 0, facts: 1 },
      { id: "y", x: 1, y: 0, facts: 1 },
    ]),
  ).toEqual([{ entity_id: "y", by: "x" }]);
  expect(
    suppressPointOverlaps([
      { id: "x", x: 0, y: 0, facts: 1 },
      { id: "y", x: 1.01, y: 0, facts: 1 },
    ]),
  ).toEqual([]);
});

test("a record from another source never lands on a hidden duplicate of a spot", () => {
  // Two entities of one source share a spot; the hidden one is the one nearer to the incoming record.
  const shown = ent("z-shown", { geom: { type: "point", x: 0, y: 0 } });
  const hidden = ent("a-hidden", { geom: { type: "point", x: 0.4, y: 0 }, suppressed: true });
  const r = conflate([tree("scan", "S1", 0.5, 0, { tree_authority: "refiner" })], [hidden, shown]);
  expect(r.matches.map((m) => m.entity_id)).toEqual(["z-shown"]);
});

// ---- a record that fits two things nearly as well ----
test("a record that overlaps two buildings almost equally is listed, not matched and not added", () => {
  const existing = [
    ent("a", { kind: "building", geom: { type: "polygon", ring: sq(0, 0, 10, 10) } }),
    ent("b", { kind: "building", geom: { type: "polygon", ring: sq(0.2, 0, 10, 10) } }),
  ];
  const r = conflate([bldg("gis", "x", sq(0.1, 0, 10, 10))], existing);
  expect(r.ambiguous).toEqual([{ source_namespace: "gis", external_id: "x", candidates: ["a", "b"] }]);
  expect(r.matches).toEqual([]);
  expect(r.minted).toEqual([]);
  expect(r.dropped.map((d) => d.reason)).toEqual(["ambiguous"]);
  // One clearly better fit is matched as before.
  const clear = conflate(
    [bldg("gis", "y", sq(0, 0, 10, 10))],
    [existing[0]!, ent("c", { kind: "building", geom: { type: "polygon", ring: sq(3, 0, 10, 10) } })],
  );
  expect(clear.ambiguous).toEqual([]);
  expect(clear.matches.map((m) => m.entity_id)).toEqual(["a"]);
});

test("the margin for a tree is set by kind: the same record is matched at the default and listed at a wider margin", () => {
  const existing = [
    ent("a", { geom: { type: "point", x: 0, y: 0 } }),
    ent("b", { geom: { type: "point", x: 3, y: 0 } }),
  ];
  const inc = [tree("lidar", "x", 1.2, 0)];
  const near = conflate(inc, existing);
  expect(near.ambiguous).toEqual([]);
  expect(near.matches.map((m) => m.entity_id)).toEqual(["a"]);
  const wide = conflate(inc, existing, [], [], { ambiguity_margin: { tree: 1 } });
  expect(wide.ambiguous.map((a) => a.candidates)).toEqual([["a", "b"]]);
  expect(wide.matches).toEqual([]);
  expect(wide.minted).toEqual([]);
  // Halfway between two trees is a tie at the default margin as well.
  const mid = conflate([tree("lidar", "m", 1.5, 0)], existing);
  expect(mid.ambiguous.map((a) => a.candidates)).toEqual([["a", "b"]]);
});

test("a record a person took off a thing is never matched to it again", () => {
  const existing = [ent("a", { geom: { type: "point", x: 0, y: 0 } })];
  const alias = (by_hand: boolean): Alias => ({
    source_namespace: "lidar",
    external_id: "x",
    entity_id: "a",
    detached: true,
    detached_by_hand: by_hand,
  });
  const put = conflate([tree("lidar", "x", 1.5, 0)], existing, [alias(false)]);
  expect(put.matches.map((m) => m.entity_id)).toEqual(["a"]);
  const barred = conflate([tree("lidar", "x", 1.5, 0)], existing, [alias(true)]);
  expect(barred.matches).toEqual([]);
  expect(barred.minted.map((m) => m.external_id)).toEqual(["x"]);
  expect(barred.cannot_link).toEqual([{ source_namespace: "lidar", external_id: "x", blocked_entity: "a" }]);
});
