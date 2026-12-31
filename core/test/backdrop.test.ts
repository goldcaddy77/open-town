// The background file of an area, built from an invented town with no database.
import { expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import {
  BACKDROP_MAX_DRAWN,
  BACKDROP_MAX_GZIP_BYTES,
  BACKDROP_NEAR_M,
  BACKDROP_SECTOR_TRIANGLES,
  BACKDROP_SECTORS,
  Backdrop,
  sectorTriangles,
} from "@opentown/contracts";
import { inventedTown } from "../../tests/support/backdrop-town";
import { buildBackdrop } from "../src/publish/backdrop";

const text = (f: unknown) => JSON.stringify(f);

test("the invented town has buildings, trees and a wood past its area", () => {
  const { file, kept } = buildBackdrop(inventedTown());
  expect(Backdrop.parse(JSON.parse(text(file)))).toEqual(file);
  const all = file.sectors;
  expect(all.some((s) => s.near.length)).toBe(true);
  expect(all.some((s) => s.far.length)).toBe(true);
  expect(all.some((s) => s.trees.length)).toBe(true);
  expect(all.some((s) => s.wood.length)).toBe(true);
  expect(all.some((s) => s.roads.length)).toBe(true);
  expect(kept.woods).toContain("w1");
  // The land rises to the east of the area.
  expect(Math.max(...file.land.h)).toBeGreaterThan(50);
});

test("nothing the area draws is drawn again, and a restricted thing is drawn nowhere", () => {
  const town = inventedTown();
  const drawn = [...town.drawn];
  expect(drawn.length).toBeGreaterThan(10);
  const hidden = town.buildings
    .filter((b) => !town.drawn.has(b.id))
    .slice(0, 5)
    .map((b) => b.id);
  const plain = buildBackdrop(town).kept;
  const hiddenTree = plain.trees[0]!;
  expect(plain.trees.length).toBeGreaterThan(1);
  // A building the area draws and a restriction hides is in neither.
  const both = drawn[0]!;
  const input = { ...town, restricted: new Set([...hidden, hiddenTree, both]) };
  const { kept } = buildBackdrop(input);
  for (const id of drawn) expect(kept.buildings).not.toContain(id);
  for (const id of [...hidden, both]) expect(kept.buildings).not.toContain(id);
  expect(kept.trees).not.toContain(hiddenTree);
  // Without the restriction those five outside buildings are in the file, in no more than the one place.
  expect(hidden.some((id) => plain.buildings.includes(id))).toBe(true);
  // A tree the area draws is not drawn again either.
  const drawnTree = plain.trees[1]!;
  (town.drawn as Set<string>).add(drawnTree);
  expect(buildBackdrop(town).kept.trees).not.toContain(drawnTree);
});

test("a building inside the area's outline is never drawn here, drawn or not", () => {
  const town = inventedTown();
  town.drawn = new Set();
  const { kept } = buildBackdrop(town);
  for (let i = 0; i < 600; i += 12) expect(kept.buildings).not.toContain(`b${String(i).padStart(5, "0")}`);
});

test("the file names no one", () => {
  const { file } = buildBackdrop(inventedTown());
  const raw = text(file);
  expect(raw).not.toMatch(/b0\d{4}|t0\d{4}|"w1"|label|address|name/);
});

test("the same data gives the same file", () => {
  expect(text(buildBackdrop(inventedTown()).file)).toBe(text(buildBackdrop(inventedTown()).file));
});

test("near the area buildings keep their outline, past 300 m each is one block", () => {
  const { file } = buildBackdrop(inventedTown());
  const far = file.sectors.flatMap((s) => s.far.length / 9);
  expect(far.reduce((a, b) => a + b, 0)).toBeGreaterThan(50);
  // Every near building lies within 300 m of the edge: so within it of the rectangle.
  for (const s of file.sectors)
    for (let i = 0; i < s.near.length; ) {
      const k = s.near[i + 6]!;
      const x = file.at[0] + s.near[i + 1]! / 10;
      const y = file.at[1] + s.near[i + 2]! / 10;
      const out = Math.hypot(Math.max(Math.abs(x) - 220, 0), Math.max(Math.abs(y) - 140, 0));
      expect(out).toBeLessThanOrEqual(BACKDROP_NEAR_M + 15);
      i += 7 + 2 * k;
    }
});

test("a town of 6,000 buildings: under 25,000 triangles in 6 draw calls from any view, under 500 KB gzipped", () => {
  const town = inventedTown(6000, 2500);
  const { file, dropped } = buildBackdrop(town);
  expect(dropped).toBeGreaterThan(0);
  const per = Array.from({ length: BACKDROP_SECTORS }, (_, s) => sectorTriangles(file, s));
  for (const n of per) expect(n).toBeLessThanOrEqual(BACKDROP_SECTOR_TRIANGLES);
  // The six fullest wedges together: the worst any view can draw.
  const worst = [...per].sort((a, b) => b - a).slice(0, BACKDROP_MAX_DRAWN);
  expect(worst.reduce((a, b) => a + b, 0)).toBeLessThan(25_000);
  expect(gzipSync(text(file)).length).toBeLessThan(BACKDROP_MAX_GZIP_BYTES);
});

// Measured on the invented town of 6,000 buildings and 2,500 trees, before the trunks (a crown alone:
// 4 or 8 triangles a tree) and after (a trunk under it: 12 or 44). Each wedge is full at its cap either
// way, so a trunk makes room for fewer trees, not for more triangles or a bigger file.
const BEFORE_TRUNKS = { triangles: 49_138, rawBytes: 136_158, gzipBytes: 55_944, trees: 1_083 };

test("trunks cost trees, not triangles or bytes: the far view is no bigger than before them", () => {
  const { file } = buildBackdrop(inventedTown(6000, 2500));
  const raw = text(file);
  const triangles = Array.from({ length: BACKDROP_SECTORS }, (_, s) => sectorTriangles(file, s)).reduce(
    (a, b) => a + b,
    0,
  );
  const trees = file.sectors.reduce((a, s) => a + s.trees.length / 5, 0); // 5 numbers a tree
  const gzipBytes = gzipSync(raw).length;
  console.log(
    `far view after trunks: ${triangles} triangles, ${raw.length} bytes, ${gzipBytes} gzipped, ${trees} trees`,
  );
  expect(triangles).toBeLessThanOrEqual(BEFORE_TRUNKS.triangles);
  expect(raw.length).toBeLessThanOrEqual(BEFORE_TRUNKS.rawBytes);
  expect(gzipBytes).toBeLessThanOrEqual(BEFORE_TRUNKS.gzipBytes);
  expect(trees).toBeLessThan(BEFORE_TRUNKS.trees);
});

test("what does not fit goes farthest and smallest first", () => {
  const town = inventedTown(6000, 2500);
  const { kept } = buildBackdrop(town);
  const keptSet = new Set(kept.buildings);
  const distance = (id: string) => {
    const b = town.buildings.find((x) => x.id === id)!;
    const e = b.ring.reduce((a, p) => a + p[0], 0) / b.ring.length;
    const n = b.ring.reduce((a, p) => a + p[1], 0) / b.ring.length;
    return Math.hypot(Math.max(Math.abs(e) - 220, 0), Math.max(Math.abs(n) - 140, 0));
  };
  const mean = (ids: string[]) => ids.reduce((a, id) => a + distance(id), 0) / ids.length;
  const outside = town.buildings.filter((b) => !town.drawn.has(b.id)).map((b) => b.id);
  const left = outside.filter((id) => !keptSet.has(id) && distance(id) <= 1500);
  expect(left.length).toBeGreaterThan(0);
  expect(mean(left)).toBeGreaterThan(mean([...keptSet]));
});

test("the land is flat wherever the area's own ground is the only ground, and cells start flush with it", () => {
  const { file } = buildBackdrop(inventedTown());
  const { land } = file;
  const flat = file.radius_m + 420;
  for (let r = 0; r < land.rows; r++)
    for (let c = 0; c < land.cols; c++) {
      const x = (land.x0 + c * land.cell_m * 10) / 10;
      const y = (land.y0 + r * land.cell_m * 10) / 10;
      if (Math.hypot(x, y) <= flat) expect(land.h[r * land.cols + c]).toBe(0);
    }
});

test("no road strip lies inside the area's outline", () => {
  const town = inventedTown();
  const { file } = buildBackdrop(town);
  const [ax, ay] = file.at;
  const [hx, hy] = [220, 140];
  for (const s of file.sectors)
    for (let i = 0; i < s.roads.length; i += 5) {
      const mx = (s.roads[i]! + s.roads[i + 2]!) / 20 + ax;
      const my = (s.roads[i + 1]! + s.roads[i + 3]!) / 20 + ay;
      const inside = Math.abs(mx - ax) < hx - 1 && Math.abs(my - ay) < hy - 1;
      expect(inside).toBe(false);
    }
});

const stripsOf = (file: Backdrop) => {
  const [ax, ay] = file.at;
  const out: { a: [number, number]; b: [number, number]; mid: [number, number] }[] = [];
  for (const s of file.sectors)
    for (let i = 0; i < s.roads.length; i += 5) {
      const a: [number, number] = [s.roads[i]! / 10 + ax, s.roads[i + 1]! / 10 + ay];
      const b: [number, number] = [s.roads[i + 2]! / 10 + ax, s.roads[i + 3]! / 10 + ay];
      out.push({ a, b, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] });
    }
  return out;
};

