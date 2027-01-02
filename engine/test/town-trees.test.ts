// The trees of a whole invented town of 18,000 buildings and 60,000 trees, made into streamed tiles at every level:
// every tree is a picture of its crown (4 triangles, never a lump, a cone or a ring of sides), and no view at phone
// size draws more than 120,000 triangles of trees, while the square underfoot still gets every tree of its street.
import { expect, test } from "bun:test";
import { canopyFacade, decodeBinary, SQUARE_M } from "@opentown/contracts";
import * as THREE from "three";
import {
  compilePyramid,
  numericIds,
  type PyramidBlob,
  type PyramidFeature,
} from "../../core/src/publish/lod";
import { TILE_ERROR_M } from "../../core/src/publish/tileset";
import { CROWN_FORMS, formIndex } from "../src/recipes/crown-sheet";
import { NEAR_MAX_LOW_POWER } from "../src/recipes/tree";
import { triangleCount } from "../src/recipes/tree-habits";
import { nearModelOfForm } from "../src/recipes/tree-near";
import { showSimpleForm } from "../src/streaming/near";
import { groupTrees, surfaceKindOf, TREE_NEAR_M, trianglesOf } from "../src/streaming/tile-triangles";
import { STREAM_DEFAULTS, type StreetSite, tileTreeCards } from "../src/streaming/tiles";

const BUILDINGS = 18_000;
const TREES = 60_000;
/** The town is this many metres across. */
const SIDE_M = 1800;
/** The most triangles a phone may spend on the trees of one view. */
const PHONE_TREE_TRIANGLES = 120_000;
/** The page's own view: 60 degrees up and down, on a phone 844 css pixels tall at the pixel ratio the page allows. */
const VERTICAL_FOV_DEG = 60;
const PHONE_PX = 844 * STREAM_DEFAULTS.maxDpr;
/** How far off a tile of error `errorM` is drawn whole, metres: past it the library stops loading its children. */
const holdsFromM = (errorM: number): number =>
  (errorM * PHONE_PX) /
  (2 * Math.tan((VERTICAL_FOV_DEG / 2) * (Math.PI / 180)) * STREAM_DEFAULTS.errorTargetPx);
const ground = (e: number, n: number) => 40 + 0.01 * e + 0.02 * n;

const rand = (seed: number) => {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
};

function town(): PyramidFeature[] {
  const r = rand(7);
  const out: PyramidFeature[] = [];
  const side = Math.ceil(Math.sqrt(BUILDINGS));
  for (let k = 0; k < BUILDINGS; k++) {
    const e = ((k % side) + 0.2) * (SIDE_M / side);
    const n = (Math.floor(k / side) + 0.2) * (SIDE_M / side);
    out.push({
      id: `b${k}`,
      cls: "building",
      facade: { floors: 2 },
      states: [
        {
          born_seq: 0,
          parts: [
            [
              [e, n],
              [e + 7, n],
              [e + 7, n + 6],
              [e, n + 6],
            ],
          ],
          z: ground(e, n),
          top: ground(e, n) + 7,
        },
      ],
    });
  }
  for (let k = 0; k < TREES; k++) {
    const [e, n] = [r() * SIDE_M, r() * SIDE_M];
    const crown = 2 + 2 * r();
    const ring = Array.from({ length: 6 }, (_, i): [number, number] => [
      e + crown * Math.cos((i * Math.PI) / 3),
      n + crown * Math.sin((i * Math.PI) / 3),
    ]);
    out.push({
      id: `t${k}`,
      cls: "canopy",
      // Every fifth tree is a conifer and every eleventh is not in leaf: the tile must carry both.
      facade: canopyFacade(k % 5 === 0 ? "conifer" : "round", k % 11 !== 0),
      states: [{ born_seq: 0, parts: [ring], z: ground(e, n), top: ground(e, n) + 8 + 6 * r() }],
    });
  }
  return out;
}

const features = town();
const blobs = compilePyramid({
  features,
  groundAt: ground,
  ids: numericIds(features.map((f) => f.id)),
  epochStarts: [],
});

