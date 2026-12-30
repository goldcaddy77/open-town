// The pure half of interval claims: canonical outline hashing, the derivation walk, the planner that
// turns legacy duplicates into intervals, and the backfill's flag parsing. No database.
import { expect, test } from "bun:test";
import { claimIdentity, linkIdentity, parseRemaps, remapNamespace } from "../src/backfill";
import {
  canonicalGeomHash,
  canonicalizeGeometry,
  downstreamOf,
  type GeoJsonGeometry,
  GRID_PER_DEGREE,
  planIntervals,
  stableStringify,
} from "../src/db/intervals";

/** A coordinate that sits exactly on a grid cell, so noise far below a cell never crosses a boundary. */
const at = (n: number) => n / GRID_PER_DEGREE;
const CELL = 1 / GRID_PER_DEGREE;
const ring = (pts: [number, number][]) => [...pts, pts[0]!].map(([x, y]) => [at(x), at(y)]);
const SQUARE: [number, number][] = [
  [1_000_000, 2_000_000],
  [1_000_400, 2_000_000],
  [1_000_400, 2_000_300],
  [1_000_000, 2_000_300],
];
const poly = (...rings: number[][][]): GeoJsonGeometry => ({ type: "Polygon", coordinates: rings });
const base = poly(ring(SQUARE));

test("a ring started at another vertex has the same hash", () => {
  for (let i = 1; i < SQUARE.length; i++) {
    const rotated = [...SQUARE.slice(i), ...SQUARE.slice(0, i)];
    expect(canonicalGeomHash(poly(ring(rotated)))).toBe(canonicalGeomHash(base));
  }
});

test("the opposite winding has the same hash, for exterior and interior rings alike", () => {
  const reversed = poly(ring([...SQUARE].reverse()));
  expect(canonicalGeomHash(reversed)).toBe(canonicalGeomHash(base));
  const hole: [number, number][] = [
    [1_000_100, 2_000_100],
    [1_000_200, 2_000_100],
    [1_000_200, 2_000_200],
    [1_000_100, 2_000_200],
  ];
  const a = poly(ring(SQUARE), ring(hole));
  const b = poly(ring([...SQUARE].reverse()), ring([...hole].reverse()));
  expect(canonicalGeomHash(a)).toBe(canonicalGeomHash(b));
  // Exterior counter-clockwise, interior clockwise, after canonicalizing either input.
  const rings = canonicalizeGeometry(b).coordinates as number[][][];
  const area = (r: number[][]) =>
    r.slice(0, -1).reduce((s, p, i) => s + (p[0]! * r[i + 1]![1]! - r[i + 1]![0]! * p[1]!), 0);
  expect(area(rings[0]!)).toBeGreaterThan(0);
  expect(area(rings[1]!)).toBeLessThan(0);
});

test("sub-centimetre float jitter has the same hash", () => {
  const jitter = (d: number) =>
    ring(SQUARE).map(([x, y], i) => [x! + (i % 2 ? d : -d), y! - (i % 3 ? d : -d)]);
  for (const d of [0.1 * CELL, 0.25 * CELL, 0.4 * CELL])
    expect(canonicalGeomHash(poly(jitter(d)))).toBe(canonicalGeomHash(base));
});

test("a rotated, reversed, jittered re-export together still hashes the same", () => {
  const rotated = [...SQUARE.slice(2), ...SQUARE.slice(0, 2)].reverse();
  const noisy = ring(rotated).map(([x, y]) => [x! + 0.2 * CELL, y! - 0.3 * CELL]);
  expect(canonicalGeomHash(poly(noisy))).toBe(canonicalGeomHash(base));
});

test("a real change does not hash the same", () => {
  const moved = ring(SQUARE).map(([x, y]) => [x! + 2 * CELL, y!]);
  expect(canonicalGeomHash(poly(moved))).not.toBe(canonicalGeomHash(base));
  const bigger = poly(ring(SQUARE.map(([x, y], i) => [x + (i === 2 ? 50 : 0), y])));
  expect(canonicalGeomHash(bigger)).not.toBe(canonicalGeomHash(base));
});

test("multi-part shapes hash the same whatever the order of their parts", () => {
  const other: [number, number][] = [
    [3_000_000, 2_000_000],
    [3_000_100, 2_000_000],
    [3_000_100, 2_000_100],
  ];
  const a: GeoJsonGeometry = { type: "MultiPolygon", coordinates: [[ring(SQUARE)], [ring(other)]] };
  const b: GeoJsonGeometry = { type: "MultiPolygon", coordinates: [[ring(other).reverse()], [ring(SQUARE)]] };
  expect(canonicalGeomHash(a)).toBe(canonicalGeomHash(b));
});

test("a line keeps its direction and a point snaps to the grid", () => {
  const line = (pts: number[][]): GeoJsonGeometry => ({ type: "LineString", coordinates: pts });
  const fwd = line([
    [at(1), at(1)],
    [at(500), at(900)],
  ]);
  const back = line([
    [at(500), at(900)],
    [at(1), at(1)],
  ]);
  expect(canonicalGeomHash(fwd)).not.toBe(canonicalGeomHash(back));
  const pt = (x: number, y: number): GeoJsonGeometry => ({ type: "Point", coordinates: [x, y] });
  expect(canonicalGeomHash(pt(at(7) + 0.2 * CELL, at(9)))).toBe(canonicalGeomHash(pt(at(7), at(9))));
});