test("a street's own stretch zone is cut from its road, and a road crossing the zone stays", () => {
  const town = inventedTown();
  // A cross road beyond the area's east edge, and a zone round the first road's stretch there.
  town.roads.push({
    id: "r9",
    width_m: 7,
    lines: [
      [
        [350, -200],
        [350, 200],
      ],
    ],
  });
  const zone: [number, number][] = [
    [300, -40],
    [400, -40],
    [400, 40],
    [300, 40],
  ];
  const inZone = (m: [number, number]) => m[0] > 300 && m[0] < 400 && Math.abs(m[1]) < 40;
  const onFirst = (s: { mid: [number, number] }) => Math.abs(s.mid[0] - 350) > 1 && Math.abs(s.mid[1]) < 12;
  const before = stripsOf(buildBackdrop(town).file);
  expect(before.some((s) => inZone(s.mid) && onFirst(s))).toBe(true);
  const after = stripsOf(buildBackdrop({ ...town, zones: new Map([["r1", [zone]]]) }).file);
  expect(after.some((s) => inZone(s.mid) && onFirst(s))).toBe(false);
  // The first road is still drawn outside the zone, and the crossing road still inside it.
  expect(after.some((s) => s.mid[0] > 400 && onFirst(s))).toBe(true);
  expect(after.some((s) => inZone(s.mid) && Math.abs(s.mid[0] - 350) < 1)).toBe(true);
});