interface Tile {
  role: PyramidBlob["role"];
  centre: [number, number];
  /** Half the tile's diagonal, metres. */
  reach: number;
  /** The middle of its trees, which the page measures the walker's distance from. */
  treesAt: [number, number];
  one: number;
  grouped: number;
  canopy: number;
}
const tiles: Tile[] = blobs
  .filter((b) => b.role === "lod0" || b.role === "lod1" || b.role === "lod2")
  .map((b) => {
    const blob = decodeBinary(b.bytes);
    const { trees } = trianglesOf(blob);
    // A tree's place is metres from the tile's origin; the walker's distance is from the town's.
    const mean = (k: 0 | 1) =>
      blob.header.origin_enu_f64[k] + trees.reduce((n, t) => n + t.at[k], 0) / Math.max(1, trees.length);
    return {
      role: b.role,
      centre: [(b.bounds[0] + b.bounds[2]) / 2, (b.bounds[1] + b.bounds[3]) / 2] as [number, number],
      reach: Math.hypot(b.bounds[2] - b.bounds[0], b.bounds[3] - b.bounds[1]) / 2,
      treesAt: [mean(0), mean(1)] as [number, number],
      one: trees.length,
      grouped: groupTrees(trees).length,
      canopy: blob.features.filter((f) => surfaceKindOf(f) === "tree").length,
    };
  });

test("the invented town is as big as the line says, at every level", () => {
  expect(features.filter((f) => f.cls === "building").length).toBe(18_000);
  expect(features.filter((f) => f.cls === "canopy").length).toBe(60_000);
  for (const role of ["lod0", "lod1", "lod2"] as const) expect(tiles.some((t) => t.role === role)).toBe(true);
});

test("no view at phone size draws more than 120,000 triangles of trees, from anywhere in the town", () => {
  // The near trees of a phone: the few nearest, as many triangles as the largest model takes.
  const perNear = Math.max(
    ...CROWN_FORMS.map((f) => {
      const m = nearModelOfForm(f);
      return triangleCount(m.branches) + triangleCount(m.leaves);
    }),
  );
  const near = NEAR_MAX_LOW_POWER * perNear;
  // The library draws a street tile while its parent square's error still shows at the target, the square past that,
  // and the rough level past the square's own reach: the page's own numbers, so a change to them moves this test.
  const streetM = holdsFromM(TILE_ERROR_M.lod1);
  const squareM = holdsFromM(TILE_ERROR_M.lod2);
  // A phone held upright sees 36 degrees across: a tile is in view when its middle, given its own size, is inside that.
  const HALF_VIEW_DEG = 18;
  const inView = (t: Tile, e: number, n: number, bearing: number) => {
    const d = Math.hypot(t.centre[0] - e, t.centre[1] - n);
    if (d <= t.reach) return true;
    const off = Math.abs(
      (((Math.atan2(t.centre[0] - e, t.centre[1] - n) * 180) / Math.PI - bearing + 540) % 360) - 180,
    );
    return off <= HALF_VIEW_DEG + (Math.asin(Math.min(1, t.reach / d)) * 180) / Math.PI;
  };
  const parent = (SQUARE_M * Math.SQRT2) / 2;
  let most = 0;
  let farthestWhole = 0;
  for (let e = 0; e <= SIDE_M; e += 150)
    for (let n = 0; n <= SIDE_M; n += 150)
      for (let bearing = 0; bearing < 360; bearing += 30) {
        let cards = 0;
        for (const t of tiles) {
          const d = Math.hypot(t.centre[0] - e, t.centre[1] - n);
          // Which level is drawn here: street tiles under a square that still refines, squares that do, the rough level past.
          const drawn =
            t.role === "lod0"
              ? d < streetM + parent
              : t.role === "lod1"
                ? d - t.reach >= streetM && d - t.reach < squareM
                : d - t.reach >= squareM;
          if (!drawn || !inView(t, e, n, bearing)) continue;
          // A tile's trees are one by one while the walker is within the near distance of their middle, grouped past it.
          const whole = Math.hypot(t.treesAt[0] - e, t.treesAt[1] - n) < TREE_NEAR_M;
          if (whole) farthestWhole = Math.max(farthestWhole, Math.hypot(t.treesAt[0] - e, t.treesAt[1] - n));
          cards += whole ? t.one : t.grouped;
        }
        most = Math.max(most, 4 * cards + near);
      }
  expect(most).toBeGreaterThan(near);
  expect(farthestWhole).toBeGreaterThan(0);
  expect(most).toBeLessThanOrEqual(PHONE_TREE_TRIANGLES);
});