test("stable stringify ignores key order", () => {
  expect(stableStringify({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(stableStringify({ a: [{ c: 3, d: 2 }], b: 1 }));
});

// Derivation edges ----------------------------------------------------------------------------

const edges = (...pairs: [string, string][]) => pairs.map(([parent, child]) => ({ parent, child }));

test("the walk follows a multi-hop chain nearest first and a branch with it", () => {
  const e = edges(["a", "b"], ["b", "c"], ["c", "d"], ["b", "x"], ["z", "q"]);
  const out = downstreamOf(e, ["a"]);
  expect(out.slice(0, 1)).toEqual(["b"]);
  expect(new Set(out)).toEqual(new Set(["b", "c", "d", "x"]));
  expect(out.indexOf("b")).toBeLessThan(out.indexOf("c"));
  expect(out.indexOf("c")).toBeLessThan(out.indexOf("d"));
});

test("a diamond reaches its far end once", () => {
  const e = edges(["a", "b"], ["a", "c"], ["b", "d"], ["c", "d"]);
  expect(downstreamOf(e, ["a"]).filter((x) => x === "d")).toHaveLength(1);
});

test("the walk ends on a cycle, self-loop and a cycle through the root", () => {
  expect(new Set(downstreamOf(edges(["a", "b"], ["b", "c"], ["c", "b"]), ["a"]))).toEqual(
    new Set(["b", "c"]),
  );
  expect(downstreamOf(edges(["a", "a"]), ["a"])).toEqual([]);
  expect(new Set(downstreamOf(edges(["a", "b"], ["b", "a"]), ["a"]))).toEqual(new Set(["b"]));
});

test("no roots, or roots with no children, walk nowhere", () => {
  expect(downstreamOf(edges(["a", "b"]), [])).toEqual([]);
  expect(downstreamOf(edges(["a", "b"]), ["b"])).toEqual([]);
});

// Legacy duplicates to intervals -------------------------------------------------------------

const row = (id: string, version: string, identity: string) => ({ id, version, identity });

test("a fact held by every version is one row, open", () => {
  const p = planIntervals(
    [row("r1", "v1", "f"), row("r2", "v2", "f"), row("r3", "v3", "f")],
    ["v1", "v2", "v3"],
  );
  expect(p.keep).toEqual([{ id: "r1", identity: "f", from: "v1", to: null }]);
  expect(p.drop).toEqual([
    { id: "r2", keeper: "r1" },
    { id: "r3", keeper: "r1" },
  ]);
});

test("a fact a later version dropped is closed at that version", () => {
  const p = planIntervals([row("r1", "v1", "f"), row("r2", "v2", "f")], ["v1", "v2", "v3"]);
  expect(p.keep).toEqual([{ id: "r1", identity: "f", from: "v1", to: "v3" }]);
});

test("a fact that leaves and returns is two intervals", () => {
  const p = planIntervals(
    [row("r1", "v1", "f"), row("r3", "v3", "f"), row("r4", "v4", "f")],
    ["v1", "v2", "v3", "v4"],
  );
  expect(p.keep).toEqual([
    { id: "r1", identity: "f", from: "v1", to: "v2" },
    { id: "r3", identity: "f", from: "v3", to: null },
  ]);
  expect(p.drop).toEqual([{ id: "r4", keeper: "r3" }]);
});

test("copies inside one version collapse, and a version outside the order is left alone", () => {
  const p = planIntervals([row("a", "v1", "f"), row("b", "v1", "f"), row("c", "gone", "f")], ["v1"]);
  expect(p.keep).toEqual([{ id: "a", identity: "f", from: "v1", to: null }]);
  expect(p.drop).toEqual([{ id: "b", keeper: "a" }]);
  expect(p.untouched).toEqual(["c"]);
});

test("different facts never merge, and every row is kept, dropped or untouched", () => {
  const rows = [row("a", "v1", "f"), row("b", "v1", "g"), row("c", "v2", "f"), row("d", "v2", "h")];
  const p = planIntervals(rows, ["v1", "v2"]);
  expect(p.keep.map((k) => k.identity).sort()).toEqual(["f", "g", "h"]);
  expect(p.keep.length + p.drop.length + p.untouched.length).toBe(rows.length);
});

test("identities differ by value, method, source and link relation", () => {
  const c = {
    ns: "s",
    entity: "e",
    key: "k",
    method: "recorded",
    confidence: "high",
    hash: "h",
    absent: false,
  };
  expect(claimIdentity(c)).toBe(claimIdentity({ ...c }));
  for (const change of [{ hash: "i" }, { method: "reported" }, { ns: "t" }, { absent: true }])
    expect(claimIdentity({ ...c, ...change })).not.toBe(claimIdentity(c));
  const l = { from: "a", to: "b", rel: "contains", method: "measured" };
  expect(linkIdentity({ ...l, rel: "has_record" })).not.toBe(linkIdentity(l));
});

test("--remap-source parses old=new pairs and refuses a bad one", () => {
  expect(parseRemaps(["a=b", "c=d"])).toEqual({ a: "b", c: "d" });
  expect(() => parseRemaps(["nope"])).toThrow(/old=new/);
  expect(() => parseRemaps(["=x"])).toThrow(/old=new/);
  expect(() => parseRemaps(["a=b", "a=c"])).toThrow(/twice/);
  expect(() => parseRemaps(["a=b", "b=c"])).toThrow(/chains/);
  expect(remapNamespace("a", { a: "b" })).toBe("b");
  expect(remapNamespace("z", { a: "b" })).toBe("z");
});