test("with ground heights a road strip is at most 6 m, and a big town still fits", () => {
  const flat = stripsOf(buildBackdrop(inventedTown()).file);
  expect(Math.max(...flat.map((s) => Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1])))).toBeGreaterThan(10);
  const sloped = stripsOf(buildBackdrop({ ...inventedTown(), originH: 0 }).file);
  expect(sloped.length).toBeGreaterThan(flat.length);
  for (const s of sloped) expect(Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1])).toBeLessThanOrEqual(6.3);
  const { file } = buildBackdrop({ ...inventedTown(6000, 2500), originH: 0 });
  const per = Array.from({ length: BACKDROP_SECTORS }, (_, s) => sectorTriangles(file, s));
  for (const n of per) expect(n).toBeLessThanOrEqual(BACKDROP_SECTOR_TRIANGLES);
  const worst = [...per].sort((a, b) => b - a).slice(0, BACKDROP_MAX_DRAWN);
  expect(worst.reduce((a, b) => a + b, 0)).toBeLessThan(25_000);
  expect(gzipSync(text(file)).length).toBeLessThan(BACKDROP_MAX_GZIP_BYTES);
});

test("the kept road ids are listed, and a hidden road is in none", () => {
  const town = inventedTown();
  const { kept } = buildBackdrop(town);
  expect(kept.roads.length).toBeGreaterThan(0);
  const { kept: after } = buildBackdrop({ ...town, restricted: new Set([kept.roads[0]!]) });
  expect(after.roads).not.toContain(kept.roads[0]!);
});

test("with ground heights the land is not eased a second time in the publisher", () => {
  const town = inventedTown();
  const flat = buildBackdrop(town).file.land;
  const sloped = buildBackdrop({ ...town, originH: 0 }).file.land;
  // Same heights where the area's ground ends; past the eased band the unattenuated value is at least as large.
  const abs = (h: number[]) => h.reduce((a, v) => a + Math.abs(v), 0);
  expect(abs(sloped.h)).toBeGreaterThanOrEqual(abs(flat.h));
});