test("the rough level groups trees and the street level keeps every one: the square underfoot gets its full street", () => {
  const street = tiles.filter((t) => t.role === "lod0");
  const rough = tiles.filter((t) => t.role === "lod2");
  // Each street tile draws one card for each tree it holds; the rough level draws far fewer cards than there are trees.
  for (const t of street) expect(t.one).toBe(t.canopy);
  expect(street.reduce((n, t) => n + t.one, 0)).toBeGreaterThanOrEqual(TREES);
  // Past the near distance every level draws far fewer cards than there are trees.
  expect(rough.reduce((n, t) => n + t.grouped, 0)).toBeLessThan(TREES / 4);
  expect(street.reduce((n, t) => n + t.grouped, 0)).toBeLessThan(TREES / 4);
});

test("no smooth, cone or six-sided crown is built in any tile at any distance: a tree owns no triangle of the tile", () => {
  let checked = 0;
  for (const b of blobs.filter((x) => x.role === "lod0" || x.role === "lod1" || x.role === "lod2")) {
    const t = trianglesOf(decodeBinary(b.bytes));
    t.parts.forEach((p, k) => {
      if (t.kinds[k] !== "tree") return;
      expect(p.count).toBe(0);
      checked++;
    });
  }
  expect(checked).toBeGreaterThan(TREES / 4);
});

test("a tile's tree carries the town's recorded kind and leaf, not one picked from its id", () => {
  const conifer = CROWN_FORMS.indexOf("Conifer");
  const street = blobs
    .filter((b) => b.role === "lod0")
    .flatMap((b) => trianglesOf(decodeBinary(b.bytes)).trees);
  expect(street.length).toBeGreaterThanOrEqual(TREES);
  // Exactly the conifers and the bare trees the town recorded: one in five and one in eleven, and nothing else.
  expect(street.filter((t) => t.form === conifer).length).toBe(Math.ceil(TREES / 5));
  expect(street.filter((t) => !t.leafy).length).toBe(Math.ceil(TREES / 11));
  expect(street.filter((t) => t.form !== conifer).every((t) => t.form === formIndex("round"))).toBe(true);
});

test("a tile's trees are drawn one by one near the walker and grouped past the near distance", () => {
  const blob = blobs.find((b) => b.role === "lod0")!;
  const { trees } = trianglesOf(decodeBinary(blob.bytes));
  const lod = tileTreeCards(trees)!;
  expect(lod.name).toBe("tile-trees");
  const cardsOf = (o: THREE.Object3D) => o.children.reduce((n, m) => n + (m as THREE.InstancedMesh).count, 0);
  expect(lod.levels.map((l) => l.distance)).toEqual([0, TREE_NEAR_M]);
  expect(cardsOf(lod.levels[0]!.object)).toBe(trees.length);
  expect(cardsOf(lod.levels[1]!.object)).toBe(groupTrees(trees).length);
  expect(cardsOf(lod.levels[1]!.object)).toBeLessThan(trees.length / 4);
  // The bare trees are a mesh of their own: its cards keep the trunk strip alone.
  const bare = lod.levels[0]!.object.children.find((m) => (m as THREE.Mesh).geometry.index!.count === 6);
  expect(bare).toBeDefined();
  expect(tileTreeCards([])).toBeNull();
});

test("a near square's street takes its tile's tree pictures away with the tile's triangles, and gives them back", () => {
  const box = new THREE.Mesh(new THREE.BufferGeometry());
  const cards = new THREE.LOD();
  cards.name = "tile-trees";
  box.add(cards);
  const site = { box } as unknown as StreetSite;
  showSimpleForm(site, false);
  expect(box.geometry.drawRange.count).toBe(0);
  expect(cards.visible).toBe(false);
  showSimpleForm(site, true);
  expect(box.geometry.drawRange.count).toBe(Number.POSITIVE_INFINITY);
  expect(cards.visible).toBe(true);
});
